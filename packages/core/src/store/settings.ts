import { execFileSync } from 'node:child_process';
import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import type { PricingTable } from '@iwork/shared';

const PRICING_KEY = 'pricing';

function getSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function getPricing(db: DatabaseSync): PricingTable {
  const raw = getSetting(db, PRICING_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as PricingTable;
  } catch {
    return {};
  }
}

export function setPricing(db: DatabaseSync, pricing: PricingTable): void {
  setSetting(db, PRICING_KEY, JSON.stringify(pricing));
}

const IMAGEGEN_KEY = 'imagegen';
const KEYCHAIN_SERVICE = 'iwork-imagegen';
const KEYCHAIN_MARK = '__keychain__';

export interface ImageGenSettings {
  provider: 'gemini' | 'openai';
  apiKey: string;
  model?: string;
}

// macOS 上密钥存入系统钥匙串，SQLite 只留占位符；其他平台回退明文存库
function keychainSet(secret: string): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync(
      'security',
      ['add-generic-password', '-U', '-s', KEYCHAIN_SERVICE, '-a', os.userInfo().username, '-w', secret],
      { stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
}

function keychainGet(): string | null {
  if (process.platform !== 'darwin') return null;
  try {
    return execFileSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function getImageGen(db: DatabaseSync): ImageGenSettings | null {
  const raw = getSetting(db, IMAGEGEN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ImageGenSettings;
    if ((parsed.provider !== 'gemini' && parsed.provider !== 'openai') || typeof parsed.apiKey !== 'string') {
      return null;
    }
    if (parsed.apiKey === KEYCHAIN_MARK) {
      const secret = keychainGet();
      if (!secret) return null;
      return { ...parsed, apiKey: secret };
    }
    return parsed;
  } catch {
    return null;
  }
}

export function setImageGen(db: DatabaseSync, settings: ImageGenSettings): void {
  const stored = keychainSet(settings.apiKey) ? { ...settings, apiKey: KEYCHAIN_MARK } : settings;
  setSetting(db, IMAGEGEN_KEY, JSON.stringify(stored));
}

// 清除形象生成的 Key:删钥匙串里的密钥 + 设置记录(之后角色卡 ✨ 回到手动提示词流程)
export function clearImageGen(db: DatabaseSync): void {
  if (process.platform === 'darwin') {
    try {
      execFileSync('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE], { stdio: 'ignore' });
    } catch {
      // 钥匙串里没有就忽略
    }
  }
  db.prepare('DELETE FROM settings WHERE key = ?').run(IMAGEGEN_KEY);
}

const BUDGET_KEY = 'budget';

export function getBudget(db: DatabaseSync): number {
  const raw = getSetting(db, BUDGET_KEY);
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { dailyUsd?: number };
    return typeof parsed.dailyUsd === 'number' && parsed.dailyUsd > 0 ? parsed.dailyUsd : 0;
  } catch {
    return 0;
  }
}

export function setBudget(db: DatabaseSync, dailyUsd: number): void {
  setSetting(db, BUDGET_KEY, JSON.stringify({ dailyUsd }));
}

// 秘书 agent 的稳定锚点：按 id 而非名字定位，用户改名后不会被重复创建
const BRAIN_AGENT_KEY = 'brain_agent_id';

export function getBrainAgentId(db: DatabaseSync): string | null {
  return getSetting(db, BRAIN_AGENT_KEY);
}

export function setBrainAgentId(db: DatabaseSync, id: string): void {
  setSetting(db, BRAIN_AGENT_KEY, id);
}

export function isValidPricing(value: unknown): value is PricingTable {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { inputPer1M?: unknown }).inputPer1M === 'number' &&
      typeof (entry as { outputPer1M?: unknown }).outputPer1M === 'number',
  );
}
