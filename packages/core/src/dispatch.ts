import type { DatabaseSync } from 'node:sqlite';
import type { Session, TaskCard } from '@iwork/shared';
import type { EventBus } from './bus.ts';
import type { Runner } from './runner.ts';
import { getAgent } from './store/agents.ts';
import { getTask, updateTask } from './store/tasks.ts';
import { latestSessionForTask, sessionEvents } from './store/sessions.ts';

// 取某任务最近一次执行的回复文本(拼接流式片段),作为它的"产出"传给下游任务
function taskResultText(db: DatabaseSync, taskId: string): string {
  const sess = latestSessionForTask(db, taskId);
  if (!sess) return '';
  let text = '';
  for (const e of sessionEvents(db, sess.id)) {
    if (e.type === 'message.delta') text += e.text;
  }
  return text.trim();
}

// 前置任务是否全部完成；已删除的依赖视为满足，避免任务被永久卡住
export function depsSatisfied(db: DatabaseSync, task: TaskCard): boolean {
  return task.deps.every((depId) => {
    const dep = getTask(db, depId);
    return !dep || dep.status === 'done';
  });
}


export interface DispatchResult {
  session?: Session;
  error?: string;
  code: number;
}

export function dispatchTaskById(db: DatabaseSync, bus: EventBus, runner: Runner, taskId: string): DispatchResult {
  const task = getTask(db, taskId);
  if (!task) return { error: '任务不存在', code: 404 };
  if (!task.assigneeId) return { error: '任务未指派 agent', code: 400 };
  const agent = getAgent(db, task.assigneeId);
  if (!agent) return { error: '指派的 agent 不存在', code: 404 };
  if (agent.status === 'thinking' || agent.status === 'working') {
    return { error: `${agent.name} 正忙，请稍后`, code: 409 };
  }
  // 上次的打回意见/失败原因拼进 prompt，agent 重做时有的放矢（通过存档不算反馈）
  const feedback = task.feedback && !task.feedback.includes('验收通过') ? task.feedback : '';
  const feedbackBlock = feedback ? `\n\n【上次执行的反馈】${feedback}\n请针对反馈修正后再完成任务。` : '';
  // 前置任务的产出注入:下游成员据此衔接(读不到文件的非代码结论也能拿到);各段截断防 prompt 过大
  const depBlock = (task.deps ?? [])
    .map((depId) => {
      const dep = getTask(db, depId);
      const res = taskResultText(db, depId);
      if (!dep || !res) return '';
      const trimmed = res.length > 2000 ? `…(节选)\n${res.slice(-2000)}` : res;
      return `【前置任务「${dep.title}」的产出】\n${trimmed}`;
    })
    .filter(Boolean)
    .join('\n\n');
  const depPrefix = depBlock ? `${depBlock}\n\n---\n\n` : '';
  // 收尾总结"面向下游"：把对后续任务有用的关键信息也带上,这样依赖链上每一跳都把精华往下传,
  // 即使没有共享 workspace、链很长,下游也不至于丢上游结论
  const prompt = `${depPrefix}任务：${task.title}\n\n${task.description || '（无详细描述）'}${feedbackBlock}\n\n请完成该任务。结束时用一段话总结：你的产出/结论、对后续任务有用的关键信息、以及产物位置（文件/路径等，若有）。`;
  let session: Session;
  try {
    // 任务自带的工作目录优先（秘书拆解时由目标的工作空间带入）；默认安全编辑权限
    session = runner.startRun(agent, prompt, 'work', task.id, task.workdir || null, 'safe');
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : '启动失败', code: 429 };
  }
  const moved = updateTask(db, task.id, { status: 'in_progress' });
  if (moved) bus.publish({ type: 'task.updated', taskId: moved.id, status: moved.status, at: moved.updatedAt });
  return { session, code: 201 };
}
