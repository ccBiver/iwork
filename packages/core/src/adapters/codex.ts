import { spawn, type ChildProcess } from 'node:child_process';
import type { IworkEvent } from '@iwork/shared';
import { nowIso } from '../db.ts';
import { createLineSplitter, looksLikeAuthError, looksLikeAuthFailureMessage, tryParseJson, type AgentAdapter, type RunContext, type RunHandle } from './types.ts';
import type { LineHandlerContext } from './claude.ts';

interface CodexItem {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  exit_code?: number;
  status?: string;
}

export function createCodexLineHandler(ctx: LineHandlerContext): (line: string) => void {
  const { sessionId, agentId, model, onEvent } = ctx;
  // item.updated 携带"到目前为止"的全文，记录已发送长度做增量切片，实现流式输出
  const sentLens = new Map<string, number>();

  const emitMessageProgress = (item: CodexItem, completed: boolean) => {
    if (!item.text) return;
    const key = item.id ?? 'message';
    const sent = sentLens.get(key) ?? 0;
    if (completed && sent === 0) {
      // 整段一次性到达（旧版 CLI 无增量更新）：按整段消息发
      onEvent({ type: 'message.delta', sessionId, agentId, text: item.text, at: nowIso() });
      return;
    }
    if (item.text.length > sent) {
      onEvent({ type: 'message.delta', sessionId, agentId, text: item.text.slice(sent), partial: true, at: nowIso() });
      sentLens.set(key, item.text.length);
    }
    if (completed) sentLens.delete(key);
  };

  const emitItem = (item: CodexItem, completed: boolean) => {
    if (item.type === 'agent_message') {
      emitMessageProgress(item, completed);
    } else if (item.type === 'command_execution') {
      if (!completed && item.command) {
        onEvent({ type: 'tool.call', sessionId, agentId, tool: 'shell', detail: item.command.slice(0, 200), at: nowIso() });
      }
      if (completed) {
        onEvent({ type: 'tool.result', sessionId, agentId, tool: 'shell', ok: item.exit_code === 0, at: nowIso() });
      }
    } else if (item.type === 'reasoning' && completed && item.text) {
      onEvent({ type: 'message.delta', sessionId, agentId, text: `[思考] ${item.text.slice(0, 300)}`, at: nowIso() });
    }
  };

  return (line: string) => {
    const event = tryParseJson(line);
    if (!event) return;
    const type = String(event['type'] ?? '');
    const item = (event['item'] ?? null) as CodexItem | null;

    // 捕获 codex 原生 thread_id(thread.started),发 session.meta 供前端按记录存、下轮 resume
    if (type === 'thread.started') {
      const tid = event['thread_id'];
      if (typeof tid === 'string' && tid) {
        onEvent({ type: 'session.meta', sessionId, agentId, cliSessionId: tid, at: nowIso() });
      }
      return;
    }

    if (type === 'item.started' && item) {
      emitItem(item, false);
    } else if (type === 'item.updated' && item) {
      // agent_message 的增量更新（文本逐步增长）
      if (item.type === 'agent_message') emitMessageProgress(item, false);
    } else if (type === 'item.completed' && item) {
      emitItem(item, true);
    } else if (type === 'turn.completed') {
      const usage = event['usage'] as { input_tokens?: number; output_tokens?: number } | undefined;
      onEvent({
        type: 'usage',
        sessionId,
        agentId,
        model: model || 'codex-default',
        inputTokens: usage?.input_tokens ?? 0,
        outputTokens: usage?.output_tokens ?? 0,
        costUsd: null,
        at: nowIso(),
      });
    } else if (type === 'error') {
      const message = String(event['message'] ?? 'codex 报告错误');
      onEvent({ type: 'message.delta', sessionId, agentId, text: `[错误] ${message}`, at: nowIso() });
    }
  };
}

export const codexAdapter: AgentAdapter = {
  backend: 'codex',

  run(ctx: RunContext): RunHandle {
    const { session, agent, onEvent } = ctx;
    // 权限档位映射：plan=只读，safe=工作区内写，full=完全放开；未指定时 code 模式默认 safe。
    // ask(交互授权)是 claude 专属,codex 不支持 → 降级为 safe(工作区内写)这个中间档。
    const raw = ctx.permission ?? (session.mode === 'code' ? 'safe' : undefined);
    const permission = raw === 'ask' ? 'safe' : raw;
    const sandbox = permission === 'plan' ? 'read-only' : permission === 'safe' ? 'workspace-write' : permission === 'full' ? 'danger-full-access' : undefined;
    let cancelled = false;
    let current: ChildProcess | null = null;

    const spawnOnce = (resumeId: string | undefined, isFallback: boolean) => {
      // 续接同一记录的会话:codex exec resume <thread_id>,上下文由 codex 自管
      const args = resumeId ? ['exec', 'resume', resumeId, '--json', '--skip-git-repo-check'] : ['exec', '--json', '--skip-git-repo-check'];
      if (agent.model) args.push('-m', agent.model);
      if (resumeId) {
        // resume 子命令没有 --sandbox:用 -c 覆盖 sandbox_mode;full 用专门的 bypass flag
        if (sandbox === 'danger-full-access') args.push('--dangerously-bypass-approvals-and-sandbox');
        else if (sandbox) args.push('-c', `sandbox_mode="${sandbox}"`);
      } else if (sandbox) {
        args.push('--sandbox', sandbox);
      }
      args.push(session.prompt);

      const child = spawn('codex', args, { cwd: ctx.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      current = child;
      // 标记本次是否已产出内容：resume 失败且未产出才能安全回退，已出内容重跑会重复
      let produced = false;
      // 累积输出:认证错误可能以普通消息(stdout)而非 stderr 出现,检测要一起看
      let producedText = '';
      const onEventTracked = (event: IworkEvent) => {
        if (event.type === 'message.delta') {
          produced = true;
          producedText = `${producedText}${event.text}`.slice(-1000);
        }
        onEvent(event);
      };
      const handleLine = createCodexLineHandler({ sessionId: session.id, agentId: agent.id, model: agent.model, onEvent: onEventTracked });
      let stderrTail = '';

      child.stdout.on('data', createLineSplitter(handleLine));
      child.stderr.on('data', (chunk: Buffer) => {
        stderrTail = `${stderrTail}${chunk.toString()}`.slice(-1000);
      });

      child.on('error', (error) => {
        if (cancelled) return;
        onEvent({
          type: 'session.end',
          sessionId: session.id,
          agentId: agent.id,
          status: 'error',
          summary: `codex CLI 启动失败: ${error.message}`,
          at: nowIso(),
        });
      });

      child.on('close', (code) => {
        // 被取消:直接以 cancelled 收尾,确保前端能收到 session.end、清掉"执行中"
        if (cancelled) {
          onEvent({ type: 'session.end', sessionId: session.id, agentId: agent.id, status: 'cancelled', summary: '', at: nowIso() });
          return;
        }
        // 认证错误不靠退出码:可能以普通消息(stdout)出现且 code 0。命中即判出错。
        const authErr = looksLikeAuthError(stderrTail) || looksLikeAuthFailureMessage(producedText);
        // 续接失败且尚未产出任何内容：上次会话多半已失效，自动开新会话重试一次。
        // 认证错误不回退——重试也过不了登录。
        if (code !== 0 && resumeId && !isFallback && !produced && !authErr) {
          onEvent({ type: 'message.delta', sessionId: session.id, agentId: agent.id, text: '（无法接续上次会话，已开启新会话继续，可能不记得之前的内容）\n\n', at: nowIso() });
          spawnOnce(undefined, true);
          return;
        }
        if (authErr) onEvent({ type: 'auth.required', backend: 'codex', sessionId: session.id, at: nowIso() });
        const ok = code === 0 && !authErr;
        onEvent({
          type: 'session.end',
          sessionId: session.id,
          agentId: agent.id,
          status: ok ? 'done' : 'error',
          summary: ok ? '' : authErr ? 'Codex 登录已过期或未登录，请重新登录后重试' : `codex 退出码 ${code}: ${stderrTail.trim()}`,
          at: nowIso(),
        });
      });
    };

    spawnOnce(ctx.resumeId || undefined, false);
    return { cancel: () => { cancelled = true; current?.kill('SIGTERM'); } };
  },
};
