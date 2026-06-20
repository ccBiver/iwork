import { useEffect, useState } from 'react';
import type { IworkEvent } from '@iwork/shared';
import { fmtDuration, setRecordPlanning, setRecordRunning, setTaskRecords, type ThreadMessage } from './taskRecords.ts';

// 待用户决议的工具授权(ask 模式),按任务记录归类
export interface PendingPermission {
  id: string;
  sessionId: string;
  tool: string;
  summary: string;
}
const pendingByRecord = new Map<string, PendingPermission[]>();
const permListeners = new Set<() => void>();
function emitPerm(): void {
  for (const fn of permListeners) fn();
}

// 订阅某记录的待授权列表;输入框上方据此渲染允许/拒绝
export function usePendingPermissions(recordId: string | null): PendingPermission[] {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    permListeners.add(fn);
    return () => {
      permListeners.delete(fn);
    };
  }, []);
  return recordId ? pendingByRecord.get(recordId) ?? [] : [];
}

// 成员当前在做什么(最近一次工具活动),给"正在执行"指示一行可见的进度
const activityByRecord = new Map<string, string>();
const activityListeners = new Set<() => void>();
function setActivity(recordId: string, text: string): void {
  if (text) activityByRecord.set(recordId, text);
  else activityByRecord.delete(recordId);
  for (const fn of activityListeners) fn();
}
export function useRecordActivity(recordId: string | null): string {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    activityListeners.add(fn);
    return () => {
      activityListeners.delete(fn);
    };
  }, []);
  return recordId ? activityByRecord.get(recordId) ?? '' : '';
}

// 把工具调用翻译成人话,让用户看到"它在干嘛"而不是干等
function describeTool(tool: string, detail: string): string {
  const d = detail ? ` ${detail.slice(0, 60)}` : '';
  if (/codegraph/i.test(tool)) return '正在检索代码图…';
  if (tool === 'Read') return `正在读取${d}`;
  if (tool === 'Write' || /edit/i.test(tool)) return `正在修改${d}`;
  if (tool === 'Bash' || tool === 'shell') return `正在执行命令${d}`;
  if (tool === 'Grep' || tool === 'Glob') return '正在检索代码…';
  if (tool === 'WebFetch' || tool === 'WebSearch') return '正在联网查阅…';
  if (tool === 'TodoWrite') return '正在梳理任务…';
  return `正在使用 ${tool}…`;
}

// 全局运行服务：在 App（常驻窗口）里消费事件，把 chat/code 会话的流式输出写进对应任务记录，
// 并维护"运行中"状态。这样即使离开任务页，输出也不会丢、状态也不会消失。
// 只处理本窗口发起、且已登记的会话（owned），避免与桌宠窗口重复追加。
const owned = new Map<string, { recordId: string; start: number }>();
const startByRecord = new Map<string, number>();
// 工具调用后到达的下一段文字需另起段落的记录集合
const breakNext = new Set<string>();

// 任务页发起 chat/code 运行时登记：会话 → 记录，标记运行中 + 首个输出前的"准备中"
export function registerRun(sessionId: string, recordId: string): void {
  const start = Date.now();
  owned.set(sessionId, { recordId, start });
  startByRecord.set(recordId, start);
  setRecordRunning(recordId, true);
  setRecordPlanning(recordId, true);
}

// 某记录本次运行的开始时间（用于切走再回来时仍能显示耗时）；0 表示当前未在运行
export function getRunStart(recordId: string): number {
  return startByRecord.get(recordId) ?? 0;
}

function appendAgent(recordId: string, text: string, partial: boolean | undefined): void {
  setTaskRecords((prev) =>
    prev.map((r) => {
      if (r.id !== recordId) return r;
      const thread = [...r.thread];
      const last = thread[thread.length - 1];
      if (last && last.role === 'agent') {
        thread[thread.length - 1] = { role: 'agent', text: partial ? `${last.text}${text}` : `${last.text}\n${text}`.trim() };
      } else {
        thread.push({ role: 'agent', text });
      }
      return { ...r, thread, updatedAt: Date.now() };
    }),
  );
}

function appendMeta(recordId: string, status: string, start: number): void {
  const duration = start ? fmtDuration(Date.now() - start) : '';
  // 记录里只留简短一行；错误详情走全局弹窗（notifyError），不塞进页面
  const label = status === 'done' ? '已完成' : status === 'error' ? '会话出错' : status === 'cancelled' ? '已停止' : '已结束';
  const meta: ThreadMessage = { role: 'meta', text: `${label}${duration ? ` · 用时 ${duration}` : ''}` };
  setTaskRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, thread: [...r.thread, meta], updatedAt: Date.now() } : r)));
}

// 喂事件：只处理已登记会话的流式增量与结束
export function feedRunEvent(event: IworkEvent): void {
  if (!('sessionId' in event) || !event.sessionId) return;
  const info = owned.get(event.sessionId);
  if (!info) return;
  if (event.type === 'session.meta') {
    // 存下 CLI 原生会话 id,同一记录下轮带 --resume 续接(多轮记忆)
    setTaskRecords((prev) => prev.map((r) => (r.id === info.recordId ? { ...r, resumeId: event.cliSessionId } : r)));
  } else if (event.type === 'message.delta') {
    setRecordPlanning(info.recordId, false); // 首个输出 → 不再是"准备中"，但仍运行中
    setActivity(info.recordId, ''); // 开始出文字了,清掉工具活动提示
    // 工具调用打断后又开始说话:这段是新的"思考",前面补一个段落空行,避免和上一段糊在一起
    const lead = breakNext.has(info.recordId) ? '\n\n' : '';
    breakNext.delete(info.recordId);
    appendAgent(info.recordId, `${lead}${event.text}`, event.partial);
  } else if (event.type === 'tool.call') {
    // 成员已开始动手(读文件/检索/执行)——不是"准备中"了。退出过渡页,并显示在做什么,
    // 让长时间纯工具阶段(如读 PDF、检索大仓库)也能看到进度,而非干等"正在准备执行"
    setRecordPlanning(info.recordId, false);
    setActivity(info.recordId, describeTool(event.tool, event.detail));
    breakNext.add(info.recordId); // 下一段文字另起段落
  } else if (event.type === 'auth.required') {
    // 把刚流式进来的原始英文报错(Not logged in · Please run /login)换成友好中文,
    // 真正的"去登录"操作走顶部横幅
    const name = event.backend === 'claude' ? 'Claude' : 'Codex';
    setTaskRecords((prev) =>
      prev.map((r) => {
        if (r.id !== info.recordId) return r;
        const thread = [...r.thread];
        const tip = `${name} 未登录或登录已过期,请用顶部横幅的「登录」重新登录后重试。`;
        const last = thread[thread.length - 1];
        if (last && last.role === 'agent') thread[thread.length - 1] = { role: 'agent', text: tip };
        else thread.push({ role: 'agent', text: tip });
        return { ...r, thread, updatedAt: Date.now() };
      }),
    );
  } else if (event.type === 'permission.request') {
    // 新的待授权:压入该记录的列表,输入框上方弹出允许/拒绝。
    // 同时退出"准备中"——已经在等用户了,不能再用全屏过渡盖住审批条。
    setRecordPlanning(info.recordId, false);
    const list = pendingByRecord.get(info.recordId) ?? [];
    pendingByRecord.set(info.recordId, [...list, { id: event.id, sessionId: event.sessionId, tool: event.tool, summary: event.summary }]);
    emitPerm();
  } else if (event.type === 'permission.resolved') {
    // 已决议(用户点了/超时/会话结束):从列表移除
    const list = pendingByRecord.get(info.recordId) ?? [];
    pendingByRecord.set(info.recordId, list.filter((p) => p.id !== event.id));
    emitPerm();
  } else if (event.type === 'session.end') {
    // 出错详情已作为回复流式出现在对话里，加一条简短「会话出错」收尾即可，不再弹窗
    appendMeta(info.recordId, event.status, info.start);
    setRecordPlanning(info.recordId, false);
    setRecordRunning(info.recordId, false);
    setActivity(info.recordId, '');
    breakNext.delete(info.recordId);
    startByRecord.delete(info.recordId);
    owned.delete(event.sessionId);
    // 会话结束清掉残留的待授权条
    if (pendingByRecord.has(info.recordId)) {
      pendingByRecord.delete(info.recordId);
      emitPerm();
    }
  }
}
