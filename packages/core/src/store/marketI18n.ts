import type { DatabaseSync } from 'node:sqlite';
import { nowIso } from '../db.ts';

// 技能市场描述的中文缓存：按 slug 存,每条只翻一次,避免重复耗 token

export function getCachedDescriptions(db: DatabaseSync, slugs: string[]): Record<string, string> {
  if (slugs.length === 0) return {};
  const placeholders = slugs.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT slug, description FROM market_i18n WHERE lang = 'zh' AND slug IN (${placeholders})`)
    .all(...slugs) as { slug: string; description: string }[];
  const out: Record<string, string> = {};
  for (const r of rows) out[r.slug] = r.description;
  return out;
}

export function saveDescription(db: DatabaseSync, slug: string, description: string): void {
  db.prepare(
    `INSERT INTO market_i18n (slug, lang, description, updated_at) VALUES (?, 'zh', ?, ?)
     ON CONFLICT(slug) DO UPDATE SET description = excluded.description, updated_at = excluded.updated_at`,
  ).run(slug, description, nowIso());
}

// 详情整份译文(JSON)缓存:每个技能点开时翻一次
export function getCachedDetail(db: DatabaseSync, slug: string): string | null {
  const row = db.prepare(`SELECT detail FROM market_i18n WHERE lang = 'zh' AND slug = ?`).get(slug) as
    | { detail: string | null }
    | undefined;
  return row?.detail ?? null;
}

export function saveDetail(db: DatabaseSync, slug: string, detailJson: string): void {
  db.prepare(
    `INSERT INTO market_i18n (slug, lang, detail, updated_at) VALUES (?, 'zh', ?, ?)
     ON CONFLICT(slug) DO UPDATE SET detail = excluded.detail, updated_at = excluded.updated_at`,
  ).run(slug, detailJson, nowIso());
}
