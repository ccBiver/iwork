import { useSyncExternalStore } from 'react';

// 全局错误弹窗：运行出错、发送失败等面向用户的错误统一弹窗展示，不再塞进页面里。
export interface Notice {
  title: string;
  detail: string;
}

let current: Notice | null = null;
const listeners = new Set<() => void>();

export function notifyError(detail: string, title = '出错了'): void {
  current = { title, detail: detail || '未知错误' };
  for (const fn of listeners) fn();
}

export function dismissNotice(): void {
  current = null;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useNotice(): Notice | null {
  return useSyncExternalStore(subscribe, () => current);
}
