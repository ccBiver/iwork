import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentMode, PlanProposal, PricingTable, SkillDetail } from '@iwork/shared';
import { clarifyPlan, dispatchDependents, dispatchResolved, generateSkill, generateSkillDetail, planGoal, proposePlan, proposeProvision, reviewTask, translateMarketDescriptions, translateMarketDetail, type MarketDetailI18n } from './brain.ts';
import { nowIso } from './db.ts';
import { encodeProjectDir, scanExternalSessions } from './external.ts';
import { getQuotas } from './quota.ts';
import { detectClis } from './env.ts';
import type { EventBus } from './bus.ts';
import { captureDiff } from './git.ts';
import type { Runner } from './runner.ts';
import type { PermissionBroker } from './permission.ts';
import { LoginManager, checkLoggedIn, type Backend } from './login.ts';
import { PERMISSION_LEVELS, type PermissionLevel } from './adapters/types.ts';
import { spawn } from 'node:child_process';
import {
  avatarPromptList,
  ensureAgentDir,
  AVATAR_STATES,
  generateAvatarStates,
  listAvatarStates,
  MAX_AVATAR_FRAMES,
  readAvatarFile,
  saveAvatarFrames,
  saveSourcePhoto,
  type AvatarState,
} from './avatars.ts';
import { createAgent, deleteAgent, getAgent, listAgents, removeSkillFromAllAgents, updateAgent, type AgentInput } from './store/agents.ts';
import { getTeamInfos, setTeamDescription, setTeamLead } from './store/teams.ts';
import { createPlan, deletePlan, listPlans, updatePlan } from './store/plans.ts';
import { clearImageGen, getBrainAgentId, getBudget, getImageGen, getPricing, isValidPricing, setBudget, setImageGen, setPricing } from './store/settings.ts';
import { getSession, latestSessionForTask, listSessions, sessionEvents } from './store/sessions.ts';
import { deleteSkill, getSkill, listSkills, saveSkill } from './store/skills.ts';
import { createTask, deleteTask, isTaskStatus, listTasks, updateTask, type TaskInput } from './store/tasks.ts';
import { todayCost, usageDaily, usageSummary } from './store/usage.ts';

const MODES: AgentMode[] = ['chat', 'work', 'code'];

export function createApp(db: DatabaseSync, bus: EventBus, runner: Runner, skillsDir: string, avatarsDir: string, broker?: PermissionBroker): Hono {
  const app = new Hono();
  app.use('/api/*', cors());

  app.get('/api/health', (c) => c.json({ ok: true, name: 'iwork-core' }));

  // 权限桥调用:claude 要用 ask 名单里的工具时,转到这里长轮询,等前端用户决议
  app.post('/api/permission/request', async (c) => {
    if (!broker) return c.json({ behavior: 'allow' });
    const body = (await c.req.json()) as { sessionId?: string; tool?: string; input?: unknown };
    if (!body.sessionId || !body.tool) return c.json({ behavior: 'deny', message: '请求参数不完整' });
    const decision = await broker.request(body.sessionId, body.tool, body.input);
    return c.json(decision);
  });

  // 前端用户点"允许/始终允许/拒绝"
  app.post('/api/permission/respond', async (c) => {
    if (!broker) return c.json({ ok: false }, 400);
    const body = (await c.req.json()) as { id?: string; behavior?: 'allow' | 'deny'; scope?: 'once' | 'always' };
    if (!body.id || (body.behavior !== 'allow' && body.behavior !== 'deny')) return c.json({ ok: false }, 400);
    const ok = broker.respond(body.id, body.behavior, body.scope === 'always' ? 'always' : 'once');
    return c.json({ ok });
  });

  // ---- 浏览器登录编排 ----
  const loginMgr = new LoginManager();
  const isBackend = (v: unknown): v is Backend => v === 'claude' || v === 'codex';

  // 起一次登录:拉起 CLI 登录命令,返回授权 URL(前端开浏览器)
  app.post('/api/auth/login/start', async (c) => {
    const body = (await c.req.json()) as { backend?: string };
    if (!isBackend(body.backend)) return c.json({ error: 'backend 非法' }, 400);
    try {
      return c.json(await loginMgr.start(body.backend));
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '登录启动失败' }, 500);
    }
  });

  // claude:把回调页给的授权码写回登录进程
  app.post('/api/auth/login/code', async (c) => {
    const body = (await c.req.json()) as { loginId?: string; code?: string };
    if (!body.loginId || !body.code) return c.json({ ok: false }, 400);
    return c.json({ ok: loginMgr.submitCode(body.loginId, body.code) });
  });

  // 轮询登录进度
  app.get('/api/auth/login/state', (c) => {
    const id = c.req.query('loginId') ?? '';
    const s = loginMgr.state(id);
    return s ? c.json(s) : c.json({ error: '登录会话不存在' }, 404);
  });

  app.post('/api/auth/login/cancel', async (c) => {
    const body = (await c.req.json()) as { loginId?: string };
    if (body.loginId) loginMgr.cancel(body.loginId);
    return c.json({ ok: true });
  });

  // 只读:各后端当前是否已登录(主动探测 + 登录后清提示)
  app.get('/api/auth/status', async (c) => {
    const [claude, codex] = await Promise.all([checkLoggedIn('claude'), checkLoggedIn('codex')]);
    return c.json({ claude, codex });
  });

  app.get('/api/agents', (c) => {
    // 标注系统角色（秘书）：界面据此展示角色括号并隐藏删除入口
    const brainId = getBrainAgentId(db);
    return c.json(listAgents(db).map((a) => (a.id === brainId ? { ...a, role: 'brain' as const } : a)));
  });

  const notifyAgentsChanged = () => bus.publish({ type: 'agents.changed', at: nowIso() });

  app.post('/api/agents', async (c) => {
    const body = (await c.req.json()) as Partial<AgentInput>;
    if (!body.name || typeof body.name !== 'string') return c.json({ error: 'name 必填' }, 400);
    if (body.backend !== 'claude' && body.backend !== 'codex') return c.json({ error: 'backend 必须是 claude 或 codex' }, 400);
    if (body.teams?.includes('系统')) return c.json({ error: '「系统」是秘书专属团队' }, 400);
    const agent = createAgent(db, body as AgentInput);
    notifyAgentsChanged();
    return c.json(agent, 201);
  });

  app.patch('/api/agents/:id', async (c) => {
    const patch = (await c.req.json()) as Partial<AgentInput>;
    if (patch.backend && patch.backend !== 'claude' && patch.backend !== 'codex') {
      return c.json({ error: 'backend 必须是 claude 或 codex' }, 400);
    }
    // 秘书固定属于「系统」团队；普通 agent 不允许迁入
    if (c.req.param('id') === getBrainAgentId(db)) delete patch.teams;
    else if (patch.teams?.includes('系统')) return c.json({ error: '「系统」是秘书专属团队' }, 400);
    const agent = updateAgent(db, c.req.param('id'), patch);
    if (agent) notifyAgentsChanged();
    return agent ? c.json(agent) : c.json({ error: 'agent 不存在' }, 404);
  });

  app.delete('/api/agents/:id', (c) => {
    if (c.req.param('id') === getBrainAgentId(db)) return c.json({ error: '系统角色（秘书）不可删除' }, 400);
    const ok = deleteAgent(db, c.req.param('id'));
    if (ok) notifyAgentsChanged();
    return ok ? c.json({ ok: true }) : c.json({ error: 'agent 不存在' }, 404);
  });

  app.post('/api/agents/:id/run', async (c) => {
    const agent = getAgent(db, c.req.param('id'));
    if (!agent) return c.json({ error: 'agent 不存在' }, 404);
    const body = (await c.req.json()) as { prompt?: string; mode?: AgentMode; taskId?: string; workdir?: string; permission?: PermissionLevel; resumeId?: string; attachments?: string[] };
    if (!body.prompt || typeof body.prompt !== 'string') return c.json({ error: 'prompt 必填' }, 400);
    const mode = body.mode && MODES.includes(body.mode) ? body.mode : 'chat';
    const permission = body.permission && PERMISSION_LEVELS.includes(body.permission) ? body.permission : undefined;
    // 附件文件所在目录去重后授予 CLI 访问权(claude --add-dir),否则工作区外的附件读不到
    const extraDirs = Array.isArray(body.attachments)
      ? [...new Set(body.attachments.filter((p): p is string => typeof p === 'string' && p.length > 0).map((p) => path.dirname(p)))]
      : undefined;
    try {
      return c.json(runner.startRun(agent, body.prompt, mode, body.taskId ?? null, body.workdir ?? null, permission, false, body.resumeId, extraDirs), 201);
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '启动失败' }, 429);
    }
  });

  app.post('/api/sessions/:id/cancel', (c) =>
    runner.cancel(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: '会话不存在或已结束' }, 404),
  );

  app.get('/api/sessions', (c) => c.json(listSessions(db)));

  app.get('/api/sessions/:id/events', (c) => {
    const session = getSession(db, c.req.param('id'));
    if (!session) return c.json({ error: '会话不存在' }, 404);
    return c.json({ session, events: sessionEvents(db, session.id) });
  });

  app.get('/api/sessions/:id/diff', (c) => {
    const session = getSession(db, c.req.param('id'));
    if (!session) return c.json({ error: '会话不存在' }, 404);
    return c.json(captureDiff(session.workdir));
  });

  app.get('/api/pricing', (c) => c.json(getPricing(db)));

  app.put('/api/pricing', async (c) => {
    const body = (await c.req.json()) as unknown;
    if (!isValidPricing(body)) return c.json({ error: '价格表格式不合法' }, 400);
    setPricing(db, body);
    return c.json(body);
  });

  // 计划项：随手记下想做的事，开始时选 code/work 生成任务
  app.get('/api/plans', (c) => c.json(listPlans(db)));
  app.post('/api/plans', async (c) => {
    const body = (await c.req.json()) as { text?: string };
    if (!body.text || typeof body.text !== 'string' || !body.text.trim()) return c.json({ error: 'text 必填' }, 400);
    return c.json(createPlan(db, body.text.trim()), 201);
  });
  app.patch('/api/plans/:id', async (c) => {
    const body = (await c.req.json()) as { text?: string; status?: 'draft' | 'refined'; proposal?: PlanProposal | null };
    const updated = updatePlan(db, c.req.param('id'), body);
    return updated ? c.json(updated) : c.json({ error: '计划不存在' }, 404);
  });
  app.delete('/api/plans/:id', (c) =>
    deletePlan(db, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: '计划不存在' }, 404),
  );
  // 完善方案：秘书列澄清问题
  app.post('/api/plans/clarify', async (c) => {
    const body = (await c.req.json()) as { goal?: string; feedback?: string; qa?: Array<{ q: string; a: string }> };
    if (!body.goal || !body.goal.trim()) return c.json({ error: 'goal 必填' }, 400);
    try {
      return c.json({ questions: await clarifyPlan(db, bus, runner, body.goal.trim(), { feedback: body.feedback, qa: body.qa }) });
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '秘书澄清失败' }, 500);
    }
  });
  // 完善方案：秘书综合成确定方案（含缺口）；可带上一版方案+反馈做修订
  app.post('/api/plans/proposal', async (c) => {
    const body = (await c.req.json()) as { goal?: string; qa?: Array<{ q: string; a: string }>; prior?: PlanProposal; feedback?: string };
    if (!body.goal || !body.goal.trim()) return c.json({ error: 'goal 必填' }, 400);
    try {
      const skillNames = listSkills(skillsDir).map((s) => s.name);
      return c.json(await proposePlan(db, bus, runner, body.goal.trim(), body.qa ?? [], skillNames, { prior: body.prior, feedback: body.feedback }));
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '秘书出方案失败' }, 500);
    }
  });
  // 一键补齐：秘书给缺口拟新组 + 角色人设（前端确认后用现有接口建组建角色/技能）
  app.post('/api/plans/provision', async (c) => {
    const body = (await c.req.json()) as { goal?: string; gaps?: { roles?: string[]; skills?: string[] } };
    if (!body.goal || !body.goal.trim()) return c.json({ error: 'goal 必填' }, 400);
    try {
      const gaps = { roles: body.gaps?.roles ?? [], skills: body.gaps?.skills ?? [] };
      return c.json(await proposeProvision(db, bus, runner, body.goal.trim(), gaps));
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '秘书补齐失败' }, 500);
    }
  });

  // 团队列表（由 agents.teams 派生）+ 元数据（职责描述、组长）；职责会进入秘书拆解/指派的路由依据
  app.get('/api/teams', (c) => {
    const infos = getTeamInfos(db);
    const names = new Set<string>();
    for (const agent of listAgents(db)) {
      if (agent.teams.length === 0) names.add('未分组');
      for (const t of agent.teams) names.add(t);
    }
    return c.json(
      [...names].map((name) => ({
        name,
        description: infos.get(name)?.description ?? '',
        leadId: infos.get(name)?.leadId ?? null,
      })),
    );
  });

  app.put('/api/teams/:name', async (c) => {
    const body = (await c.req.json()) as { description?: string; leadId?: string | null };
    const name = c.req.param('name');
    if (body.description === undefined && body.leadId === undefined) {
      return c.json({ error: 'description 或 leadId 至少传一个' }, 400);
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') return c.json({ error: 'description 必须是字符串' }, 400);
      setTeamDescription(db, name, body.description.trim());
    }
    if (body.leadId !== undefined) {
      // 组长必须是该团队成员
      if (body.leadId !== null) {
        const lead = getAgent(db, body.leadId);
        if (!lead || !lead.teams.includes(name)) return c.json({ error: '组长必须是该团队成员' }, 400);
      }
      setTeamLead(db, name, body.leadId);
    }
    const infos = getTeamInfos(db);
    bus.publish({ type: 'agents.changed', at: nowIso() });
    return c.json({ name, description: infos.get(name)?.description ?? '', leadId: infos.get(name)?.leadId ?? null });
  });

  app.get('/api/tasks', (c) => c.json(listTasks(db)));

  app.post('/api/tasks', async (c) => {
    const body = (await c.req.json()) as Partial<TaskInput>;
    if (!body.title || typeof body.title !== 'string') return c.json({ error: 'title 必填' }, 400);
    if (body.status && !isTaskStatus(body.status)) return c.json({ error: '非法 status' }, 400);
    return c.json(createTask(db, body as TaskInput), 201);
  });

  app.patch('/api/tasks/:id', async (c) => {
    const patch = (await c.req.json()) as Partial<TaskInput>;
    if (patch.status && !isTaskStatus(patch.status)) return c.json({ error: '非法 status' }, 400);
    const task = updateTask(db, c.req.param('id'), patch);
    if (!task) return c.json({ error: '任务不存在' }, 404);
    if (patch.status) {
      bus.publish({ type: 'task.updated', taskId: task.id, status: task.status, at: task.updatedAt });
      // 手动拖到「完成」同样触发下游依赖任务的自动派发（委托卡要先选人，异步进行不阻塞响应）
      if (task.status === 'done') void dispatchDependents(db, bus, runner, task.id).catch(() => undefined);
    }
    return c.json(task);
  });

  app.delete('/api/tasks/:id', (c) =>
    deleteTask(db, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: '任务不存在' }, 404),
  );

  app.post('/api/tasks/:id/dispatch', async (c) => {
    const result = await dispatchResolved(db, bus, runner, c.req.param('id'));
    if (result.error) return c.json({ error: result.error }, result.code as 400);
    return c.json(result.session, 201);
  });

  // 停止任务：取消正在运行的执行会话，并把任务退回待办（可重新派发）
  app.post('/api/tasks/:id/cancel', (c) => {
    const id = c.req.param('id');
    const session = latestSessionForTask(db, id);
    if (session && session.status === 'running') runner.cancel(session.id);
    const updated = updateTask(db, id, { status: 'todo' });
    if (!updated) return c.json({ error: '任务不存在' }, 404);
    bus.publish({ type: 'task.updated', taskId: updated.id, status: updated.status, at: updated.updatedAt });
    return c.json(updated);
  });

  app.post('/api/tasks/:id/review', async (c) => {
    try {
      return c.json(await reviewTask(db, bus, runner, c.req.param('id')), 201);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '验收失败';
      return c.json({ error: message }, message === '任务不存在' ? 404 : 500);
    }
  });

  app.post('/api/brain/plan', async (c) => {
    const body = (await c.req.json()) as { goal?: string; autoDispatch?: boolean; workdir?: string };
    if (!body.goal || typeof body.goal !== 'string' || !body.goal.trim()) return c.json({ error: 'goal 必填' }, 400);
    try {
      const result = await planGoal(db, bus, runner, body.goal.trim(), body.autoDispatch === true, body.workdir?.trim() || undefined);
      return c.json(result, 201);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '秘书规划失败';
      return c.json({ error: message }, 500);
    }
  });

  app.get('/api/skills', (c) => c.json(listSkills(skillsDir)));

  // 技能市场（skillstore.io）：列表/分类代理 + 从 GitHub 拉 SKILL.md 一键安装入库
  app.get('/api/market/categories', async (c) => {
    try {
      const res = await fetch('https://skillstore.io/api/categories');
      return c.json(await res.json());
    } catch {
      return c.json({ data: [] });
    }
  });
  app.get('/api/market/skills', async (c) => {
    const qs = new URL(c.req.url).searchParams.toString();
    try {
      const res = await fetch(`https://skillstore.io/api/skills${qs ? `?${qs}` : ''}`);
      return c.json(await res.json());
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '技能市场拉取失败' }, 502);
    }
  });
  app.post('/api/market/skills/install', async (c) => {
    const body = (await c.req.json()) as { name?: string; description?: string; descriptionZh?: string; slug?: string; category?: string; repo?: string; ref?: string };
    if (!body.name || !body.repo) return c.json({ error: 'name/repo 必填' }, 400);
    // repo 形如 https://github.com/<o>/<r>/tree/<ref>/<subpath?> → 拼出 SKILL.md 的 raw 地址
    const m = body.repo.match(/github\.com\/([^/]+)\/([^/]+)(?:\/tree\/([^/]+)\/?(.*))?/);
    if (!m) return c.json({ error: '无法解析 GitHub 仓库地址' }, 400);
    const [, owner, name, branchInRepo, sub = ''] = m;
    const branch = branchInRepo || body.ref || 'main';
    const path = `${sub ? `${sub.replace(/\/$/, '')}/` : ''}SKILL.md`;
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${name}/${branch}/${path}`;
    try {
      const res = await fetch(rawUrl);
      if (!res.ok) return c.json({ error: `拉取 SKILL.md 失败（${res.status}）` }, 502);
      const raw = await res.text();
      // 去掉源文件自带的 frontmatter，保留正文（saveSkill 会写自己的 frontmatter）
      const content = raw.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
      const saved = saveSkill(skillsDir, { name: body.name, description: body.description ?? '', descriptionZh: body.descriptionZh, slug: body.slug, category: body.category, content });
      return c.json(saved, 201);
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '安装失败' }, 502);
    }
  });
  app.get('/api/market/skills/:slug', async (c) => {
    const slug = c.req.param('slug');
    try {
      const res = await fetch(`https://skillstore.io/api/skills/${encodeURIComponent(slug)}`);
      if (!res.ok) return c.json({ error: `详情拉取失败（${res.status}）` }, 502);
      return c.json(await res.json());
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '详情拉取失败' }, 502);
    }
  });
  app.post('/api/market/translate', async (c) => {
    const body = (await c.req.json()) as { items?: { slug?: string; description?: string }[] };
    const items = (body.items ?? [])
      .filter((it): it is { slug: string; description: string } => !!it.slug && typeof it.description === 'string')
      .slice(0, 50);
    if (items.length === 0) return c.json({ translations: {} });
    try {
      const translations = await translateMarketDescriptions(db, bus, runner, items);
      return c.json({ translations });
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '翻译失败' }, 502);
    }
  });
  app.post('/api/market/translate-detail', async (c) => {
    const body = (await c.req.json()) as { slug?: string; fields?: MarketDetailI18n };
    if (!body.slug || !body.fields) return c.json({ error: 'slug/fields 必填' }, 400);
    try {
      const detail = await translateMarketDetail(db, bus, runner, body.slug, body.fields);
      return c.json({ detail });
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '翻译失败' }, 502);
    }
  });

  app.get('/api/skills/:name', (c) => {
    try {
      const skill = getSkill(skillsDir, c.req.param('name'));
      return skill ? c.json(skill) : c.json({ error: '技能不存在' }, 404);
    } catch {
      return c.json({ error: '技能名不合法' }, 400);
    }
  });

  // AI 生成技能草稿：秘书按需求执笔，返回给前端过目（不直接落库）
  app.post('/api/skills/generate', async (c) => {
    const body = (await c.req.json()) as { brief?: string };
    if (!body.brief || typeof body.brief !== 'string' || !body.brief.trim()) return c.json({ error: 'brief 必填' }, 400);
    try {
      return c.json(await generateSkill(db, bus, runner, body.brief.trim()), 201);
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '生成失败' }, 500);
    }
  });

  app.post('/api/skills/detail', async (c) => {
    const body = (await c.req.json()) as { name?: string; description?: string; content?: string };
    if (!body.name || !body.content) return c.json({ error: 'name/content 必填' }, 400);
    try {
      const result = await generateSkillDetail(db, bus, runner, { name: body.name, description: body.description, content: body.content });
      return c.json(result);
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '补全详情失败' }, 500);
    }
  });

  app.post('/api/skills', async (c) => {
    const body = (await c.req.json()) as { name?: string; description?: string; descriptionZh?: string; category?: string; content?: string; detail?: SkillDetail };
    if (!body.name || typeof body.name !== 'string') return c.json({ error: 'name 必填' }, 400);
    if (!body.content || typeof body.content !== 'string') return c.json({ error: 'content 必填' }, 400);
    try {
      return c.json(saveSkill(skillsDir, { name: body.name, description: body.description ?? '', descriptionZh: body.descriptionZh, category: body.category, content: body.content, detail: body.detail }), 201);
    } catch {
      return c.json({ error: '技能名不合法' }, 400);
    }
  });

  app.delete('/api/skills/:name', (c) => {
    try {
      const name = c.req.param('name');
      if (!deleteSkill(skillsDir, name)) return c.json({ error: '技能不存在' }, 404);
      // 级联：从所有绑定它的 agent 移除，并广播让各处刷新
      if (removeSkillFromAllAgents(db, name) > 0) notifyAgentsChanged();
      return c.json({ ok: true });
    } catch {
      return c.json({ error: '技能名不合法' }, 400);
    }
  });

  app.get('/api/events/recent', (c) => c.json(bus.recent(200)));

  app.get('/api/quota', async (c) => c.json(await getQuotas()));

  // 检测本机是否装了 claude / codex CLI(前端据此提示用户安装)
  app.get('/api/env/cli', (c) => c.json(detectClis()));

  app.get('/api/settings/budget', (c) => c.json({ dailyUsd: getBudget(db), todayUsd: todayCost(db) }));

  app.put('/api/settings/budget', async (c) => {
    const body = (await c.req.json()) as { dailyUsd?: number };
    if (typeof body.dailyUsd !== 'number' || body.dailyUsd < 0) return c.json({ error: 'dailyUsd 须为非负数字' }, 400);
    setBudget(db, body.dailyUsd);
    return c.json({ dailyUsd: body.dailyUsd, todayUsd: todayCost(db) });
  });

  app.get('/api/settings/imagegen', (c) => {
    const config = getImageGen(db);
    return c.json(
      config ? { provider: config.provider, hasKey: config.apiKey.length > 0, model: config.model ?? '' } : null,
    );
  });

  app.put('/api/settings/imagegen', async (c) => {
    const body = (await c.req.json()) as { provider?: string; apiKey?: string; model?: string };
    if (body.provider !== 'gemini' && body.provider !== 'openai') return c.json({ error: 'provider 必须是 gemini 或 openai' }, 400);
    if (!body.apiKey || typeof body.apiKey !== 'string') return c.json({ error: 'apiKey 必填' }, 400);
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    setImageGen(db, { provider: body.provider, apiKey: body.apiKey, model });
    return c.json({ provider: body.provider, hasKey: true, model });
  });

  app.delete('/api/settings/imagegen', (c) => {
    clearImageGen(db);
    return c.json({ ok: true });
  });

  app.get('/api/avatar-prompts', (c) => c.json(avatarPromptList()));

  // 附件图片预览：按本地路径回源（仅图片扩展名、≤10MB），供消息气泡展示
  app.get('/api/preview', (c) => {
    const filePath = c.req.query('path') ?? '';
    const ext = filePath.toLowerCase().match(/\.(png|jpe?g|webp|gif|bmp)$/)?.[1];
    if (!ext) return c.json({ error: '仅支持图片预览' }, 400);
    try {
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) return c.json({ error: '文件不可预览' }, 400);
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
      return c.newResponse(new Uint8Array(readFileSync(filePath)), 200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    } catch {
      return c.json({ error: '文件不存在' }, 404);
    }
  });

  // 任务附件：粘贴的图片/文件落盘到 data/uploads，返回本地路径供 agent 读取
  app.post('/api/uploads', async (c) => {
    const body = (await c.req.json()) as { name?: string; dataBase64?: string };
    if (!body.dataBase64 || typeof body.dataBase64 !== 'string') return c.json({ error: 'dataBase64 必填' }, 400);
    const safeName = (body.name || 'file').replace(/[/\\:*?"<>|]/g, '_').slice(-80);
    const uploadsDir = path.join(path.dirname(avatarsDir), 'uploads');
    mkdirSync(uploadsDir, { recursive: true });
    const filePath = path.join(uploadsDir, `${Date.now().toString(36)}-${safeName}`);
    const raw = body.dataBase64.replace(/^data:[^;]+;base64,/, '');
    writeFileSync(filePath, Buffer.from(raw, 'base64'));
    return c.json({ path: filePath }, 201);
  });

  app.post('/api/agents/:id/avatar/open-dir', (c) => {
    const agent = getAgent(db, c.req.param('id'));
    if (!agent) return c.json({ error: 'agent 不存在' }, 404);
    const dir = ensureAgentDir(avatarsDir, agent.id);
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    spawn(opener, [dir], { detached: true, stdio: 'ignore' }).unref();
    return c.json({ dir });
  });

  app.get('/api/agents/:id/avatar', (c) => c.json({ states: listAvatarStates(avatarsDir, c.req.param('id')) }));

  app.get('/api/agents/:id/avatar/:state', (c) => {
    const file = readAvatarFile(avatarsDir, c.req.param('id'), c.req.param('state'));
    if (!file) return c.json({ error: '形象不存在' }, 404);
    return c.newResponse(new Uint8Array(file.data), 200, { 'Content-Type': file.mime, 'Cache-Control': 'no-cache' });
  });

  app.post('/api/agents/:id/avatar', async (c) => {
    const agent = getAgent(db, c.req.param('id'));
    if (!agent) return c.json({ error: 'agent 不存在' }, 404);
    const body = (await c.req.json()) as { imageBase64?: string };
    if (!body.imageBase64 || typeof body.imageBase64 !== 'string') return c.json({ error: 'imageBase64 必填' }, 400);
    saveSourcePhoto(avatarsDir, agent.id, body.imageBase64);
    return c.json({ ok: true });
  });

  // 手动流程：把下载的成图（单帧或前端切好的多帧）按状态导入，服务端落成正确文件名
  app.post('/api/agents/:id/avatar/state/:state', async (c) => {
    const agent = getAgent(db, c.req.param('id'));
    if (!agent) return c.json({ error: 'agent 不存在' }, 404);
    const state = c.req.param('state');
    if (!(AVATAR_STATES as readonly string[]).includes(state)) return c.json({ error: '未知形象状态' }, 400);
    const body = (await c.req.json()) as { imageBase64?: string; frames?: string[] };
    const frames = body.frames ?? (body.imageBase64 ? [body.imageBase64] : []);
    if (frames.length === 0 || frames.some((f) => typeof f !== 'string' || f.length === 0)) {
      return c.json({ error: 'frames 或 imageBase64 必填' }, 400);
    }
    if (frames.length > MAX_AVATAR_FRAMES) return c.json({ error: `最多 ${MAX_AVATAR_FRAMES} 帧` }, 400);
    saveAvatarFrames(avatarsDir, agent.id, state as AvatarState, frames);
    // 通知所有窗口（桌宠/办公室/主窗）清旧缓存、重载该 agent 的形象帧
    bus.publish({ type: 'avatar.updated', agentId: agent.id, at: nowIso() });
    return c.json({ states: listAvatarStates(avatarsDir, agent.id) }, 201);
  });

  app.post('/api/agents/:id/avatar/generate', async (c) => {
    const agent = getAgent(db, c.req.param('id'));
    if (!agent) return c.json({ error: 'agent 不存在' }, 404);
    const config = getImageGen(db);
    if (!config) return c.json({ error: '请先在本页配置图像生成的 provider 和 API Key' }, 400);
    try {
      const result = await generateAvatarStates(avatarsDir, agent.id, config);
      if (result.generated.length > 0) bus.publish({ type: 'avatar.updated', agentId: agent.id, at: nowIso() });
      return c.json(result, result.generated.length > 0 ? 201 : 500);
    } catch (error: unknown) {
      return c.json({ error: error instanceof Error ? error.message : '生成失败' }, 500);
    }
  });

  app.get('/api/external/active', (c) => {
    // 只排除面板自己正在跑（或刚结束）的会话目录，避免把自家会话当访客
    const recentEnd = new Date(Date.now() - 5 * 60_000).toISOString();
    const rows = db
      .prepare("SELECT DISTINCT workdir FROM sessions WHERE status = 'running' OR ended_at > ?")
      .all(recentEnd) as Array<{ workdir: string }>;
    const excluded = new Set(
      rows.map((row) => {
        try {
          // macOS 的 /tmp 等是符号链接，Claude Code 记录的是真实路径
          return encodeProjectDir(realpathSync(row.workdir));
        } catch {
          return encodeProjectDir(row.workdir);
        }
      }),
    );
    return c.json(scanExternalSessions(path.join(os.homedir(), '.claude', 'projects'), excluded));
  });

  app.get('/api/usage/summary', (c) => c.json(usageSummary(db)));

  app.get('/api/usage/daily', (c) => c.json(usageDaily(db)));

  return app;
}
