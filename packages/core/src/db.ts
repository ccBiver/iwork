import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export function openDb(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'iwork.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  ensureBaseSchema(db);
  runMigrations(db);
  return db;
}

// 基础表结构：全部 IF NOT EXISTS，幂等。新装一次建好；老库已有则跳过。
// 注意：这里只放“最初版本”的列，后续新增列一律走 MIGRATIONS，保持单一变更来源。
function ensureBaseSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '🤖',
      backend TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      team TEXT NOT NULL DEFAULT '',
      skills TEXT NOT NULL DEFAULT '[]',
      system_prompt TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'idle',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'backlog',
      assignee_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      task_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT
    );

    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teams (
      name TEXT PRIMARY KEY,
      description TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL,
      at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS market_i18n (
      slug TEXT PRIMARY KEY,
      lang TEXT NOT NULL DEFAULT 'zh',
      description TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);
    CREATE INDEX IF NOT EXISTS idx_usage_agent ON usage(agent_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_agent ON sessions(agent_id);
  `);
}

// ---- 迁移框架 -------------------------------------------------------------
// 用 SQLite 的 user_version 记录“已应用到第几版”。每条迁移在事务里执行，
// 执行成功才把 user_version 抬到该版本；任一步失败则整条回滚，绝不留半成品。
// 新增 schema 变更：在 MIGRATIONS 末尾追加一条，version 递增即可——这就是更新的地基。

interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  return rows.some((r) => r.name === column);
}

// 幂等加列：列已存在则跳过。老库（user_version=0 但列早已由旧逻辑加好）能平滑过渡到 v1。
function addColumn(db: DatabaseSync, table: string, column: string, def: string): void {
  if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'baseline-columns-and-multiteam',
    up: (db) => {
      // 历史增量列（原先靠 try/catch ALTER 累积的那批），改为幂等加列
      addColumn(db, 'agents', 'workdir', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'sessions', 'workdir', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'tasks', 'feedback', `TEXT`);
      addColumn(db, 'agents', 'is_lead', `INTEGER NOT NULL DEFAULT 0`);
      addColumn(db, 'tasks', 'workdir', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'tasks', 'deps', `TEXT NOT NULL DEFAULT '[]'`);
      addColumn(db, 'tasks', 'delegate', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'agents', 'teams', `TEXT NOT NULL DEFAULT '[]'`);
      addColumn(db, 'agents', 'title', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'sessions', 'internal', `INTEGER NOT NULL DEFAULT 0`);
      addColumn(db, 'tasks', 'goal_id', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'tasks', 'goal_title', `TEXT NOT NULL DEFAULT ''`);
      addColumn(db, 'tasks', 'assigner_id', `TEXT`);
      addColumn(db, 'teams', 'lead_id', `TEXT`);
      addColumn(db, 'plans', 'status', `TEXT NOT NULL DEFAULT 'draft'`);
      addColumn(db, 'plans', 'proposal', `TEXT`);
      addColumn(db, 'market_i18n', 'detail', `TEXT`);
      migrateMultiTeam(db);
    },
  },
];

function runMigrations(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as unknown as { user_version: number };
  const current = row?.user_version ?? 0;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.exec('BEGIN');
    try {
      m.up(db);
      // user_version 不能用占位符，但 version 是受控整数，直接内插安全
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`迁移 v${m.version}（${m.name}）失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// 单团队 → 多团队的一次性数据迁移（搬完即清旧列，天然幂等）：
// agents.team → agents.teams 数组；agents.is_lead → teams.lead_id
function migrateMultiTeam(db: DatabaseSync): void {
  const legacy = db
    .prepare(`SELECT id, team, is_lead FROM agents WHERE team != ''`)
    .all() as unknown as Array<{ id: string; team: string; is_lead: number }>;
  for (const row of legacy) {
    db.prepare('UPDATE agents SET teams = ?, team = ? WHERE id = ?').run(JSON.stringify([row.team]), '', row.id);
    if (row.is_lead === 1) {
      db.prepare(
        'INSERT INTO teams (name, lead_id) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET lead_id = excluded.lead_id',
      ).run(row.team, row.id);
    }
  }
  db.exec('UPDATE agents SET is_lead = 0 WHERE is_lead = 1');
}

export function nowIso(): string {
  return new Date().toISOString();
}
