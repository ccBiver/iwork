import type { DatabaseSync } from 'node:sqlite';
import type { IworkEvent, Session, SessionStatus } from '@iwork/shared';
import { nowIso } from '../db.ts';

// 守护:daemon 启动时,任何还标着 running 的会话都是上次 daemon 异常退出留下的僵尸
// (进程已不在,session.end 没能发出),标记为出错收尾,否则刘海会一直显示"运行中"。
export function failStaleRunningSessions(db: DatabaseSync): number {
  const res = db.prepare("UPDATE sessions SET status = 'error', ended_at = ? WHERE status = 'running'").run(nowIso());
  return Number(res.changes ?? 0);
}

interface SessionRow {
  id: string;
  agent_id: string;
  mode: string;
  prompt: string;
  status: string;
  task_id: string | null;
  workdir: string;
  started_at: string;
  ended_at: string | null;
  internal: number;
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    agentId: row.agent_id,
    mode: row.mode as Session['mode'],
    prompt: row.prompt,
    status: row.status as SessionStatus,
    taskId: row.task_id,
    workdir: row.workdir,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    internal: row.internal === 1,
  };
}

export function listSessions(db: DatabaseSync, limit = 100): Session[] {
  const rows = db
    .prepare('SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?')
    .all(limit) as unknown as SessionRow[];
  return rows.map(toSession);
}

export function getSession(db: DatabaseSync, id: string): Session | null {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as unknown as SessionRow | undefined;
  return row ? toSession(row) : null;
}

export function latestSessionForTask(db: DatabaseSync, taskId: string): Session | null {
  const row = db
    .prepare('SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at DESC LIMIT 1')
    .get(taskId) as unknown as SessionRow | undefined;
  return row ? toSession(row) : null;
}

export function sessionEvents(db: DatabaseSync, sessionId: string): IworkEvent[] {
  const rows = db
    .prepare(
      `SELECT payload FROM events
       WHERE json_extract(payload, '$.sessionId') = ?
       ORDER BY seq`,
    )
    .all(sessionId) as Array<{ payload: string }>;
  return rows.map((row) => JSON.parse(row.payload) as IworkEvent);
}
