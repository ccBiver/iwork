import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PlanItem, PlanProposal } from '@iwork/shared';
import { nowIso } from '../db.ts';

interface PlanRow {
  id: string;
  text: string;
  created_at: string;
  status: string | null;
  proposal: string | null;
}

function toPlan(row: PlanRow): PlanItem {
  let proposal: PlanProposal | null = null;
  if (row.proposal) {
    try {
      proposal = JSON.parse(row.proposal) as PlanProposal;
    } catch {
      proposal = null;
    }
  }
  return {
    id: row.id,
    text: row.text,
    createdAt: row.created_at,
    status: row.status === 'refined' ? 'refined' : 'draft',
    proposal,
  };
}

export function listPlans(db: DatabaseSync): PlanItem[] {
  const rows = db.prepare('SELECT * FROM plans ORDER BY created_at DESC').all() as unknown as PlanRow[];
  return rows.map(toPlan);
}

export function createPlan(db: DatabaseSync, text: string): PlanItem {
  const id = randomUUID();
  const createdAt = nowIso();
  db.prepare('INSERT INTO plans (id, text, created_at, status) VALUES (?, ?, ?, ?)').run(id, text, createdAt, 'draft');
  return { id, text, createdAt, status: 'draft', proposal: null };
}

export function updatePlan(
  db: DatabaseSync,
  id: string,
  patch: { text?: string; status?: 'draft' | 'refined'; proposal?: PlanProposal | null },
): PlanItem | null {
  const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(id) as unknown as PlanRow | undefined;
  if (!row) return null;
  const current = toPlan(row);
  const text = patch.text ?? current.text;
  const status = patch.status ?? current.status;
  const proposal = patch.proposal === undefined ? current.proposal : patch.proposal;
  db.prepare('UPDATE plans SET text = ?, status = ?, proposal = ? WHERE id = ?').run(
    text,
    status,
    proposal ? JSON.stringify(proposal) : null,
    id,
  );
  return { ...current, text, status, proposal };
}

export function deletePlan(db: DatabaseSync, id: string): boolean {
  return db.prepare('DELETE FROM plans WHERE id = ?').run(id).changes > 0;
}
