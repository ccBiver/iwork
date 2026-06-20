import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IworkEvent } from '@iwork/shared';
import { createClaudeLineHandler } from '../src/adapters/claude.ts';
import { createCodexLineHandler } from '../src/adapters/codex.ts';
import { looksLikeAuthError, looksLikeAuthFailureMessage } from '../src/adapters/types.ts';

const CTX = { sessionId: 's1', agentId: 'a1', model: 'test-model' };

function collect(handler: (ctx: typeof CTX & { onEvent: (e: IworkEvent) => void }) => (line: string) => void, lines: string[]): IworkEvent[] {
  const events: IworkEvent[] = [];
  const handle = handler({ ...CTX, onEvent: (e) => events.push(e) });
  for (const line of lines) handle(line);
  return events;
}

// ---- Claude stream-json 契约样本（claude CLI 2.1.x）----

const CLAUDE_LINES = [
  JSON.stringify({ type: 'system', subtype: 'init', session_id: 'x', model: 'claude-sonnet-4-6' }),
  JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: '先看一下文件结构。' },
        { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls -la' } },
      ],
    },
  }),
  JSON.stringify({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: false, content: 'total 8' }] },
  }),
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    total_cost_usd: 0.0123,
    usage: { input_tokens: 100, output_tokens: 50 },
    result: '完成',
  }),
  '不是 JSON 的脏行应被忽略',
];

test('claude 适配器：文本/工具调用/工具结果/用量', () => {
  const events = collect(createClaudeLineHandler, CLAUDE_LINES);
  const types = events.map((e) => e.type);
  // 首个事件是 session.meta（捕获 CLI 原生 session_id，供下轮 --resume 续接）
  assert.deepEqual(types, ['session.meta', 'message.delta', 'tool.call', 'tool.result', 'usage']);

  const meta = events[0];
  assert.ok(meta?.type === 'session.meta' && meta.cliSessionId === 'x');

  const delta = events[1];
  assert.ok(delta?.type === 'message.delta' && delta.text === '先看一下文件结构。');

  const call = events[2];
  assert.ok(call?.type === 'tool.call' && call.tool === 'Bash' && call.detail.includes('ls -la'));

  const result = events[3];
  assert.ok(result?.type === 'tool.result' && result.tool === 'Bash' && result.ok === true);

  const usage = events[4];
  assert.ok(usage?.type === 'usage' && usage.inputTokens === 100 && usage.outputTokens === 50);
  assert.ok(usage?.type === 'usage' && usage.costUsd === 0.0123 && usage.model === 'test-model');
});

test('claude 适配器：失败的工具结果 ok=false', () => {
  const events = collect(createClaudeLineHandler, [
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu_2', name: 'Edit', input: {} }] },
    }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu_2', is_error: true }] },
    }),
  ]);
  const result = events[1];
  assert.ok(result?.type === 'tool.result' && result.tool === 'Edit' && result.ok === false);
});

// ---- Codex exec --json 契约样本（codex-cli 0.13x）----

const CODEX_LINES = [
  JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
  JSON.stringify({ type: 'turn.started' }),
  JSON.stringify({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'cat package.json' } }),
  JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'cat package.json', exit_code: 0 } }),
  JSON.stringify({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '这是一个 npm 项目。' } }),
  JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 200, cached_input_tokens: 10, output_tokens: 80 } }),
];

test('codex 适配器：命令执行/消息/用量', () => {
  const events = collect(createCodexLineHandler, CODEX_LINES);
  const types = events.map((e) => e.type);
  // 首个事件是 session.meta（捕获 codex thread_id，供下轮 exec resume 续接）
  assert.deepEqual(types, ['session.meta', 'tool.call', 'tool.result', 'message.delta', 'usage']);

  const meta = events[0];
  assert.ok(meta?.type === 'session.meta' && meta.cliSessionId === 't1');

  const call = events[1];
  assert.ok(call?.type === 'tool.call' && call.tool === 'shell' && call.detail === 'cat package.json');

  const result = events[2];
  assert.ok(result?.type === 'tool.result' && result.ok === true);

  const delta = events[3];
  assert.ok(delta?.type === 'message.delta' && delta.text === '这是一个 npm 项目。');

  const usage = events[4];
  assert.ok(usage?.type === 'usage' && usage.inputTokens === 200 && usage.outputTokens === 80 && usage.costUsd === null);
});

test('codex 适配器：错误事件转为消息，非零退出码 ok=false', () => {
  const events = collect(createCodexLineHandler, [
    JSON.stringify({ type: 'item.completed', item: { id: 'i3', type: 'command_execution', command: 'false', exit_code: 1 } }),
    JSON.stringify({ type: 'error', message: '配额不足' }),
  ]);
  const result = events[0];
  assert.ok(result?.type === 'tool.result' && result.ok === false);
  const delta = events[1];
  assert.ok(delta?.type === 'message.delta' && delta.text.includes('配额不足'));
});

test('认证错误识别：命中登录过期/未认证', () => {
  for (const s of [
    'Invalid API key · Please run /login',
    'OAuth token has expired',
    'Not authenticated. Please run `claude login`',
    'Not logged in. Run `codex login` to authenticate',
    'Error: 401 Unauthorized',
    'authentication failed',
    'session expired',
    '登录已过期，请重新登录',
  ]) {
    assert.ok(looksLikeAuthError(s), `应判为认证错误: ${s}`);
  }
});

test('认证错误识别：普通错误不误报', () => {
  for (const s of [
    'SyntaxError: Unexpected token',
    'ENOENT: no such file or directory',
    'codex 退出码 1: command failed',
    'TypeError: cannot read property of undefined',
    '',
  ]) {
    assert.ok(!looksLikeAuthError(s), `不应判为认证错误: ${s}`);
  }
});

test('认证失败正文识别:只认明确的去登录指令,不误伤正常内容', () => {
  // 命中:CLI 的去登录指令
  assert.ok(looksLikeAuthFailureMessage('Not logged in · Please run /login'));
  assert.ok(looksLikeAuthFailureMessage('Not logged in. Run `codex login` to authenticate'));
  assert.ok(looksLikeAuthFailureMessage('Invalid API key · Please run /login'));
  // 不误伤:正常讨论登录功能/未登录逻辑的回复
  assert.ok(!looksLikeAuthFailureMessage('这是一段正常的中文回复，介绍登录页面的设计'));
  assert.ok(!looksLikeAuthFailureMessage('如果用户未登录就跳转到登录页'));
  assert.ok(!looksLikeAuthFailureMessage('if the user is not logged in, redirect to /login'));
});
