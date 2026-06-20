import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EventBus } from './bus.ts';
import { nowIso } from './db.ts';
import { getSession } from './store/sessions.ts';

export type PermissionBehavior = 'allow' | 'deny';
export interface PermissionDecision {
  behavior: PermissionBehavior;
  message?: string;
}

interface Pending {
  id: string;
  sessionId: string;
  tool: string;
  resolve: (decision: PermissionDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

// 用户没点的超时时长:到点自动拒绝(claude 那边 MCP_TOOL_TIMEOUT 设得更长,由这里先决出结果)
const DECISION_TIMEOUT_MS = 5 * 60_000;

// 把工具入参压成一行摘要,给用户判断"要不要放行"
function summarizeInput(tool: string, input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const obj = input as Record<string, unknown>;
  const pick = (k: string): string => (typeof obj[k] === 'string' ? (obj[k] as string) : '');
  const raw =
    pick('command') || pick('file_path') || pick('path') || pick('url') || pick('pattern') || pick('description');
  const text = raw || JSON.stringify(obj);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

// ask 模式的授权中枢:权限桥把 claude 的工具请求转到这里,挂起等前端决议;
// 支持"本会话始终允许某工具"以减少打扰。
export class PermissionBroker {
  private readonly pending = new Map<string, Pending>();
  // sessionId -> 该会话已"始终允许"的工具名集合
  private readonly alwaysAllow = new Map<string, Set<string>>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly bus: EventBus,
  ) {}

  // 桥调用:发起一次授权请求,返回 Promise(用户决议/超时后 resolve)
  request(sessionId: string, tool: string, input: unknown): Promise<PermissionDecision> {
    // 本会话已对该工具"始终允许" → 立即放行,不打扰
    if (this.alwaysAllow.get(sessionId)?.has(tool)) {
      return Promise.resolve({ behavior: 'allow' });
    }
    const id = randomUUID();
    const session = getSession(this.db, sessionId);
    const agentId = session?.agentId ?? '';
    return new Promise<PermissionDecision>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.bus.publish({ type: 'permission.resolved', id, sessionId, behavior: 'deny', at: nowIso() });
        resolve({ behavior: 'deny', message: '授权超时,已自动拒绝' });
      }, DECISION_TIMEOUT_MS);
      this.pending.set(id, { id, sessionId, tool, resolve, timer });
      this.bus.publish({
        type: 'permission.request',
        id,
        sessionId,
        agentId,
        tool,
        summary: summarizeInput(tool, input),
        at: nowIso(),
      });
    });
  }

  // 前端决议:allow/deny;scope==='always' 时本会话后续同工具免问
  respond(id: string, behavior: PermissionBehavior, scope: 'once' | 'always' = 'once'): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    if (behavior === 'allow' && scope === 'always') {
      const set = this.alwaysAllow.get(entry.sessionId) ?? new Set<string>();
      set.add(entry.tool);
      this.alwaysAllow.set(entry.sessionId, set);
    }
    this.bus.publish({ type: 'permission.resolved', id, sessionId: entry.sessionId, behavior, at: nowIso() });
    entry.resolve({ behavior, message: behavior === 'deny' ? '用户拒绝了该操作' : undefined });
    return true;
  }

  // 会话结束:清掉该会话所有挂起请求(自动拒绝)与 always 记忆,避免泄漏
  clearSession(sessionId: string): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.sessionId !== sessionId) continue;
      clearTimeout(entry.timer);
      this.pending.delete(entry.id);
      this.bus.publish({ type: 'permission.resolved', id: entry.id, sessionId, behavior: 'deny', at: nowIso() });
      entry.resolve({ behavior: 'deny', message: '会话已结束' });
    }
    this.alwaysAllow.delete(sessionId);
  }
}
