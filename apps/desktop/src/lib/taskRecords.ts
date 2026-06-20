import { useSyncExternalStore } from 'react';
import type { AgentMode } from '@iwork/shared';

export interface ThreadMessage {
  // meta：元信息行（如完成耗时），不参与对话上下文
  role: 'user' | 'agent' | 'meta';
  text: string;
  // 附件图片预览（dataURL 缩略图或 daemon 预览地址），展示在气泡顶部
  images?: string[];
}

// 任务记录：一条记录 = 一次对话/任务的完整线程，存本地。
// 侧栏（App）和任务页（TaskPage）共享，这里做一个最小的外部 store。
export interface TaskRecord {
  id: string;
  name: string;
  mode: AgentMode;
  agentId: string;
  thread: ThreadMessage[];
  updatedAt: number;
  // 最近一次运行的会话 id：刘海点会话时据此定位回对应任务记录
  sessionId?: string;
  // 本任务名下的全部会话 id：刘海按任务去重（同一任务多次提问只显示最新一条）
  sessionIds?: string[];
  // 该任务选定的工作空间（code/work 模式）；按记录存，互不影响
  workspace?: string;
  // work 模式：秘书拆解的目标 id；有它则该记录渲染为专属看板（按 goalId 过滤）
  goalId?: string;
  // CLI 原生会话 id（claude session_id / codex thread_id）：同一记录下轮 --resume 续接,实现多轮记忆
  resumeId?: string;
}

const KEY = 'iwork-task-records';
const MAX = 50;

function load(): TaskRecord[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as TaskRecord[]) : [];
  } catch {
    return [];
  }
}

let records: TaskRecord[] = load();
let activeId = '';
const listeners = new Set<() => void>();

// 已删除会话墓碑表：刘海展示的是 daemon 会话，删除任务记录后需据此把对应会话从刘海隐藏，
// 跨窗口（localStorage）共享、收起重开仍生效
const DKEY = 'iwork-dismissed-sessions';
function loadDismissed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DKEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}
let dismissed: string[] = loadDismissed();

// 已隐藏的 work 目标墓碑（按 goalId）：work 目标会并行/持续派发多个会话，按 session id 打墓碑追不全，
// 改按 goalId 整组隐藏，无论现在/以后派发多少会话都一次干净。刘海"移除"目标 + 侧栏删 work 记录都写它。
const GKEY = 'iwork-dismissed-goals';
function loadDismissedGoals(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(GKEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}
let dismissedGoals: string[] = loadDismissedGoals();

// 跨窗口同步：WKWebView 的 storage 事件不可靠，改用 Tauri 事件广播 + 各窗口重读。
// 任何窗口改了记录/墓碑就 broadcast，所有窗口（含发起方，幂等）收到后重新 load。
function broadcastChange(): void {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  void import('@tauri-apps/api/event').then(({ emit }) => emit('iwork-records-changed')).catch(() => undefined);
}

if (typeof window !== 'undefined') {
  // 浏览器/同源多标签的兜底
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) records = load();
    else if (event.key === DKEY) dismissed = loadDismissed();
    else if (event.key === GKEY) dismissedGoals = loadDismissedGoals();
    else return;
    for (const fn of listeners) fn();
  });
  // Tauri 多窗口的主路径
  if ('__TAURI_INTERNALS__' in window) {
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen('iwork-records-changed', () => {
        records = load();
        dismissed = loadDismissed();
        dismissedGoals = loadDismissedGoals();
        for (const fn of listeners) fn();
      }),
    );
  }
}

export function getDismissedSessions(): string[] {
  return dismissed;
}

export function dismissSession(sessionId: string): void {
  if (!sessionId || dismissed.includes(sessionId)) return;
  dismissed = [...dismissed, sessionId].slice(-300);
  try {
    localStorage.setItem(DKEY, JSON.stringify(dismissed));
  } catch {
    // 持久化失败不影响当前会话
  }
  for (const fn of listeners) fn();
  broadcastChange();
}

export function useDismissedSessions(): string[] {
  return useSyncExternalStore(subscribe, getDismissedSessions);
}

export function getDismissedGoals(): string[] {
  return dismissedGoals;
}

export function dismissGoal(goalId: string): void {
  if (!goalId || dismissedGoals.includes(goalId)) return;
  dismissedGoals = [...dismissedGoals, goalId].slice(-200);
  try {
    localStorage.setItem(GKEY, JSON.stringify(dismissedGoals));
  } catch {
    // 持久化失败不影响当前会话
  }
  for (const fn of listeners) fn();
  broadcastChange();
}

export function useDismissedGoals(): string[] {
  return useSyncExternalStore(subscribe, getDismissedGoals);
}

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getTaskRecords(): TaskRecord[] {
  return records;
}

// 重新从 localStorage 读取（跨窗口 storage 事件在 WKWebView 里不可靠，
// 刘海等独立窗口靠主动重载拿到主窗口的最新写入）
export function reloadTaskRecords(): void {
  records = load();
  emit();
}

export function setTaskRecords(updater: (prev: TaskRecord[]) => TaskRecord[]): void {
  records = updater(records).slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(records));
  } catch {
    // 持久化失败不影响当前会话
  }
  emit();
  broadcastChange();
}

export function useTaskRecords(): TaskRecord[] {
  return useSyncExternalStore(subscribe, getTaskRecords);
}

export function getActiveTaskId(): string {
  return activeId;
}

export function setActiveTaskId(id: string): void {
  activeId = id;
  emit();
}

export function useActiveTaskId(): string {
  return useSyncExternalStore(subscribe, getActiveTaskId);
}

// 打开任务信号：侧栏点击时 TaskPage 可能尚未挂载，先记下待打开项由其挂载时消费
let pendingOpen: string | null | undefined;
const openListeners = new Set<(id: string | null) => void>();

export function openTask(id: string | null): void {
  pendingOpen = id;
  for (const fn of openListeners) fn(id);
}

export function consumePendingTask(): string | null | undefined {
  const value = pendingOpen;
  pendingOpen = undefined;
  return value;
}

export function onOpenTask(fn: (id: string | null) => void): () => void {
  openListeners.add(fn);
  return () => openListeners.delete(fn);
}

// 从「计划」开始一项：跳到任务页、新建任务、预填文本与模式（用户再选执行人/工作空间后发送）
type TaskDraft = { text: string; mode: AgentMode; agentId?: string };
let pendingDraft: TaskDraft | undefined;
const draftListeners = new Set<(draft: TaskDraft) => void>();

export function startTaskDraft(text: string, mode: AgentMode, agentId?: string): void {
  pendingDraft = { text, mode, agentId };
  for (const fn of draftListeners) fn(pendingDraft);
}

export function consumePendingDraft(): TaskDraft | undefined {
  const value = pendingDraft;
  pendingDraft = undefined;
  return value;
}

export function onStartDraft(fn: (draft: TaskDraft) => void): () => void {
  draftListeners.add(fn);
  return () => draftListeners.delete(fn);
}

// 正在规划（秘书拆解）中的记录 id：提到模块级，切走页面再回来仍能显示"规划中"而非空白
let planningRecords = new Set<string>();
export function setRecordPlanning(recordId: string, on: boolean): void {
  const next = new Set(planningRecords);
  if (on) next.add(recordId);
  else next.delete(recordId);
  planningRecords = next;
  for (const fn of listeners) fn();
}
export function getPlanningRecords(): Set<string> {
  return planningRecords;
}
export function usePlanningRecords(): Set<string> {
  return useSyncExternalStore(subscribe, getPlanningRecords);
}

// 运行中的记录 id：chat/code 会话整个运行期间为真（planningRecords 只在首个输出前为真）。
// 用于按钮禁用、运行指示器，切走页面再回来仍能反映"运行中"。
let runningRecords = new Set<string>();
export function setRecordRunning(recordId: string, on: boolean): void {
  const next = new Set(runningRecords);
  if (on) next.add(recordId);
  else next.delete(recordId);
  runningRecords = next;
  for (const fn of listeners) fn();
}
export function getRunningRecords(): Set<string> {
  return runningRecords;
}
export function useRunningRecords(): Set<string> {
  return useSyncExternalStore(subscribe, getRunningRecords);
}

export function fmtDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

export function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
