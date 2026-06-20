import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { UsageEvent, UsageSummaryRow } from '@iwork/shared';

export function recordUsage(db: DatabaseSync, event: UsageEvent): void {
  db.prepare(
    `INSERT INTO usage (id, session_id, agent_id, model, input_tokens, output_tokens, cost_usd, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    event.sessionId,
    event.agentId,
    event.model,
    event.inputTokens,
    event.outputTokens,
    event.costUsd,
    event.at,
  );
}

export interface UsageDailyRow {
  day: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export function usageDaily(db: DatabaseSync, days = 14): UsageDailyRow[] {
  const rows = db
    .prepare(
      `SELECT substr(at, 1, 10) AS day,
              SUM(input_tokens) AS inputTokens,
              SUM(output_tokens) AS outputTokens,
              SUM(COALESCE(cost_usd, 0)) AS costUsd
       FROM usage
       GROUP BY day
       ORDER BY day DESC
       LIMIT ?`,
    )
    .all(days) as unknown as UsageDailyRow[];
  return rows.reverse();
}

export function todayCost(db: DatabaseSync): number {
  const today = new Date().toISOString().slice(0, 10);
  const row = db
    .prepare('SELECT SUM(COALESCE(cost_usd, 0)) AS c FROM usage WHERE at >= ?')
    .get(today) as { c: number | null };
  return row.c ?? 0;
}

export function usageSummary(db: DatabaseSync): UsageSummaryRow[] {
  const rows = db
    .prepare(
      `SELECT u.agent_id AS agentId,
              COALESCE(a.name, '(已删除)') AS agentName,
              u.model AS model,
              COUNT(DISTINCT u.session_id) AS sessions,
              SUM(u.input_tokens) AS inputTokens,
              SUM(u.output_tokens) AS outputTokens,
              SUM(COALESCE(u.cost_usd, 0)) AS costUsd
       FROM usage u
       LEFT JOIN agents a ON a.id = u.agent_id
       GROUP BY u.agent_id, u.model
       ORDER BY costUsd DESC, outputTokens DESC`,
    )
    .all() as unknown as UsageSummaryRow[];
  return rows;
}
