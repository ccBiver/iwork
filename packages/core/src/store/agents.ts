import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Agent, AgentStatus } from '@iwork/shared';
import { nowIso } from '../db.ts';

interface AgentRow {
  id: string;
  name: string;
  emoji: string;
  backend: string;
  model: string;
  teams: string;
  title: string;
  skills: string;
  system_prompt: string;
  workdir: string;
  status: string;
  created_at: string;
}

function parseTeams(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : [];
  } catch {
    return [];
  }
}

function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    backend: row.backend as Agent['backend'],
    model: row.model,
    teams: parseTeams(row.teams),
    title: row.title ?? '',
    skills: JSON.parse(row.skills) as string[],
    systemPrompt: row.system_prompt,
    workdir: row.workdir,
    status: row.status as AgentStatus,
    createdAt: row.created_at,
  };
}

export interface AgentInput {
  name: string;
  emoji?: string;
  backend: Agent['backend'];
  model?: string;
  teams?: string[];
  title?: string;
  skills?: string[];
  systemPrompt?: string;
  workdir?: string;
}

// 团队列表清洗：去空白、去重，保持顺序（第一个团队用于办公室落座等"主团队"场景）
function normalizeTeams(teams: string[] | undefined): string[] {
  if (!teams) return [];
  return [...new Set(teams.map((t) => t.trim()).filter(Boolean))];
}

export function listAgents(db: DatabaseSync): Agent[] {
  const rows = db.prepare('SELECT * FROM agents ORDER BY created_at').all() as unknown as AgentRow[];
  return rows.map(toAgent);
}

export function getAgent(db: DatabaseSync, id: string): Agent | null {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as AgentRow | undefined;
  return row ? toAgent(row) : null;
}

export function createAgent(db: DatabaseSync, input: AgentInput): Agent {
  const agent: Agent = {
    id: randomUUID(),
    name: input.name,
    emoji: input.emoji ?? '🤖',
    backend: input.backend,
    model: input.model ?? '',
    teams: normalizeTeams(input.teams),
    title: input.title?.trim() ?? '',
    skills: input.skills ?? [],
    systemPrompt: input.systemPrompt ?? '',
    workdir: input.workdir ?? '',
    status: 'idle',
    createdAt: nowIso(),
  };
  db.prepare(
    `INSERT INTO agents (id, name, emoji, backend, model, teams, title, skills, system_prompt, workdir, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    agent.id,
    agent.name,
    agent.emoji,
    agent.backend,
    agent.model,
    JSON.stringify(agent.teams),
    agent.title,
    JSON.stringify(agent.skills),
    agent.systemPrompt,
    agent.workdir,
    agent.status,
    agent.createdAt,
  );
  return agent;
}

export function updateAgent(db: DatabaseSync, id: string, patch: Partial<AgentInput>): Agent | null {
  const existing = getAgent(db, id);
  if (!existing) return null;
  const next: Agent = {
    ...existing,
    name: patch.name ?? existing.name,
    emoji: patch.emoji ?? existing.emoji,
    backend: patch.backend ?? existing.backend,
    model: patch.model ?? existing.model,
    teams: patch.teams === undefined ? existing.teams : normalizeTeams(patch.teams),
    title: patch.title === undefined ? existing.title : patch.title.trim(),
    skills: patch.skills ?? existing.skills,
    systemPrompt: patch.systemPrompt ?? existing.systemPrompt,
    workdir: patch.workdir ?? existing.workdir,
  };
  db.prepare(
    `UPDATE agents SET name = ?, emoji = ?, backend = ?, model = ?, teams = ?, title = ?, skills = ?, system_prompt = ?, workdir = ? WHERE id = ?`,
  ).run(
    next.name,
    next.emoji,
    next.backend,
    next.model,
    JSON.stringify(next.teams),
    next.title,
    JSON.stringify(next.skills),
    next.systemPrompt,
    next.workdir,
    id,
  );
  return next;
}

export function setAgentStatus(db: DatabaseSync, id: string, status: AgentStatus): void {
  db.prepare('UPDATE agents SET status = ? WHERE id = ?').run(status, id);
}

// daemon 启动时把所有成员状态归零:新启的 daemon 上没有任何运行中的会话,
// 残留的 working/thinking/error 都是上次崩溃留下的,否则桌宠会一直顶着出错/工作脸。
export function resetAllAgentStatus(db: DatabaseSync): void {
  db.prepare("UPDATE agents SET status = 'idle' WHERE status != 'idle'").run();
}

export function deleteAgent(db: DatabaseSync, id: string): boolean {
  const result = db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  return result.changes > 0;
}

// 技能被删除时，从所有绑定它的 agent 的 skills 列表里移除，返回受影响的 agent 数
export function removeSkillFromAllAgents(db: DatabaseSync, skillName: string): number {
  let affected = 0;
  for (const agent of listAgents(db)) {
    if (agent.skills.includes(skillName)) {
      updateAgent(db, agent.id, { skills: agent.skills.filter((s) => s !== skillName) });
      affected += 1;
    }
  }
  return affected;
}
