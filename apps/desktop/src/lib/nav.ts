// 跨页面导航信号：看板卡片跳转会话回放等场景使用。
// 与 taskRecords 的 openTask 同一模式：先记下待打开项，由目标页挂载时消费。

let pendingSessionId: string | undefined;
const listeners = new Set<(page: string) => void>();

export function navigateTo(page: string, sessionId?: string): void {
  if (sessionId !== undefined) pendingSessionId = sessionId;
  for (const fn of listeners) fn(page);
}

export function onNavigate(fn: (page: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function consumePendingSession(): string | undefined {
  const value = pendingSessionId;
  pendingSessionId = undefined;
  return value;
}
