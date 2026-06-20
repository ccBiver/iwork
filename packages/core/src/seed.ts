import type { DatabaseSync } from 'node:sqlite';
import { createAgent } from './store/agents.ts';
import { createTask } from './store/tasks.ts';
import { preferredBackend } from './env.ts';

export function seedIfEmpty(db: DatabaseSync): void {
  const agentCount = (db.prepare('SELECT COUNT(*) AS n FROM agents').get() as { n: number }).n;
  if (agentCount === 0) {
    // 初始成员按本机环境统一后端:有 claude→claude;只有 codex→codex
    const backend = preferredBackend();
    const model = backend === 'claude' ? 'sonnet' : '';
    createAgent(db, {
      name: '阿珂',
      emoji: '🦊',
      backend,
      model,
      teams: ['核心组'],
      skills: [],
      systemPrompt: '你是阿珂，iwork 团队的前端工程师，回答简洁，中文交流。',
    });
    createAgent(db, {
      name: '小斧',
      emoji: '🪓',
      backend,
      model,
      teams: ['核心组'],
      skills: [],
      systemPrompt: '',
    });
  }

  const taskCount = (db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n;
  if (taskCount === 0) {
    createTask(db, { title: '项目骨架搭建', description: 'monorepo + daemon + 面板', status: 'done' });
    createTask(db, { title: '看板拖拽联调', description: '拖动卡片更新状态并广播事件', status: 'in_progress' });
    createTask(db, { title: '适配器契约测试', description: '固化 claude/codex 输出样本', status: 'todo' });
    createTask(db, { title: '移植 pixel-agents 渲染层', description: 'Canvas 办公室视图订阅 /ws', status: 'backlog' });
  }
}
