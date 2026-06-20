import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractTasksJson, extractVerdictJson } from '../src/brain.ts';

test('解析裸 JSON', () => {
  const tasks = extractTasksJson('{"tasks":[{"title":"做 A","description":"细节","assignee":"阿珂"}]}');
  assert.equal(tasks.length, 1);
  // 未提供 deps 时归一化为空数组
  assert.deepEqual(tasks[0], { title: '做 A', description: '细节', assignee: '阿珂', deps: [] });
});

test('解析 deps：保留正整数序号，过滤非法值', () => {
  const tasks = extractTasksJson(
    '{"tasks":[{"title":"A"},{"title":"B","deps":[1]},{"title":"C","deps":[1,2,0,-3,"x",2.5]}]}',
  );
  assert.deepEqual(tasks.map((t) => t.deps), [[], [1], [1, 2]]);
});

test('解析 ```json 围栏内的 JSON', () => {
  const text = '好的，计划如下：\n```json\n{"tasks":[{"title":"做 B","assignee":"小斧"}]}\n```\n以上。';
  const tasks = extractTasksJson(text);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]?.title, '做 B');
  assert.equal(tasks[0]?.description, '');
});

test('JSON 前后有杂文字也能提取', () => {
  const text = '思考过程……{"tasks":[{"title":"做 C","description":"x","assignee":""}]} 完毕';
  assert.equal(extractTasksJson(text).length, 1);
});

test('非法输入返回空数组', () => {
  assert.deepEqual(extractTasksJson('完全不是 JSON'), []);
  assert.deepEqual(extractTasksJson('{"tasks":"不是数组"}'), []);
  assert.deepEqual(extractTasksJson('{"tasks":[{"description":"没标题"}]}'), []);
});

test('验收结论：approve / reject 解析', () => {
  assert.deepEqual(extractVerdictJson('{"verdict":"approve","feedback":"做得不错"}'), {
    verdict: 'approve',
    feedback: '做得不错',
  });
  assert.deepEqual(extractVerdictJson('```json\n{"verdict":"reject","feedback":"缺测试"}\n```'), {
    verdict: 'reject',
    feedback: '缺测试',
  });
});

test('验收结论：非法 verdict 返回 null', () => {
  assert.equal(extractVerdictJson('{"verdict":"maybe"}'), null);
  assert.equal(extractVerdictJson('不是 JSON'), null);
  assert.deepEqual(extractVerdictJson('{"verdict":"approve"}'), { verdict: 'approve', feedback: '' });
});
