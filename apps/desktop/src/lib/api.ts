import { useEffect, useRef, useState } from 'react';
import type {
  Agent,
  AgentMode,
  IworkEvent,
  PlanItem,
  PlanProposal,
  PlanProvision,
  PricingTable,
  Session,
  SessionDiff,
  Skill,
  SkillDetail,
  SkillMeta,
  TaskCard,
  TaskStatus,
  TeamInfo,
  UsageSummaryRow,
} from '@iwork/shared';

// 生产构建里页面由 tauri:// 协议加载，REST/WS 需指向本机 daemon 的绝对地址
const IS_TAURI_PROD = '__TAURI_INTERNALS__' in window && !location.host.includes('localhost:5173');
// 生产用 4518、开发用 4517，避免同时跑安装版和 tauri dev 时互相复用对方的 daemon
const HTTP_BASE = IS_TAURI_PROD ? 'http://localhost:4518' : '';
export const WS_URL = IS_TAURI_PROD
  ? 'ws://localhost:4518/ws'
  : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // daemon 启动有 1~2s 预热,首屏请求可能先于它就绪。仅对"网络失败"(fetch 抛错)重试,
  // 业务错误(HTTP 非 2xx)直接抛、不重试。
  let lastErr: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let res: Response;
    try {
      res = await fetch(`${HTTP_BASE}/api${path}`, {
        headers: { 'Content-Type': 'application/json' },
        ...init,
      });
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 400));
      continue;
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `请求失败 (${res.status})`);
    }
    return (await res.json()) as T;
  }
  throw lastErr instanceof Error ? lastErr : new Error('网络请求失败');
}

export interface AgentDraft {
  name: string;
  emoji?: string;
  backend: 'claude' | 'codex';
  model?: string;
  teams?: string[];
  title?: string;
  skills?: string[];
  systemPrompt?: string;
  workdir?: string;
}

export interface UsageDailyRow {
  day: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface SessionReplay {
  session: Session;
  events: IworkEvent[];
}

export interface ExternalSessionInfo {
  id: string;
  project: string;
  lastTool: string;
  idleSeconds: number;
}

export interface QuotaWindow {
  utilization: number;
  resetsAt: string | null;
}

export interface QuotaInfo {
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
}

export interface ProviderQuotas {
  claude: QuotaInfo | null;
  codex: QuotaInfo | null;
}

export interface MarketCategory {
  slug: string;
  name: string;
  icon?: string;
}
export interface MarketSkill {
  slug: string;
  emoji?: string;
  displayName?: string;
  name?: string;
  description?: string;
  category?: string;
  riskLevel?: string;
  claude?: boolean;
  codex?: boolean;
  claudeCode?: boolean;
  license?: string;
  repo?: string;
  ref?: string;
  // 列表接口已带的字段,弹窗可直接用,无需等详情
  aiTitle?: string;
  aiDescription?: string;
  author?: string;
  qualityScore?: number;
  stats?: { downloadCount?: number; favoriteCount?: number };
}
export interface MarketSkillDetail extends MarketSkill {
  summary?: string;
  version?: string;
  author?: string;
  qualityTier?: string;
  qualityScore?: number;
  riskFactors?: string[];
  aiContent?: {
    user_title?: string;
    value_statement?: string;
    use_cases?: { title?: string; description?: string }[];
    limitations?: string[];
  };
}

export interface MarketDetailI18n {
  userTitle?: string;
  valueStatement?: string;
  summary?: string;
  useCases?: { title?: string; description?: string }[];
  limitations?: string[];
}

export interface ImageGenSettings {
  provider: 'gemini' | 'openai';
  hasKey: boolean;
  model?: string;
}

export interface AvatarGenerateResult {
  generated: string[];
  errors: Record<string, string>;
}

export function avatarUrl(agentId: string, state: string): string {
  return `${HTTP_BASE}/api/agents/${agentId}/avatar/${state}`;
}

// 本地图片文件的预览地址（daemon 按路径回源，仅限图片扩展名）
export function previewUrl(filePath: string): string {
  return `${HTTP_BASE}/api/preview?path=${encodeURIComponent(filePath)}`;
}

export const api = {
  agents: {
    list: () => request<Agent[]>('/agents'),
    create: (draft: AgentDraft) => request<Agent>('/agents', { method: 'POST', body: JSON.stringify(draft) }),
    update: (id: string, patch: Partial<AgentDraft>) =>
      request<Agent>(`/agents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => request<{ ok: boolean }>(`/agents/${id}`, { method: 'DELETE' }),
    run: (id: string, prompt: string, mode: AgentMode = 'chat', workdir?: string, permission?: 'plan' | 'safe' | 'full' | 'ask', resumeId?: string, attachments?: string[]) =>
      request<Session>(`/agents/${id}/run`, { method: 'POST', body: JSON.stringify({ prompt, mode, workdir, permission, resumeId, attachments }) }),
  },
  permission: {
    // 回应一次工具授权:allow/deny;scope='always' 本会话后续同工具免问
    respond: (id: string, behavior: 'allow' | 'deny', scope: 'once' | 'always' = 'once') =>
      request<{ ok: boolean }>('/permission/respond', { method: 'POST', body: JSON.stringify({ id, behavior, scope }) }),
  },
  auth: {
    // 各后端当前是否已登录(主动探测/登录后复核)
    status: () => request<{ claude: boolean; codex: boolean }>('/auth/status'),
    // 起一次浏览器登录,返回授权 URL
    loginStart: (backend: 'claude' | 'codex') =>
      request<{ loginId: string; url: string }>('/auth/login/start', { method: 'POST', body: JSON.stringify({ backend }) }),
    // claude:把回调页授权码写回
    loginCode: (loginId: string, code: string) =>
      request<{ ok: boolean }>('/auth/login/code', { method: 'POST', body: JSON.stringify({ loginId, code }) }),
    // 轮询登录进度
    loginState: (loginId: string) => request<{ state: 'pending' | 'done' | 'error'; message: string }>(`/auth/login/state?loginId=${encodeURIComponent(loginId)}`),
    loginCancel: (loginId: string) => request<{ ok: boolean }>('/auth/login/cancel', { method: 'POST', body: JSON.stringify({ loginId }) }),
  },
  plans: {
    list: () => request<PlanItem[]>('/plans'),
    create: (text: string) => request<PlanItem>('/plans', { method: 'POST', body: JSON.stringify({ text }) }),
    update: (id: string, patch: { text?: string; status?: 'draft' | 'refined'; proposal?: PlanProposal | null }) =>
      request<PlanItem>(`/plans/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => request<{ ok: boolean }>(`/plans/${id}`, { method: 'DELETE' }),
    clarify: (goal: string, opts?: { feedback?: string; qa?: Array<{ q: string; a: string }> }) =>
      request<{ questions: string[] }>('/plans/clarify', { method: 'POST', body: JSON.stringify({ goal, ...opts }) }),
    proposal: (goal: string, qa: Array<{ q: string; a: string }>, opts?: { prior?: PlanProposal; feedback?: string }) =>
      request<PlanProposal>('/plans/proposal', { method: 'POST', body: JSON.stringify({ goal, qa, ...opts }) }),
    provision: (goal: string, gaps: { roles: string[]; skills: string[] }) =>
      request<PlanProvision>('/plans/provision', { method: 'POST', body: JSON.stringify({ goal, gaps }) }),
  },
  teams: {
    list: () => request<TeamInfo[]>('/teams'),
    update: (name: string, patch: { description?: string; leadId?: string | null }) =>
      request<TeamInfo>(`/teams/${encodeURIComponent(name)}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      }),
  },
  tasks: {
    list: () => request<TaskCard[]>('/tasks'),
    create: (input: { title: string; description?: string; status?: TaskStatus; assigneeId?: string | null; delegate?: string; goalId?: string; goalTitle?: string }) =>
      request<TaskCard>('/tasks', { method: 'POST', body: JSON.stringify(input) }),
    update: (id: string, patch: { title?: string; status?: TaskStatus; assigneeId?: string | null; delegate?: string; feedback?: string }) =>
      request<TaskCard>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => request<{ ok: boolean }>(`/tasks/${id}`, { method: 'DELETE' }),
    dispatch: (id: string) => request<Session>(`/tasks/${id}/dispatch`, { method: 'POST', body: '{}' }),
    cancel: (id: string) => request<TaskCard>(`/tasks/${id}/cancel`, { method: 'POST', body: '{}' }),
    review: (id: string) =>
      request<{ verdict: 'approve' | 'reject'; feedback: string; reviewer?: string }>(`/tasks/${id}/review`, {
        method: 'POST',
        body: '{}',
      }),
  },
  sessions: {
    list: () => request<Session[]>('/sessions'),
    replay: (id: string) => request<SessionReplay>(`/sessions/${id}/events`),
    diff: (id: string) => request<SessionDiff>(`/sessions/${id}/diff`),
    cancel: (id: string) => request<{ ok: boolean }>(`/sessions/${id}/cancel`, { method: 'POST', body: '{}' }),
  },
  usage: {
    summary: () => request<UsageSummaryRow[]>('/usage/summary'),
    daily: () => request<UsageDailyRow[]>('/usage/daily'),
  },
  pricing: {
    get: () => request<PricingTable>('/pricing'),
    put: (table: PricingTable) => request<PricingTable>('/pricing', { method: 'PUT', body: JSON.stringify(table) }),
  },
  budget: {
    get: () => request<{ dailyUsd: number; todayUsd: number }>('/settings/budget'),
    put: (dailyUsd: number) =>
      request<{ dailyUsd: number; todayUsd: number }>('/settings/budget', {
        method: 'PUT',
        body: JSON.stringify({ dailyUsd }),
      }),
  },
  market: {
    categories: () => request<{ data: MarketCategory[] }>('/market/categories'),
    skills: (params: { q?: string; category?: string; sort?: string; page?: number; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params.q) qs.set('q', params.q);
      if (params.category) qs.set('category', params.category);
      if (params.sort) qs.set('sort', params.sort);
      qs.set('page', String(params.page ?? 1));
      qs.set('limit', String(params.limit ?? 24));
      return request<{ data: MarketSkill[]; pagination?: { page: number; total: number; totalPages: number; limit: number } }>(`/market/skills?${qs.toString()}`);
    },
    detail: (slug: string) => request<{ data: MarketSkillDetail }>(`/market/skills/${encodeURIComponent(slug)}`),
    translate: (items: { slug: string; description: string }[]) =>
      request<{ translations: Record<string, string> }>('/market/translate', { method: 'POST', body: JSON.stringify({ items }) }),
    translateDetail: (slug: string, fields: MarketDetailI18n) =>
      request<{ detail: MarketDetailI18n }>('/market/translate-detail', { method: 'POST', body: JSON.stringify({ slug, fields }) }),
    install: (s: { name: string; description?: string; descriptionZh?: string; slug?: string; category?: string; repo: string; ref?: string }) =>
      request<SkillMeta>('/market/skills/install', { method: 'POST', body: JSON.stringify(s) }),
  },
  skills: {
    list: () => request<SkillMeta[]>('/skills'),
    get: (name: string) => request<Skill>(`/skills/${encodeURIComponent(name)}`),
    save: (skill: { name: string; description: string; descriptionZh?: string; category?: string; content: string; detail?: SkillDetail }) =>
      request<Skill>('/skills', { method: 'POST', body: JSON.stringify(skill) }),
    generate: (brief: string) =>
      request<{ name: string; description: string; content: string; category?: string; detail?: SkillDetail }>('/skills/generate', {
        method: 'POST',
        body: JSON.stringify({ brief }),
      }),
    detail: (input: { name: string; description?: string; content: string }) =>
      request<{ detail: SkillDetail; descriptionZh?: string; category?: string }>('/skills/detail', { method: 'POST', body: JSON.stringify(input) }),
    remove: (name: string) => request<{ ok: boolean }>(`/skills/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  },
  external: {
    active: () => request<ExternalSessionInfo[]>('/external/active'),
  },
  quota: {
    get: () => request<ProviderQuotas>('/quota'),
  },
  env: {
    cli: () => request<{ claude: boolean; codex: boolean }>('/env/cli'),
  },
  avatars: {
    prompts: () =>
      request<Array<{ state: string; label: string; filename: string; prompt: string }>>('/avatar-prompts'),
    openDir: (agentId: string) =>
      request<{ dir: string }>(`/agents/${agentId}/avatar/open-dir`, { method: 'POST', body: '{}' }),
    states: (agentId: string) => request<{ states: string[] }>(`/agents/${agentId}/avatar`),
    upload: (agentId: string, imageBase64: string) =>
      request<{ ok: boolean }>(`/agents/${agentId}/avatar`, { method: 'POST', body: JSON.stringify({ imageBase64 }) }),
    importState: (agentId: string, state: string, frames: string[]) =>
      request<{ states: string[] }>(`/agents/${agentId}/avatar/state/${state}`, {
        method: 'POST',
        body: JSON.stringify({ frames }),
      }),
    generate: (agentId: string) =>
      request<AvatarGenerateResult>(`/agents/${agentId}/avatar/generate`, { method: 'POST', body: '{}' }),
  },
  uploads: {
    put: (name: string, dataBase64: string) =>
      request<{ path: string }>('/uploads', { method: 'POST', body: JSON.stringify({ name, dataBase64 }) }),
  },
  imagegen: {
    get: () => request<ImageGenSettings | null>('/settings/imagegen'),
    put: (provider: 'gemini' | 'openai', apiKey: string, model: string) =>
      request<ImageGenSettings>('/settings/imagegen', {
        method: 'PUT',
        body: JSON.stringify({ provider, apiKey, model }),
      }),
    clear: () => request<{ ok: boolean }>('/settings/imagegen', { method: 'DELETE' }),
  },
  brain: {
    plan: (goal: string, autoDispatch: boolean, workdir?: string) =>
      request<{ sessionId: string; tasks: TaskCard[]; dispatched: number; goalId: string }>('/brain/plan', {
        method: 'POST',
        body: JSON.stringify({ goal, autoDispatch, workdir }),
      }),
  },
};

type HistoryMessage = { type: 'history'; events: IworkEvent[] };

// daemon 连接状态(由 WS 连通性驱动):供 UI 显示"后台服务断开/重连中"。
// 模块级单例,多个 useLiveEvents 实例共享同一份真相。
let wsConnected = true;
const connListeners = new Set<(connected: boolean) => void>();
function setWsConnected(connected: boolean): void {
  if (connected === wsConnected) return;
  wsConnected = connected;
  for (const fn of connListeners) fn(connected);
}

// 登录过期/未登录的后端集合(由 auth.required 事件驱动):UI 据此提示重新登录
const authExpired = new Set<'claude' | 'codex'>();
const authListeners = new Set<() => void>();
function emitAuth(): void {
  for (const fn of authListeners) fn();
}
export function setAuthExpired(backend: 'claude' | 'codex'): void {
  if (authExpired.has(backend)) return;
  authExpired.add(backend);
  emitAuth();
}
export function clearAuthExpired(backend: 'claude' | 'codex'): void {
  if (authExpired.delete(backend)) emitAuth();
}
export function useAuthExpired(): Array<'claude' | 'codex'> {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    authListeners.add(fn);
    return () => {
      authListeners.delete(fn);
    };
  }, []);
  return [...authExpired];
}

export function useDaemonConnected(): boolean {
  const [connected, setConnected] = useState(wsConnected);
  useEffect(() => {
    connListeners.add(setConnected);
    setConnected(wsConnected);
    return () => {
      connListeners.delete(setConnected);
    };
  }, []);
  return connected;
}

export function useLiveEvents(onEvent?: (event: IworkEvent) => void): IworkEvent[] {
  const [events, setEvents] = useState<IworkEvent[]>([]);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    // daemon 重启或网络抖动后自动重连，避免桌宠/刘海等常驻窗口"失联"
    const connect = () => {
      socket = new WebSocket(WS_URL);
      socket.onopen = () => setWsConnected(true);
      socket.onmessage = (message) => {
        const data = JSON.parse(message.data as string) as IworkEvent | HistoryMessage;
        if (data.type === 'history') {
          setEvents(data.events);
          // 连接（含重连）成功即广播一次同步信号，各页面借 agents.changed 重拉数据，
          // 修复应用先于 daemon 就绪时首屏加载失败不自愈的问题
          handlerRef.current?.({ type: 'agents.changed', at: new Date().toISOString() });
          return;
        }
        setEvents((prev) => [...prev.slice(-300), data]);
        handlerRef.current?.(data);
      };
      socket.onclose = () => {
        setWsConnected(false);
        if (!disposed) retry = setTimeout(connect, 2_000);
      };
      socket.onerror = () => socket?.close();
    };
    connect();

    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    };
  }, []);

  return events;
}
