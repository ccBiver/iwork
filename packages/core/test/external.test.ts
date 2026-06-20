import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeProjectDir, parseTailForTool } from '../src/external.ts';

test('项目路径编码与 Claude Code 目录名一致', () => {
  assert.equal(encodeProjectDir('/Users/user/iwork'), '-Users-user-iwork');
  assert.equal(encodeProjectDir('/tmp/iwork-diff.demo'), '-tmp-iwork-diff-demo');
});

test('从 JSONL 尾部解析最近的工具名', () => {
  const tail = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '看下文件' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: 't1' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id: 't2' }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2' }] } }),
  ].join('\n');
  assert.equal(parseTailForTool(tail), 'Bash');
});

test('尾部无工具调用或为脏数据时返回空串', () => {
  assert.equal(parseTailForTool('{"type":"summary"}\n半截 JSON 行'), '');
  assert.equal(parseTailForTool(''), '');
});
