import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Skill, SkillDetail, SkillMeta } from '@iwork/shared';

const SKILL_FILE = 'SKILL.md';
const DETAIL_FILE = 'detail.json';

function readDetail(dir: string): SkillDetail | undefined {
  const file = path.join(dir, DETAIL_FILE);
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as SkillDetail;
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function hasDetailContent(d?: SkillDetail): boolean {
  return !!d && (!!d.valueStatement || (d.useCases?.length ?? 0) > 0 || (d.limitations?.length ?? 0) > 0);
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[/\\:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '');
  if (!cleaned) throw new Error('技能名不合法');
  return cleaned;
}

function parseSkillFile(raw: string): { description: string; descriptionZh?: string; slug?: string; category?: string; content: string } {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { description: '', content: raw.trim() };
  const fm = match[1] ?? '';
  const description = fm.match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? '';
  const descriptionZh = fm.match(/^description_zh:\s*(.*)$/m)?.[1]?.trim() || undefined;
  const slug = fm.match(/^slug:\s*(.*)$/m)?.[1]?.trim() || undefined;
  const category = fm.match(/^category:\s*(.*)$/m)?.[1]?.trim() || undefined;
  return { description, descriptionZh, slug, category, content: (match[2] ?? '').trim() };
}

export function listSkills(skillsDir: string): SkillMeta[] {
  if (!existsSync(skillsDir)) return [];
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(skillsDir, entry.name, SKILL_FILE)))
    .map((entry) => {
      const file = path.join(skillsDir, entry.name, SKILL_FILE);
      const parsed = parseSkillFile(readFileSync(file, 'utf8'));
      let mtime = 0;
      try {
        mtime = statSync(file).mtimeMs;
      } catch {
        // 取不到时间则按 0 处理，排到末尾
      }
      return { meta: { name: entry.name, description: parsed.description, descriptionZh: parsed.descriptionZh, slug: parsed.slug, category: parsed.category }, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime) // 最新安装/创建的排在最前
    .map((x) => x.meta);
}

export function getSkill(skillsDir: string, name: string): Skill | null {
  const safe = sanitizeName(name);
  const file = path.join(skillsDir, safe, SKILL_FILE);
  if (!existsSync(file)) return null;
  const parsed = parseSkillFile(readFileSync(file, 'utf8'));
  return {
    name: safe,
    description: parsed.description,
    descriptionZh: parsed.descriptionZh,
    slug: parsed.slug,
    category: parsed.category,
    content: parsed.content,
    detail: readDetail(path.join(skillsDir, safe)),
  };
}

export function saveSkill(
  skillsDir: string,
  input: { name: string; description: string; descriptionZh?: string; slug?: string; category?: string; content: string; detail?: SkillDetail },
): Skill {
  const safe = sanitizeName(input.name);
  const dir = path.join(skillsDir, safe);
  mkdirSync(dir, { recursive: true });
  const description = input.description.replace(/\n/g, ' ').trim();
  const descriptionZh = input.descriptionZh?.replace(/\n/g, ' ').trim() || undefined;
  const slug = input.slug?.trim() || undefined;
  const category = input.category?.trim() || undefined;
  const zhLine = descriptionZh ? `description_zh: ${descriptionZh}\n` : '';
  const slugLine = slug ? `slug: ${slug}\n` : '';
  const catLine = category ? `category: ${category}\n` : '';
  const raw = `---\nname: ${safe}\ndescription: ${description}\n${zhLine}${slugLine}${catLine}---\n\n${input.content.trim()}\n`;
  writeFileSync(path.join(dir, SKILL_FILE), raw, 'utf8');
  const detail = hasDetailContent(input.detail) ? input.detail : undefined;
  if (detail) writeFileSync(path.join(dir, DETAIL_FILE), JSON.stringify(detail, null, 2), 'utf8');
  return { name: safe, description, descriptionZh, slug, category, content: input.content.trim(), detail };
}

export function deleteSkill(skillsDir: string, name: string): boolean {
  const safe = sanitizeName(name);
  const dir = path.join(skillsDir, safe);
  if (!existsSync(path.join(dir, SKILL_FILE))) return false;
  rmSync(dir, { recursive: true });
  return true;
}

const PER_SKILL_CAP = 6_000;
const TOTAL_CAP = 18_000;

export function composeSkillsText(skillsDir: string, names: string[]): string {
  const parts: string[] = [];
  let total = 0;
  for (const name of names) {
    let skill: Skill | null = null;
    try {
      skill = getSkill(skillsDir, name);
    } catch {
      skill = null;
    }
    if (!skill) continue;
    const body = skill.content.length > PER_SKILL_CAP ? `${skill.content.slice(0, PER_SKILL_CAP)}\n…（已截断）` : skill.content;
    const block = `\n\n# 技能：${skill.name}\n${skill.description}\n\n${body}`;
    if (total + block.length > TOTAL_CAP) break;
    parts.push(block);
    total += block.length;
  }
  return parts.join('');
}
