import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface QuotaWindow {
  utilization: number;
  resetsAt: string | null;
}

export interface QuotaInfo {
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
}

const CACHE_TTL_MS = 60_000;
const RETRY_TTL_MS = 15_000;
// 429 限流后退避更久，避免高频重试加剧限流（每分钟硬打会一直被限）
const RATE_LIMIT_BACKOFF_MS = 300_000;
// 旧数据最长沿用时长：超过则宁可不显示，也不展示早已过期的冻结值（误导用户）
const STALE_MS = 30 * 60_000;
let cache: { info: QuotaInfo | null; at: number } | null = null;
// 拉取失败时短时间沿用最近一次的有效数据，避免网络抖动导致用量显示消失一分钟
let lastGood: { info: QuotaInfo; at: number } | null = null;

function execKeychain(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      { timeout: 5_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
  });
}

async function readAccessToken(): Promise<string | null> {
  const sources: Array<() => Promise<string>> = [
    execKeychain,
    () => readFile(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8'),
  ];
  for (const source of sources) {
    try {
      const raw = await source();
      const parsed = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: string } };
      const token = parsed.claudeAiOauth?.accessToken;
      if (token) return token;
    } catch {
      // 该来源不可用，尝试下一个
    }
  }
  return null;
}

function pickWindow(value: unknown): QuotaWindow | null {
  if (typeof value !== 'object' || value === null) return null;
  const obj = value as { utilization?: unknown; resets_at?: unknown };
  if (typeof obj.utilization !== 'number') return null;
  // 接口返回的就是整数百分比（0-100）：7 = 7%、1 = 1%。
  // 此前误以为 ≤1 是小数比例并 ×100，导致 1% 被显示成 100%
  return {
    utilization: Math.round(Math.max(0, Math.min(100, obj.utilization))),
    resetsAt: typeof obj.resets_at === 'string' ? obj.resets_at : null,
  };
}

export interface ProviderQuotas {
  claude: QuotaInfo | null;
  codex: QuotaInfo | null;
}

export async function getQuotas(): Promise<ProviderQuotas> {
  return {
    claude: await getQuota(),
    // Codex 配额：账号恢复（当前 deactivated_workspace）后接入官方接口，结构先就位
    codex: null,
  };
}

export async function getQuota(): Promise<QuotaInfo | null> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.info;
  let info: QuotaInfo | null = null;
  let rateLimited = false;
  try {
    const token = await readAccessToken();
    if (token) {
      const response = await fetch('https://api.anthropic.com/api/oauth/usage', {
        headers: {
          Authorization: `Bearer ${token}`,
          'anthropic-beta': 'oauth-2025-04-20',
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) {
        const body = (await response.json()) as { five_hour?: unknown; seven_day?: unknown };
        const fiveHour = pickWindow(body.five_hour);
        const sevenDay = pickWindow(body.seven_day);
        if (fiveHour || sevenDay) info = { fiveHour, sevenDay };
      } else {
        rateLimited = response.status === 429;
        console.warn(`[quota] 用量接口返回 ${response.status}`);
      }
    } else {
      console.warn('[quota] 未读取到 Claude 凭据');
    }
  } catch (error) {
    console.warn(`[quota] 拉取异常: ${error instanceof Error ? error.message : String(error)}`);
    info = null;
  }
  const now = Date.now();
  if (info) lastGood = { info, at: now };
  // 失败时只沿用"还新鲜"的旧值；过期的宁可返回 null（前端不显示），不展示冻结的错误数字
  const effective = info ?? (lastGood && now - lastGood.at < STALE_MS ? lastGood.info : null);
  // 下次真正拉取的间隔：成功走完整周期；429 退避更久；普通失败快速重试
  const delay = info ? CACHE_TTL_MS : rateLimited ? RATE_LIMIT_BACKOFF_MS : RETRY_TTL_MS;
  cache = { info: effective, at: now - (CACHE_TTL_MS - delay) };
  return effective;
}
