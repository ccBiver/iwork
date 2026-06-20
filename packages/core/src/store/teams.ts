import type { DatabaseSync } from 'node:sqlite';
import type { TeamInfo } from '@iwork/shared';

interface TeamRow {
  name: string;
  description: string;
  lead_id: string | null;
}

// 团队附加信息（职责描述 + 组长）；团队本身由 agents.teams 派生，这张表只存元数据
export function getTeamInfos(db: DatabaseSync): Map<string, TeamInfo> {
  const rows = db.prepare('SELECT name, description, lead_id FROM teams').all() as unknown as TeamRow[];
  return new Map(rows.map((row) => [row.name, { name: row.name, description: row.description, leadId: row.lead_id ?? null }]));
}

export function getTeamDescriptions(db: DatabaseSync): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [name, info] of getTeamInfos(db)) map[name] = info.description;
  return map;
}

export function setTeamDescription(db: DatabaseSync, name: string, description: string): void {
  db.prepare(
    'INSERT INTO teams (name, description) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET description = excluded.description',
  ).run(name, description);
}

export function setTeamLead(db: DatabaseSync, name: string, leadId: string | null): void {
  db.prepare(
    'INSERT INTO teams (name, lead_id) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET lead_id = excluded.lead_id',
  ).run(name, leadId);
}
