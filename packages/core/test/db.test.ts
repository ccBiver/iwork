import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'iwork-db-'));
}

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as unknown as { user_version: number }).user_version;
}
function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((r) => r.name);
}

test('迁移：全新库落到最新版本并含后续新增列', () => {
  const db = openDb(tempDir());
  assert.ok(userVersion(db) >= 1, 'user_version 应被抬到 >=1');
  assert.ok(['teams', 'title', 'workdir'].every((c) => columns(db, 'agents').includes(c)));
  assert.ok(['deps', 'goal_id', 'assigner_id'].every((c) => columns(db, 'tasks').includes(c)));
});

test('迁移：重复打开幂等，版本不变', () => {
  const dir = tempDir();
  const first = openDb(dir);
  const v1 = userVersion(first);
  first.close();
  const second = openDb(dir);
  assert.equal(userVersion(second), v1);
});

test('迁移：老库(user_version=0、仅最初列、含旧 team 数据)平滑过渡', () => {
  const dir = tempDir();
  const dbPath = path.join(dir, 'iwork.db');
  // 造一个“迁移框架之前”的库：只有最初列，user_version 仍是 0
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT DEFAULT '🤖',
      backend TEXT, model TEXT DEFAULT '', team TEXT DEFAULT '', skills TEXT DEFAULT '[]',
      system_prompt TEXT DEFAULT '', status TEXT DEFAULT 'idle', created_at TEXT,
      is_lead INTEGER DEFAULT 0, teams TEXT DEFAULT '[]');
    CREATE TABLE teams (name TEXT PRIMARY KEY, description TEXT DEFAULT '');
  `);
  raw
    .prepare('INSERT INTO agents (id, name, backend, team, is_lead, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('a1', '组长', 'claude', '研发', 1, '2026-01-01T00:00:00Z');
  assert.equal(userVersion(raw), 0);
  raw.close();

  const db = openDb(dir);
  assert.ok(userVersion(db) >= 1, '老库应被迁移并抬升版本');
  // 单团队 → 多团队回填：team 清空、teams 填充、lead 落到 teams.lead_id
  const agent = db.prepare('SELECT team, teams FROM agents WHERE id = ?').get('a1') as unknown as {
    team: string;
    teams: string;
  };
  assert.equal(agent.team, '');
  assert.deepEqual(JSON.parse(agent.teams), ['研发']);
  const team = db.prepare('SELECT lead_id FROM teams WHERE name = ?').get('研发') as unknown as { lead_id: string };
  assert.equal(team.lead_id, 'a1');
});
