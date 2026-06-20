import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { TASK_STATUSES, type TaskCard, type TaskStatus } from '@iwork/shared';
import { nowIso } from '../db.ts';

interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: string;
  assignee_id: string | null;
  feedback: string | null;
  workdir: string;
  deps: string;
  delegate: string;
  goal_id: string;
  goal_title: string;
  assigner_id: string | null;
  created_at: string;
  updated_at: string;
}

function parseDeps(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

function toTask(row: TaskRow): TaskCard {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    assigneeId: row.assignee_id,
    feedback: row.feedback ?? null,
    workdir: row.workdir ?? '',
    deps: parseDeps(row.deps),
    delegate: row.delegate ?? '',
    goalId: row.goal_id ?? '',
    goalTitle: row.goal_title ?? '',
    assignerId: row.assigner_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function isTaskStatus(value: string): value is TaskStatus {
  return (TASK_STATUSES as string[]).includes(value);
}

export interface TaskInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  assigneeId?: string | null;
  feedback?: string | null;
  workdir?: string;
  deps?: string[];
  delegate?: string;
  goalId?: string;
  goalTitle?: string;
  assignerId?: string | null;
}

export function listTasks(db: DatabaseSync): TaskCard[] {
  const rows = db.prepare('SELECT * FROM tasks ORDER BY created_at').all() as unknown as TaskRow[];
  return rows.map(toTask);
}

export function getTask(db: DatabaseSync, id: string): TaskCard | null {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined;
  return row ? toTask(row) : null;
}

export function createTask(db: DatabaseSync, input: TaskInput): TaskCard {
  const at = nowIso();
  const task: TaskCard = {
    id: randomUUID(),
    title: input.title,
    description: input.description ?? '',
    status: input.status ?? 'backlog',
    assigneeId: input.assigneeId ?? null,
    feedback: input.feedback ?? null,
    workdir: input.workdir ?? '',
    deps: input.deps ?? [],
    delegate: input.delegate ?? '',
    goalId: input.goalId ?? '',
    goalTitle: input.goalTitle ?? '',
    assignerId: input.assignerId ?? null,
    createdAt: at,
    updatedAt: at,
  };
  db.prepare(
    `INSERT INTO tasks (id, title, description, status, assignee_id, feedback, workdir, deps, delegate, goal_id, goal_title, assigner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    task.id,
    task.title,
    task.description,
    task.status,
    task.assigneeId,
    task.feedback,
    task.workdir,
    JSON.stringify(task.deps),
    task.delegate,
    task.goalId,
    task.goalTitle,
    task.assignerId,
    task.createdAt,
    task.updatedAt,
  );
  return task;
}

export function updateTask(db: DatabaseSync, id: string, patch: Partial<TaskInput>): TaskCard | null {
  const existing = getTask(db, id);
  if (!existing) return null;
  const next: TaskCard = {
    ...existing,
    title: patch.title ?? existing.title,
    description: patch.description ?? existing.description,
    status: patch.status ?? existing.status,
    assigneeId: patch.assigneeId === undefined ? existing.assigneeId : patch.assigneeId,
    feedback: patch.feedback === undefined ? existing.feedback : patch.feedback,
    workdir: patch.workdir ?? existing.workdir,
    deps: patch.deps ?? existing.deps,
    delegate: patch.delegate ?? existing.delegate,
    updatedAt: nowIso(),
  };
  db.prepare(
    'UPDATE tasks SET title = ?, description = ?, status = ?, assignee_id = ?, feedback = ?, workdir = ?, deps = ?, delegate = ?, updated_at = ? WHERE id = ?',
  ).run(
    next.title,
    next.description,
    next.status,
    next.assigneeId,
    next.feedback,
    next.workdir,
    JSON.stringify(next.deps),
    next.delegate,
    next.updatedAt,
    id,
  );
  return next;
}

export function deleteTask(db: DatabaseSync, id: string): boolean {
  const result = db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  return result.changes > 0;
}
