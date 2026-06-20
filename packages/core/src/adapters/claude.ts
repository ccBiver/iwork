import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { IworkEvent } from '@iwork/shared';
import { configuredMcpServers, resolveBin } from '../env.ts';
import { nowIso } from '../db.ts';
import { createLineSplitter, looksLikeAuthError, looksLikeAuthFailureMessage, tryParseJson, type AgentAdapter, type RunContext, type RunHandle } from './types.ts';

interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  id?: string;
  input?: Record<string, unknown>;
  is_error?: boolean;
  tool_use_id?: string;
}

export interface LineHandlerContext {
  sessionId: string;
  agentId: string;
  model: string;
  onEvent: (event: IworkEvent) => void;
}

function summarizeToolInput(input: Record<string, unknown> | undefined): string {
  if (!input) return '';
  const text = JSON.stringify(input);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

export function createClaudeLineHandler(ctx: LineHandlerContext): (line: string) => void {
  const { sessionId, agentId, model, onEvent } = ctx;
  const toolNames = new Map<string, string>();
  // 收到过流式片段后，跳过随后整条 assistant 消息里的文本块，避免内容重复
  let streamedText = false;
  let metaSent = false;

  return (line: string) => {
    const event = tryParseJson(line);
    if (!event) return;
    // 捕获 claude 原生 session_id(各事件顶层都带),发一次 session.meta 供前端按记录存、下轮 --resume
    const cliId = event['session_id'];
    if (!metaSent && typeof cliId === 'string' && cliId) {
      metaSent = true;
      onEvent({ type: 'session.meta', sessionId, agentId, cliSessionId: cliId, at: nowIso() });
    }
    const type = event['type'];

    if (type === 'stream_event') {
      // --include-partial-messages：逐 token 的原始流事件
      const inner = event['event'] as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta' && inner.delta.text) {
        streamedText = true;
        onEvent({ type: 'message.delta', sessionId, agentId, text: inner.delta.text, partial: true, at: nowIso() });
      }
      return;
    }

    if (type === 'assistant' || type === 'user') {
      const message = event['message'] as { content?: ContentBlock[] } | undefined;
      const skipText = type === 'assistant' && streamedText;
      if (type === 'assistant') streamedText = false;
      for (const block of message?.content ?? []) {
        if (block.type === 'text' && block.text) {
          if (!skipText) onEvent({ type: 'message.delta', sessionId, agentId, text: block.text, at: nowIso() });
        } else if (block.type === 'tool_use' && block.name) {
          if (block.id) toolNames.set(block.id, block.name);
          onEvent({
            type: 'tool.call',
            sessionId,
            agentId,
            tool: block.name,
            detail: summarizeToolInput(block.input),
            at: nowIso(),
          });
        } else if (block.type === 'tool_result') {
          const tool = (block.tool_use_id && toolNames.get(block.tool_use_id)) ?? 'tool';
          onEvent({ type: 'tool.result', sessionId, agentId, tool, ok: block.is_error !== true, at: nowIso() });
        }
      }
    } else if (type === 'result') {
      const usage = event['usage'] as { input_tokens?: number; output_tokens?: number } | undefined;
      onEvent({
        type: 'usage',
        sessionId,
        agentId,
        model: model || 'claude-default',
        inputTokens: usage?.input_tokens ?? 0,
        outputTokens: usage?.output_tokens ?? 0,
        costUsd: typeof event['total_cost_usd'] === 'number' ? (event['total_cost_usd'] as number) : null,
        at: nowIso(),
      });
    }
  };
}

export const claudeAdapter: AgentAdapter = {
  backend: 'claude',

  run(ctx: RunContext): RunHandle {
    const { session, agent, onEvent } = ctx;
    const permission = ctx.permission ?? (session.mode === 'code' ? 'safe' : undefined);
    let cancelled = false;
    let current: ChildProcess | null = null;

    const spawnOnce = (resumeId: string | undefined, isFallback: boolean) => {
      const args = ['-p', session.prompt, '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
      // 续接同一记录的会话:claude 自己管上下文(含超限自动压缩),行为对齐 Claude Code
      if (resumeId) args.push('--resume', resumeId);
      // 附件所在目录加入可访问范围,否则工作区之外的文件(如聊天拖入的 PDF)读不到、
      // 模型会误以为需要"授权"。--add-dir 可重复。
      for (const dir of ctx.extraDirs ?? []) args.push('--add-dir', dir);
      // 预批一批只读工具:-p 无人值守模式无法弹窗审批,不显式 allow 就会被拒、
      // 模型臆造"请授权"。allowedTools 只是免审批名单,不限制其余工具(仍受 permission-mode 管)。
      // WebFetch/WebSearch:用户常贴 URL 让成员抓取分析,只读无副作用,始终放行。
      const allowed = ['WebFetch', 'WebSearch'];
      // 工作区已 codegraph init(存在 .codegraph/)→ 放行其 MCP 工具;未建索引则不加,自然退回 grep
      const hasCodegraph = !!(ctx.cwd && existsSync(path.join(ctx.cwd, '.codegraph')));
      if (hasCodegraph) allowed.push('mcp__codegraph');
      // 预批用户自己配置的 MCP 服务(figma/drawio/agentmemory…):在 iwork 里调用 MCP 默认即同意,
      // 否则 headless 下会卡在 Claude Code 的终端授权框(弹不出来)。
      for (const s of configuredMcpServers()) allowed.push(`mcp__${s}`);
      args.push('--allowedTools', allowed.join(','));
      if (agent.model) args.push('--model', agent.model);
      if (agent.systemPrompt) args.push('--append-system-prompt', agent.systemPrompt);
      // 权限档位映射：plan=只读规划，safe=工作区内编辑，full=完全放开；未指定时 code 模式默认 safe
      if (permission === 'plan') args.push('--permission-mode', 'plan');
      else if (permission === 'safe') args.push('--permission-mode', 'acceptEdits');
      else if (permission === 'full') args.push('--permission-mode', 'bypassPermissions');

      // 本次要注入的 MCP servers(不依赖用户全局 codegraph install,iwork 自己接):
      // - codegraph:工作区已建索引就直接挂上 serve --mcp(按工作区路径),"项目 init 过即可用"
      // - iwork-permissions:ask 模式(交互授权)的桥
      const bridge = ctx.askPermission;
      const mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {};
      if (hasCodegraph && ctx.cwd) {
        mcpServers['codegraph'] = { command: resolveBin('codegraph') ?? 'codegraph', args: ['serve', '--mcp', '-p', ctx.cwd] };
      }
      if (bridge) {
        mcpServers['iwork-permissions'] = {
          command: bridge.command,
          args: bridge.args,
          env: { IWORK_PORT: String(bridge.port), IWORK_SESSION_ID: session.id },
        };
      }
      // 不加 --strict-mcp-config:与用户已配置的其它 MCP(如 figma/drawio/agentmemory)并存
      if (Object.keys(mcpServers).length > 0) args.push('--mcp-config', JSON.stringify({ mcpServers }));
      if (bridge) {
        // ask 模式:把写/执行类工具标为 ask,经权限桥转给用户逐次决议;不设 permission-mode(用 default)
        const settings = JSON.stringify({ permissions: { ask: ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'] } });
        args.push('--permission-prompt-tool', 'mcp__iwork-permissions__approve', '--settings', settings);
      }

      // ask 模式下 claude 调用授权工具会阻塞等用户点击,放宽 MCP 工具超时(默认偏短)
      const env = bridge ? { ...process.env, MCP_TOOL_TIMEOUT: '600000' } : process.env;
      const child = spawn('claude', args, { cwd: ctx.cwd, stdio: ['ignore', 'pipe', 'pipe'], env });
      current = child;
      // 标记本次是否已产出内容：用于判断 resume 失败能否安全回退（已出过内容就不能重跑，会重复）
      let produced = false;
      // 累积输出文本:claude 未登录时会把 "Not logged in · Please run /login" 当普通消息打到
      // stdout(而非 stderr),故认证检测要连这部分一起看
      let producedText = '';
      const onEventTracked = (event: IworkEvent) => {
        if (event.type === 'message.delta') {
          produced = true;
          producedText = `${producedText}${event.text}`.slice(-1000);
        }
        onEvent(event);
      };
      const handleLine = createClaudeLineHandler({ sessionId: session.id, agentId: agent.id, model: agent.model, onEvent: onEventTracked });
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
          summary: `claude CLI 启动失败: ${error.message}`,
          at: nowIso(),
        });
      });

      child.on('close', (code) => {
        // 被取消:不做回退/认证判断,直接以 cancelled 收尾——否则前端永远收不到 session.end、卡在"执行中"
        if (cancelled) {
          onEvent({ type: 'session.end', sessionId: session.id, agentId: agent.id, status: 'cancelled', summary: '', at: nowIso() });
          return;
        }
        // 认证错误:未登录时 claude 可能把错误当普通消息打到 stdout 且退出码 0,故不靠退出码,
        // 看 stderr 或正文。命中则即便 code===0 也判为出错(它其实啥也没做)。
        const authErr = looksLikeAuthError(stderrTail) || looksLikeAuthFailureMessage(producedText);
        // 续接失败且尚未产出任何内容：上次会话多半已失效，自动开新会话重试一次。
        // 但认证错误不回退——重试也照样过不了登录,直接报登录过期。
        if (code !== 0 && resumeId && !isFallback && !produced && !authErr) {
          onEvent({ type: 'message.delta', sessionId: session.id, agentId: agent.id, text: '（无法接续上次会话，已开启新会话继续，可能不记得之前的内容）\n\n', at: nowIso() });
          spawnOnce(undefined, true);
          return;
        }
        if (authErr) onEvent({ type: 'auth.required', backend: 'claude', sessionId: session.id, at: nowIso() });
        const ok = code === 0 && !authErr;
        onEvent({
          type: 'session.end',
          sessionId: session.id,
          agentId: agent.id,
          status: ok ? 'done' : 'error',
          summary: ok ? '' : authErr ? 'Claude 登录已过期或未登录，请重新登录后重试' : `claude 退出码 ${code}: ${stderrTail.trim()}`,
          at: nowIso(),
        });
      });
    };

    const begin = () => {
      // 取消发生在 sync 阶段(claude 还没起):同样要补一个 session.end,否则前端卡"执行中"
      if (cancelled) {
        onEvent({ type: 'session.end', sessionId: session.id, agentId: agent.id, status: 'cancelled', summary: '', at: nowIso() });
        return;
      }
      spawnOnce(ctx.resumeId || undefined, false);
    };

    // 工作区已建 codegraph 索引:启动 claude 前先增量 sync 一次。
    // serve --mcp 的文件监听只在它存活期间生效,而 iwork 每次会话才拉起一个新的 serve——
    // 上次会话之后切分支/外部改动(那时没监听)不会在启动时自动并入,索引会过期。
    // sync 是增量的(无改动近乎瞬时),把这段差异补上;codegraph 缺失/出错则跳过,照常启动。
    if (ctx.cwd && existsSync(path.join(ctx.cwd, '.codegraph'))) {
      const syncChild = spawn(resolveBin('codegraph') ?? 'codegraph', ['sync', '--quiet', ctx.cwd], { stdio: 'ignore' });
      current = syncChild;
      const timer = setTimeout(() => {
        try {
          syncChild.kill();
        } catch {
          // 已退出
        }
      }, 20_000); // 防止异常卡死阻塞会话
      const proceed = () => {
        clearTimeout(timer);
        begin();
      };
      syncChild.on('close', proceed);
      syncChild.on('error', proceed); // codegraph 未安装/无法执行 → 跳过同步
    } else {
      begin();
    }
    return { cancel: () => { cancelled = true; current?.kill('SIGTERM'); } };
  },
};
