import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Agent, Session } from '@iwork/shared';
import { openDb, nowIso } from '../src/db.ts';
import { EventBus } from '../src/bus.ts';
import { createAgent } from '../src/store/agents.ts';
import { createTask, getTask } from '../src/store/tasks.ts';
import { dispatchTaskById } from '../src/dispatch.ts';
import type { Runner } from '../src/runner.ts';

function tempDb(): DatabaseSync {
  return openDb(mkdtempSync(path.join(tmpdir(), 'iwork-dispatch-')));
}

// 捕获 startRun 入参的桩 Runner：不真正拉起 CLI，只记录传入的 prompt
function stubRunner(onStart: (prompt: string) => void): Runner {
  return {
    startRun: (agent: Agent, prompt: string, mode: string, taskId: string): Session => {
      onStart(prompt);
      return {
        id: 'stub-session',
        agentId: agent.id,
        mode: mode as Session['mode'],
        prompt,
        status: 'running',
        taskId,
        workdir: '',
        startedAt: nowIso(),
        endedAt: null,
        internal: false,
      };
    },
  } as unknown as Runner;
}

// 给某任务造一段“已完成会话 + 流式产出”，供 taskResultText 读取
function recordOutput(db: DatabaseSync, bus: EventBus, taskId: string, agentId: string, sessionId: string, text: string): void {
  db.prepare(
    `INSERT INTO sessions (id, agent_id, mode, prompt, status, task_id, workdir, started_at, ended_at, internal)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(sessionId, agentId, 'work', 'p', 'done', taskId, '', nowIso(), nowIso(), 0);
  bus.publish({ type: 'message.delta', sessionId, agentId, text, at: nowIso() });
}

test('dispatch：前置任务产出注入下游 prompt，并把任务转为进行中', () => {
  const db = tempDb();
  const bus = new EventBus(db);
  const alice = createAgent(db, { name: '小A', backend: 'claude' });
  const bob = createAgent(db, { name: '小B', backend: 'claude' });

  const dep = createTask(db, { title: '调研方案', status: 'done', assigneeId: alice.id });
  recordOutput(db, bus, dep.id, alice.id, 'sess-dep', '结论：采用方案X，关键参数 42。');
  const down = createTask(db, { title: '实现功能', assigneeId: bob.id, deps: [dep.id] });

  let prompt = '';
  const res = dispatchTaskById(db, bus, stubRunner((p) => { prompt = p; }), down.id);

  assert.equal(res.code, 201);
  assert.match(prompt, /前置任务「调研方案」的产出/);
  assert.match(prompt, /方案X，关键参数 42/);
  assert.match(prompt, /实现功能/);
  assert.equal(getTask(db, down.id)?.status, 'in_progress');
});

test('dispatch：无依赖时不注入前置产出块', () => {
  const db = tempDb();
  const bus = new EventBus(db);
  const solo = createAgent(db, { name: '独行', backend: 'claude' });
  const task = createTask(db, { title: '独立任务', assigneeId: solo.id });

  let prompt = '';
  dispatchTaskById(db, bus, stubRunner((p) => { prompt = p; }), task.id);
  assert.doesNotMatch(prompt, /前置任务/);
});

test('dispatch：超长前置产出被截断为节选', () => {
  const db = tempDb();
  const bus = new EventBus(db);
  const a = createAgent(db, { name: '甲', backend: 'claude' });
  const b = createAgent(db, { name: '乙', backend: 'claude' });

  const dep = createTask(db, { title: '长报告', status: 'done', assigneeId: a.id });
  const long = 'x'.repeat(5000) + 'TAIL_MARKER';
  recordOutput(db, bus, dep.id, a.id, 'sess-long', long);
  const down = createTask(db, { title: '消费报告', assigneeId: b.id, deps: [dep.id] });

  let prompt = '';
  dispatchTaskById(db, bus, stubRunner((p) => { prompt = p; }), down.id);
  assert.match(prompt, /…\(节选\)/);
  assert.match(prompt, /TAIL_MARKER/); // 保留尾部（最新内容）
  assert.ok(!prompt.includes('x'.repeat(3000)), '超长正文不应整段塞入');
});

test('dispatch：未指派或不存在的任务返回业务错误码', () => {
  const db = tempDb();
  const bus = new EventBus(db);
  const noAssignee = createTask(db, { title: '没人领' });

  assert.equal(dispatchTaskById(db, bus, stubRunner(() => {}), noAssignee.id).code, 400);
  assert.equal(dispatchTaskById(db, bus, stubRunner(() => {}), 'missing-id').code, 404);
});

test('dispatch：成员正忙时拒绝派发(409)', () => {
  const db = tempDb();
  const bus = new EventBus(db);
  const busy = createAgent(db, { name: '忙人', backend: 'claude' });
  db.prepare('UPDATE agents SET status = ? WHERE id = ?').run('working', busy.id);
  const task = createTask(db, { title: '插队任务', assigneeId: busy.id });

  assert.equal(dispatchTaskById(db, bus, stubRunner(() => {}), task.id).code, 409);
});
