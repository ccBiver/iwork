import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Agent, PlanProposal, PlanProvision, SkillDetail, TaskCard, TeamInfo } from '@iwork/shared';
import type { EventBus } from './bus.ts';
import { depsSatisfied, dispatchTaskById, type DispatchResult } from './dispatch.ts';
import { captureDiff } from './git.ts';
import type { Runner } from './runner.ts';
import { createAgent, getAgent, listAgents } from './store/agents.ts';
import { getBrainAgentId, setBrainAgentId } from './store/settings.ts';
import { getCachedDescriptions, saveDescription, getCachedDetail, saveDetail } from './store/marketI18n.ts';
import { preferredBackend } from './env.ts';
import { getTeamInfos } from './store/teams.ts';
import { latestSessionForTask, sessionEvents } from './store/sessions.ts';
import { createTask, getTask, listTasks, updateTask } from './store/tasks.ts';

const BRAIN_NAME = '秘书';
const PLAN_TIMEOUT_MS = 180_000;

export interface BrainTaskDraft {
  title: string;
  description: string;
  assignee: string;
  // 依赖的任务序号（1 开始，只能引用排在前面的任务）
  deps: number[];
}

export interface PlanResult {
  sessionId: string;
  tasks: TaskCard[];
  dispatched: number;
  goalId: string;
}

export function getOrCreateBrainAgent(db: DatabaseSync): Agent {
  // 按 settings 里记录的 id 定位（改名不受影响）
  const storedId = getBrainAgentId(db);
  if (storedId) {
    const byId = getAgent(db, storedId);
    if (byId) return byId;
  }
  // 老数据迁移：优先认领最早的「系统」团队成员（原始秘书），其次按默认名
  const agents = listAgents(db);
  const legacy = agents.find((a) => a.teams.includes('系统')) ?? agents.find((a) => a.name === BRAIN_NAME);
  if (legacy) {
    setBrainAgentId(db, legacy.id);
    return legacy;
  }
  // 按环境选后端:只有 codex 的用户,秘书也用 codex(否则编排功能整个用不了)
  const backend = preferredBackend();
  const created = createAgent(db, {
    name: BRAIN_NAME,
    emoji: '🧠',
    backend,
    model: backend === 'claude' ? 'sonnet' : '',
    teams: ['系统'],
    skills: [],
    systemPrompt: '你是 iwork 的编排秘书，负责把目标拆解成任务并分派给最合适的成员。输出严格遵循要求的 JSON 格式。',
  });
  setBrainAgentId(db, created.id);
  return created;
}

const AGENT_STATUS_LABELS: Record<string, string> = {
  idle: '空闲',
  thinking: '思考中',
  working: '工作中',
  waiting: '等待输入',
  error: '异常',
};

function statusLabel(status: string): string {
  return AGENT_STATUS_LABELS[status] ?? status;
}

// 团队成员：teams 包含该团队的人；没有任何团队的人归「未分组」
function teamMembers(agents: Agent[], team: string): Agent[] {
  return agents.filter((a) => (a.teams.length === 0 ? team === '未分组' : a.teams.includes(team)));
}

// 团队组长：取团队元数据里的 leadId，且必须仍是该团队成员
function teamLead(members: Agent[], info: TeamInfo | undefined): Agent | undefined {
  return info?.leadId ? members.find((m) => m.id === info.leadId) : undefined;
}

// 按团队分组展示名单：标注组长、团队职责与成员当前负载；设有组长的团队可整体作为 assignee
function rosterByTeam(agents: Agent[], teamInfos: Map<string, TeamInfo>): string {
  const names = new Set<string>();
  for (const agent of agents) {
    if (agent.teams.length === 0) names.add('未分组');
    for (const t of agent.teams) names.add(t);
  }
  const blocks = [...names].map((team) => {
    const members = teamMembers(agents, team);
    const lead = teamLead(members, teamInfos.get(team));
    const desc = teamInfos.get(team)?.description.trim();
    const lines = members
      .map(
        (m) =>
          `  - ${m.name}${m.id === lead?.id ? '（组长）' : ''}（${m.title ? `职务：${m.title}；` : ''}状态：${statusLabel(m.status)}；后端：${m.backend}；技能：${m.skills.join('、') || '无'}；人设：${m.systemPrompt || '无'}）`,
      )
      .join('\n');
    const headParts = [
      `【${team}】`,
      desc ? `职责：${desc}` : '',
      lead ? `（设有组长，可把任务直接派给团队"${team}"）` : '',
    ];
    return `${headParts.filter(Boolean).join(' ')}\n${lines}`;
  });
  const hasMultiTeam = agents.some((a) => a.teams.length > 1);
  if (hasMultiTeam) blocks.push('（同名成员即同一人，可能同时属于多个团队；一个人同一时间只能执行一个任务）');
  return blocks.join('\n');
}

export function buildPlanPrompt(goal: string, agents: Agent[], workdir?: string, teamInfos: Map<string, TeamInfo> = new Map()): string {
  const roster = rosterByTeam(agents, teamInfos);
  return [
    `目标：${goal}`,
    ...(workdir ? ['', `项目/工作目录：${workdir}（所有任务都将在此目录下执行，拆解时可据此设计任务）`] : []),
    '',
    '可用的 agent 名单（按团队分组）：',
    roster || '- （暂无可用 agent）',
    '',
    '把目标拆解为 2 到 6 个可独立执行的任务，按依赖顺序排列。',
    '为每个任务选择 assignee，按团队优先的顺序决定：',
    '1. 先判断任务属于哪个团队（参考团队职责）；',
    '2. 该团队设有组长 → assignee 直接写团队名，由组长再分配组内成员执行；',
    '3. 该团队没有组长 → assignee 写组内最合适成员的名字。',
    '用 deps 标注任务间的依赖：值是所依赖任务的序号数组（序号从 1 开始，只能引用排在它前面的任务），没有依赖就用 []。',
    '有依赖的任务会等前置任务验收通过后才开始执行，所以请如实标注（比如前端页面依赖后端接口、测试依赖被测代码）。',
    '只输出 JSON，不要任何其他文字，格式：',
    '{"tasks":[{"title":"...","description":"...","assignee":"...","deps":[1]}]}',
  ].join('\n');
}

// 组长分配：把团队路由的任务交给组长选人（含组长自己）
async function leadAssign(
  bus: EventBus,
  runner: Runner,
  team: string,
  lead: Agent,
  members: Agent[],
  title: string,
  description: string,
): Promise<Agent | null> {
  const roster = members
    .map(
      (m) =>
        `- ${m.name}${m.id === lead.id ? '（你自己）' : ''}（${m.title ? `职务：${m.title}；` : ''}状态：${statusLabel(m.status)}；技能：${m.skills.join('、') || '无'}；人设：${m.systemPrompt || '无'}）`,
    )
    .join('\n');
  const prompt = [
    `你是「${team}」团队的组长，秘书把一个任务路由给了你的团队，请选择最合适的执行人（可以选你自己）。`,
    '',
    `任务标题：${title}`,
    `任务描述：${description || '（无）'}`,
    '',
    '组内成员（注意各自当前负载）：',
    roster,
    '',
    '职务、技能匹配优先，其次尽量选空闲的成员——正在工作的成员要等手头任务结束才能接新活。',
    '只输出 JSON，不要任何其他文字，格式：{"assignee":"名字"}',
  ].join('\n');
  try {
    const { text } = await runAndCollect(bus, runner, lead, prompt);
    const parsed = extractJsonObject(text);
    const name = typeof parsed?.['assignee'] === 'string' ? (parsed['assignee'] as string).trim() : '';
    return members.find((m) => m.name === name) ?? null;
  } catch {
    return null;
  }
}

// 技能生成：秘书按一句话需求写一份 SKILL.md（名称/描述/正文），返回草稿给前端过目后再保存。
// 用行分隔格式而非 JSON：技能正文是长 Markdown，JSON 转义极易解析失败
// 可选分类(与前端图标映射一致),供秘书归类用
const SKILL_CATEGORIES = [
  'coding',
  'devops',
  'writing',
  'documentation',
  'productivity',
  'office',
  'data',
  'research',
  'communication',
  'design',
  'security',
  'legal',
] as const;
function normalizeCategory(raw?: string): string | undefined {
  const v = raw?.trim().toLowerCase();
  return v && (SKILL_CATEGORIES as readonly string[]).includes(v) ? v : undefined;
}

export async function generateSkill(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  brief: string,
): Promise<{ name: string; description: string; content: string; category?: string; detail: SkillDetail }> {
  const brain = getOrCreateBrainAgent(db);
  const prompt = [
    '你是 agent 技能文档（SKILL.md）的编写专家。根据下面的需求写一份**专业、详尽、可直接照做**的可复用技能文档，',
    '它会被注入给绑定它的 agent 作为工作方法论。质量要对标社区里成熟的 SKILL.md：内容充实、步骤具体、含真实示例与验收标准，而不是泛泛几句。',
    '',
    `需求：${brief}`,
    '',
    '严格按以下格式输出（不要用代码块包裹整体，不要任何额外说明文字）：',
    'NAME: 简短的中文技能名（4~10 个字，如 数据分析工作流）',
    'DESCRIPTION: 一句话中文描述',
    'VALUE: 一句话价值说明（这个技能解决什么问题、带来什么收益）',
    'USECASES: 用「;;」分隔 2~4 个适用场景，每个用「｜」分隔标题和说明（如 代码审查｜对 PR 做结构化审查;;重构建议｜识别坏味道并给方案）',
    'LIMITS: 用「;;」分隔 1~3 条使用前提或限制（若无可留空）',
    `CATEGORY: 从这些里选最贴切的一个英文分类标识：${SKILL_CATEGORIES.join(' / ')}`,
    '---',
    '（从这里开始是技能正文 Markdown，面向执行该技能的 agent 书写。要求正文不少于 600 字、信息密度高，按需包含以下小节：）',
    '## 目标',
    '## 适用场景 / 触发条件',
    '## 前置条件与输入（需要哪些信息、文件、权限）',
    '## 执行步骤（编号列出；每步说明具体做法与判断依据；涉及命令、代码、模板时给出真实可用的示例片段，而非占位符）',
    '## 输出与交付物（明确格式与结构）',
    '## 质量标准 / 验收清单（可逐条勾选）',
    '## 常见错误与规避',
    '',
    '硬性要求：步骤要具体到能照着执行；示例要真实、贴合需求领域；避免空话套话、避免「视情况而定」这类无信息表述。',
  ].join('\n');
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const nameMatch = /^NAME:\s*(.+)$/m.exec(text);
  const descMatch = /^DESCRIPTION:\s*(.+)$/m.exec(text);
  const valueMatch = /^VALUE:\s*(.+)$/m.exec(text);
  const useCasesMatch = /^USECASES:\s*(.+)$/m.exec(text);
  const limitsMatch = /^LIMITS:\s*(.+)$/m.exec(text);
  const categoryMatch = /^CATEGORY:\s*(.+)$/m.exec(text);
  const name = nameMatch?.[1]?.trim() ?? '';
  const description = descMatch?.[1]?.trim() ?? '';
  // 正文：取 --- 分隔线之后（兜底取最后一个已知标签行之后）
  const sep = text.match(/^---\s*$/m);
  let content = '';
  if (sep?.index !== undefined) content = text.slice(sep.index + sep[0].length).trim();
  else {
    const lastLabel = [descMatch, valueMatch, useCasesMatch, limitsMatch, categoryMatch].filter((m) => m?.index !== undefined).pop();
    if (lastLabel?.index !== undefined) content = text.slice(lastLabel.index + lastLabel[0].length).trim();
  }
  content = content.replace(/^```[a-z]*\s*\n/, '').replace(/\n```\s*$/, '').trim();
  if (!name || !content) throw new Error('秘书未返回可解析的技能内容，请重试');

  const useCases = (useCasesMatch?.[1] ?? '')
    .split(';;')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const [title, ...rest] = pair.split(/[｜|]/);
      return { title: title?.trim() || undefined, description: rest.join('｜').trim() || undefined };
    })
    .filter((u) => u.title || u.description);
  const limitations = (limitsMatch?.[1] ?? '')
    .split(';;')
    .map((s) => s.trim())
    .filter(Boolean);
  const detail: SkillDetail = {
    valueStatement: valueMatch?.[1]?.trim() || undefined,
    useCases: useCases.length ? useCases : undefined,
    limitations: limitations.length ? limitations : undefined,
  };
  return { name, description, content, category: normalizeCategory(categoryMatch?.[1]), detail };
}

// 从已有技能内容(如拖入的 .md)补全结构化详情:价值说明/适用场景/限制(中文),用于展示
export async function generateSkillDetail(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  input: { name: string; description?: string; content: string },
): Promise<{ detail: SkillDetail; descriptionZh?: string; category?: string }> {
  const brain = getOrCreateBrainAgent(db);
  const body = input.content.length > 4000 ? `${input.content.slice(0, 4000)}\n…（已截断）` : input.content;
  const prompt = [
    '下面是一份技能文档（SKILL.md）。请阅读后用简体中文产出它的结构化要点与中文描述，供展示用。',
    `技能名：${input.name}`,
    input.description ? `原描述：${input.description}` : '',
    '正文：',
    body,
    '',
    '只输出 JSON，不要任何其他文字，格式：',
    '{"descriptionZh":"一句话中文描述","category":"分类标识","valueStatement":"一句话价值说明","useCases":[{"title":"场景标题","description":"场景说明"}],"limitations":["限制1"]}',
    `要求：category 从这些里选最贴切的一个：${SKILL_CATEGORIES.join(' / ')}；descriptionZh 一句话概括该技能；valueStatement 一句话；useCases 2~4 个；limitations 0~3 条；保留专有名词原样。`,
  ]
    .filter(Boolean)
    .join('\n');
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const parsed = extractJsonObject(text) ?? {};
  const rawCases = Array.isArray(parsed['useCases']) ? (parsed['useCases'] as unknown[]) : [];
  const useCases = rawCases
    .filter((u): u is Record<string, unknown> => typeof u === 'object' && u !== null)
    .map((u) => ({
      title: typeof u['title'] === 'string' ? (u['title'] as string).trim() : undefined,
      description: typeof u['description'] === 'string' ? (u['description'] as string).trim() : undefined,
    }))
    .filter((u) => u.title || u.description);
  const rawLimits = Array.isArray(parsed['limitations']) ? (parsed['limitations'] as unknown[]) : [];
  const limitations = rawLimits.filter((l): l is string => typeof l === 'string' && l.trim().length > 0).map((l) => l.trim());
  const detail: SkillDetail = {
    valueStatement: typeof parsed['valueStatement'] === 'string' ? (parsed['valueStatement'] as string).trim() || undefined : undefined,
    useCases: useCases.length ? useCases : undefined,
    limitations: limitations.length ? limitations : undefined,
  };
  const descriptionZh = typeof parsed['descriptionZh'] === 'string' ? (parsed['descriptionZh'] as string).trim() || undefined : undefined;
  const category = normalizeCategory(typeof parsed['category'] === 'string' ? (parsed['category'] as string) : undefined);
  return { detail, descriptionZh, category };
}

// 判断文本是否已主要是中文（汉字占比高则无需翻译）
// 注意：日文汉字、韩文谚文也含 CJK 字符——含假名/谚文一律视为非中文，需翻译
function isMostlyChinese(text: string): boolean {
  // 平假名 ぀-ゟ、片假名 ゠-ヿ、谚文 가-힯
  if (/[぀-ヿ가-힯]/.test(text)) return false;
  const han = (text.match(/[一-鿿]/g) ?? []).length;
  const letters = (text.match(/[a-zA-Z]/g) ?? []).length;
  return han >= 4 && han >= letters;
}

// 一批英文文本合并成一次 LLM 调用翻成中文，返回与输入按下标对齐的译文数组（失败项为空串）
async function translateTexts(db: DatabaseSync, bus: EventBus, runner: Runner, texts: string[]): Promise<string[]> {
  const result = new Array<string>(texts.length).fill('');
  if (texts.length === 0) return result;
  const brain = getOrCreateBrainAgent(db);
  const list = texts.map((t, i) => `${i + 1}. ${t.replace(/\s+/g, ' ').trim()}`).join('\n');
  const prompt = [
    '把下面每条英文文本翻译成简洁、自然、专业的简体中文。',
    '要求：忠实原意；保留产品名/技术名词（如 PRD、API、Jira、SAFe、Epic、Story、Claude、Codex）原样；不要加引号或编号说明。',
    '',
    '英文文本：',
    list,
    '',
    '只输出 JSON，不要任何其他文字，格式：',
    '{"items":[{"n":1,"zh":"中文译文"}]}',
  ].join('\n');
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const parsed = extractJsonObject(text) as { items?: unknown } | null;
  const rows = Array.isArray(parsed?.items) ? parsed.items : [];
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const n = (row as { n?: unknown }).n;
    const zh = (row as { zh?: unknown }).zh;
    if (typeof n === 'number' && typeof zh === 'string' && zh.trim() && n >= 1 && n <= texts.length) {
      result[n - 1] = zh.trim();
    }
  }
  return result;
}

// 技能市场描述批量翻译：先读缓存，未命中且为英文的合并成一次 LLM 调用，结果写回缓存
export async function translateMarketDescriptions(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  items: { slug: string; description: string }[],
): Promise<Record<string, string>> {
  const valid = items.filter((it) => it.slug && it.description?.trim());
  const cached = getCachedDescriptions(db, valid.map((it) => it.slug));
  const result: Record<string, string> = { ...cached };

  // 已是中文的：直接当作"译文=原文"缓存，省得每页重复判断
  const todo: { slug: string; description: string }[] = [];
  for (const it of valid) {
    if (result[it.slug] !== undefined) continue;
    if (isMostlyChinese(it.description)) {
      saveDescription(db, it.slug, it.description);
      result[it.slug] = it.description;
      continue;
    }
    todo.push(it);
  }
  if (todo.length === 0) return result;

  const translations = await translateTexts(db, bus, runner, todo.map((it) => it.description));
  todo.forEach((item, i) => {
    const zh = translations[i];
    if (zh) {
      saveDescription(db, item.slug, zh);
      result[item.slug] = zh;
    }
  });
  return result;
}

export interface MarketDetailI18n {
  userTitle?: string;
  valueStatement?: string;
  summary?: string;
  useCases?: { title?: string; description?: string }[];
  limitations?: string[];
}

// 详情翻译：把弹窗里的多段英文（一句话定位/价值说明/摘要/适用场景/限制）合并成一次 LLM 调用，整份按 slug 缓存
export async function translateMarketDetail(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  slug: string,
  fields: MarketDetailI18n,
): Promise<MarketDetailI18n> {
  const cached = getCachedDetail(db, slug);
  if (cached) {
    try {
      return JSON.parse(cached) as MarketDetailI18n;
    } catch {
      // 缓存损坏则重译
    }
  }

  const out: MarketDetailI18n = {};
  const texts: string[] = [];
  const slots: ((zh: string) => void)[] = [];
  const add = (text: string | undefined, set: (zh: string) => void) => {
    if (!text || !text.trim()) return;
    if (isMostlyChinese(text)) {
      set(text);
      return;
    }
    texts.push(text);
    slots.push(set);
  };

  add(fields.userTitle, (zh) => {
    out.userTitle = zh;
  });
  add(fields.valueStatement, (zh) => {
    out.valueStatement = zh;
  });
  add(fields.summary, (zh) => {
    out.summary = zh;
  });
  out.useCases = (fields.useCases ?? []).map((u) => {
    const uc: { title?: string; description?: string } = {};
    add(u.title, (zh) => {
      uc.title = zh;
    });
    add(u.description, (zh) => {
      uc.description = zh;
    });
    return uc;
  });
  const limitations: string[] = [];
  (fields.limitations ?? []).forEach((l) => {
    const idx = limitations.push('') - 1;
    add(l, (zh) => {
      limitations[idx] = zh;
    });
  });
  out.limitations = limitations;

  if (texts.length > 0) {
    const translations = await translateTexts(db, bus, runner, texts);
    translations.forEach((zh, i) => {
      const slot = slots[i];
      if (zh && slot) slot(zh);
    });
  }
  saveDetail(db, slug, JSON.stringify(out));
  return out;
}

// 秘书批量指派：一次 LLM 调用为多张卡选人；个别选不出的保持原样
export async function brainAssignTasks(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  taskIds: string[],
): Promise<TaskCard[]> {
  const brain = getOrCreateBrainAgent(db);
  const agents = listAgents(db).filter((a) => a.id !== brain.id);
  if (agents.length === 0) throw new Error('没有可指派的 agent');
  const tasks = taskIds.map((id) => getTask(db, id)).filter((t): t is TaskCard => t !== null);
  if (tasks.length === 0) throw new Error('没有需要指派的任务');
  const list = tasks.map((t, i) => `${i + 1}. ${t.title}${t.description ? `：${t.description}` : ''}`).join('\n');
  const prompt = [
    '请为下列每个任务选择执行者，按团队优先的顺序决定：',
    '1. 先判断任务属于哪个团队（参考团队职责）；',
    '2. 该团队设有组长 → assignee 直接写团队名，由组长再分配组内成员执行；',
    '3. 该团队没有组长 → assignee 写组内最合适成员的名字（按职务、技能匹配，负载尽量分散）。',
    '',
    '任务列表：',
    list,
    '',
    '可用的 agent 名单（按团队分组）：',
    rosterByTeam(agents, getTeamInfos(db)),
    '',
    '只输出 JSON，不要任何其他文字，格式：',
    '{"assignments":[{"task":1,"assignee":"名字或团队名"}]}',
  ].join('\n');
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const parsed = extractJsonObject(text) as { assignments?: unknown } | null;
  const rows = Array.isArray(parsed?.assignments) ? parsed.assignments : [];
  const teamInfos = getTeamInfos(db);
  const updated: TaskCard[] = [];
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const idx = (row as { task?: unknown }).task;
    const name = (row as { assignee?: unknown }).assignee;
    if (!Number.isInteger(idx) || typeof name !== 'string') continue;
    const task = tasks[(idx as number) - 1];
    if (!task) continue;
    // 成员名直取；团队名且设有组长 → 组长选人（失败回落组长本人）
    let assigneeId = agents.find((a) => a.name === name.trim())?.id ?? null;
    if (!assigneeId) {
      const teamName = name.trim();
      const members = teamMembers(agents, teamName);
      const lead = teamLead(members, teamInfos.get(teamName));
      if (lead) {
        const picked = await leadAssign(bus, runner, teamName, lead, members, task.title, task.description);
        assigneeId = (picked ?? lead).id;
      }
    }
    if (!assigneeId) continue;
    const next = updateTask(db, task.id, { assigneeId, delegate: '' });
    if (next) {
      bus.publish({ type: 'task.updated', taskId: next.id, status: next.status, at: next.updatedAt });
      updated.push(next);
    }
  }
  if (updated.length === 0) throw new Error('秘书未能完成指派，请重试或手动指派');
  return updated;
}

// 执行前一刻解析委托标记为具体执行人：brain = 秘书全员里选，team:<名> = 该组组长选
async function resolveDelegateAssignee(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  task: TaskCard,
): Promise<string | null> {
  if (task.delegate === 'brain') {
    try {
      const [updated] = await brainAssignTasks(db, bus, runner, [task.id]);
      return updated?.assigneeId ?? null;
    } catch {
      return null;
    }
  }
  if (task.delegate.startsWith('team:')) {
    const team = task.delegate.slice(5);
    const members = teamMembers(listAgents(db), team);
    const lead = teamLead(members, getTeamInfos(db).get(team));
    if (!lead) return null;
    const picked = await leadAssign(bus, runner, team, lead, members, task.title, task.description);
    return (picked ?? lead).id;
  }
  return null;
}

// 派发入口（带委托解析）：委托卡先挪进「进行中」（卡上显示"正在分配"），
// 选好人原位替换成执行人并开工；选人或派发失败则退回待办
export async function dispatchResolved(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  taskId: string,
): Promise<DispatchResult> {
  const task = getTask(db, taskId);
  if (!task) return { error: '任务不存在', code: 404 };

  const publish = (t: TaskCard) => bus.publish({ type: 'task.updated', taskId: t.id, status: t.status, at: t.updatedAt });
  const backToTodo = (feedback?: string) => {
    const back = updateTask(db, taskId, { status: 'todo', ...(feedback ? { feedback } : {}) });
    if (back) publish(back);
  };

  let movedEarly = false;
  if (!task.assigneeId && task.delegate) {
    const moved = updateTask(db, taskId, { status: 'in_progress' });
    if (moved) {
      movedEarly = true;
      publish(moved);
    }
    const assigneeId = await resolveDelegateAssignee(db, bus, runner, task);
    if (!assigneeId) {
      backToTodo('委托选人失败，请重试或手动指派');
      return { error: '委托选人失败，请重试或手动指派', code: 400 };
    }
    const updated = updateTask(db, taskId, { assigneeId, delegate: '' });
    if (updated) publish(updated);
  }

  const result = dispatchTaskById(db, bus, runner, taskId);
  // 选完人但派发失败（如 agent 正忙）：把已挪进「进行中」的卡退回待办
  if (result.error && movedEarly) backToTodo();
  return result;
}

// 某任务完成后，自动派发依赖它且全部前置已完成的任务（含委托卡，先选人再执行）
export async function dispatchDependents(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  completedTaskId: string,
): Promise<number> {
  let dispatched = 0;
  for (const task of listTasks(db)) {
    if (task.status !== 'todo' || (!task.assigneeId && !task.delegate)) continue;
    if (!task.deps.includes(completedTaskId)) continue;
    if (!depsSatisfied(db, task)) continue;
    const result = await dispatchResolved(db, bus, runner, task.id);
    if (result.session) dispatched += 1;
  }
  return dispatched;
}

// 计划「完善方案」：秘书先列关键澄清问题，再综合成确定方案（含缺口）。只评估、不派发。
function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : [];
}

export async function clarifyPlan(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  goal: string,
  opts?: { feedback?: string; qa?: Array<{ q: string; a: string }> },
): Promise<string[]> {
  const brain = getOrCreateBrainAgent(db);
  const answered = (opts?.qa ?? []).filter((x) => x.a.trim()).map((x) => `Q：${x.q}\nA：${x.a}`).join('\n');
  const steer = opts?.feedback?.trim()
    ? `\n用户觉得上一组问题跑偏了，反馈：${opts.feedback.trim()}\n请据此重出更贴近他想法的问题，别重复已问/已答的。`
    : '';
  const known = answered ? `\n已知（别再重复问）：\n${answered}` : '';
  const prompt =
    `你是 iwork 的秘书。用户有一个粗略的想法，你要提出关键澄清问题，帮他把方案确定下来。\n` +
    `想法：${goal}${known}${steer}\n` +
    `只问 3-4 个会显著影响方案走向的问题（范围、目标/受众、关键约束、已有素材或偏好），别泛泛而问、别问能自己合理假设的。\n` +
    `严格只输出 JSON：{"questions":["问题1","问题2","问题3"]}`;
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const parsed = extractJsonObject(text) as { questions?: unknown } | null;
  return asStringArray(parsed?.questions).slice(0, 5);
}

export async function proposePlan(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  goal: string,
  qa: Array<{ q: string; a: string }>,
  skillNames: string[],
  opts?: { prior?: PlanProposal; feedback?: string },
): Promise<PlanProposal> {
  const brain = getOrCreateBrainAgent(db);
  const agents = listAgents(db).filter((a) => a.role !== 'brain');
  const roster = agents.map((a) => `${a.name}${a.title ? `（${a.title}）` : ''}`).join('、') || '（暂无）';
  const skills = skillNames.join('、') || '（暂无）';
  const qaText = qa.filter((x) => x.a.trim()).map((x) => `Q：${x.q}\nA：${x.a}`).join('\n') || '（用户未补充）';
  // 带着上一版方案 + 用户反馈做修订（而非从零重写），尽量覆盖用户想要的、其余沿用
  const revise = opts?.prior && opts.feedback?.trim()
    ? `\n这是上一版方案：${JSON.stringify(opts.prior)}\n用户反馈需要调整：${opts.feedback.trim()}\n请在此基础上修订，务必覆盖用户想要的，没提到的尽量沿用。\n`
    : '';
  const prompt =
    `你是 iwork 的秘书。基于用户想法和澄清问答，综合出一份"确定方案"。\n` +
    `想法：${goal}\n澄清问答：\n${qaText}\n${revise}\n现有角色：${roster}\n现有技能：${skills}\n\n` +
    `gaps 里只列"现有角色/技能里没有、但这个方案确实需要"的缺口；没有就给空数组。steps 是从头到尾的执行步骤/里程碑。\n` +
    `严格只输出 JSON：{"goal":"一句话目标","decisions":["关键决定"],"steps":["步骤"],"gaps":{"roles":["缺的角色"],"skills":["缺的技能"]}}`;
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const p = extractJsonObject(text) as { goal?: unknown; decisions?: unknown; steps?: unknown; gaps?: { roles?: unknown; skills?: unknown } } | null;
  return {
    goal: typeof p?.goal === 'string' && p.goal.trim() ? p.goal.trim() : goal,
    decisions: asStringArray(p?.decisions),
    steps: asStringArray(p?.steps),
    gaps: { roles: asStringArray(p?.gaps?.roles), skills: asStringArray(p?.gaps?.skills) },
  };
}

// 一键补齐：秘书给缺口拟一个新组 + 各新角色人设（形象用默认小人，不在此生成）
export async function proposeProvision(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  goal: string,
  gaps: { roles: string[]; skills: string[] },
): Promise<PlanProvision> {
  const brain = getOrCreateBrainAgent(db);
  const agents = listAgents(db);
  const existingNames = agents.map((a) => a.name).join('、') || '（无）';
  const teams = [...getTeamInfos(db).keys()].join('、') || '（无）';
  const prompt =
    `你是 iwork 的秘书。要为下面的目标补齐缺的角色，新建一个组并设计角色人设。\n` +
    `目标：${goal}\n缺的角色：${gaps.roles.join('、') || '（无）'}\n缺的技能：${gaps.skills.join('、') || '（无）'}\n` +
    `现有角色（名字别重复）：${existingNames}\n现有组：${teams}\n` +
    `给这个组起个贴切的名字。每个角色：name 简短中文名（别和现有重复）、title 职务、backend 选 "claude"（写作/创意/通用）或 "codex"（写代码为主）、systemPrompt 一句话人设与职责、skills 该角色需要的技能名（可含上面缺的技能）。\n` +
    `严格只输出 JSON：{"teamName":"组名","roles":[{"name":"","title":"","backend":"claude","systemPrompt":"","skills":["技能名"]}]}`;
  const { text } = await runAndCollect(bus, runner, brain, prompt);
  const p = extractJsonObject(text) as { teamName?: unknown; roles?: unknown } | null;
  const roles = Array.isArray(p?.roles)
    ? p!.roles
        .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null && typeof (r as { name?: unknown }).name === 'string')
        .map((r) => ({
          name: String(r.name).trim(),
          title: typeof r.title === 'string' ? r.title.trim() : '',
          backend: r.backend === 'codex' ? ('codex' as const) : ('claude' as const),
          systemPrompt: typeof r.systemPrompt === 'string' ? r.systemPrompt.trim() : '',
          skills: asStringArray(r.skills),
        }))
        .filter((r) => r.name.length > 0)
    : [];
  return { teamName: typeof p?.teamName === 'string' && p.teamName.trim() ? p.teamName.trim() : '新小组', roles };
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface ReviewVerdict {
  verdict: 'approve' | 'reject';
  feedback: string;
  // 实际执行验收的人（组长或秘书），返回给前端展示
  reviewer?: string;
}

export function extractVerdictJson(text: string): ReviewVerdict | null {
  const parsed = extractJsonObject(text);
  if (!parsed) return null;
  const verdict = parsed['verdict'];
  if (verdict !== 'approve' && verdict !== 'reject') return null;
  return { verdict, feedback: typeof parsed['feedback'] === 'string' ? parsed['feedback'].trim() : '' };
}

export function extractTasksJson(text: string): BrainTaskDraft[] {
  const parsed = extractJsonObject(text) as { tasks?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.tasks)) return [];
  return parsed.tasks
    .filter(
      (t): t is { title: string; description?: string; assignee?: string } =>
        typeof t === 'object' && t !== null && typeof (t as { title?: unknown }).title === 'string',
    )
    .map((t) => {
      const rawDeps = (t as { deps?: unknown }).deps;
      return {
        title: t.title.trim(),
        description: typeof t.description === 'string' ? t.description.trim() : '',
        assignee: typeof t.assignee === 'string' ? t.assignee.trim() : '',
        deps: Array.isArray(rawDeps) ? rawDeps.filter((d): d is number => Number.isInteger(d) && (d as number) > 0) : [],
      };
    })
    .filter((t) => t.title.length > 0);
}

function runAndCollect(bus: EventBus, runner: Runner, agent: Agent, prompt: string): Promise<{ sessionId: string; text: string }> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let sessionId = '';
    const timer = setTimeout(() => {
      unsubscribe();
      runner.cancel(sessionId);
      reject(new Error('秘书规划超时'));
    }, PLAN_TIMEOUT_MS);
    const unsubscribe = bus.subscribe((event) => {
      if (!('sessionId' in event) || event.sessionId !== sessionId) return;
      // 流式 token 碎片（partial）直接拼接；整段消息之间才补换行，否则换行会插进 JSON 中间导致解析失败
      if (event.type === 'message.delta') buffer += event.partial ? event.text : `${event.text}\n`;
      if (event.type === 'session.end') {
        clearTimeout(timer);
        unsubscribe();
        if (event.status === 'done') resolve({ sessionId, text: buffer });
        else reject(new Error(event.summary || '秘书会话失败'));
      }
    });
    // 内部编排会话（秘书拆解/组长选人/验收）：标 internal，活动展示里不露出
    const session = runner.startRun(agent, prompt, 'chat', null, null, undefined, true);
    sessionId = session.id;
  });
}

export async function planGoal(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  goal: string,
  autoDispatch: boolean,
  workdir?: string,
): Promise<PlanResult> {
  const brain = getOrCreateBrainAgent(db);
  const agents = listAgents(db).filter((a) => a.id !== brain.id);
  const { sessionId, text } = await runAndCollect(bus, runner, brain, buildPlanPrompt(goal, agents, workdir, getTeamInfos(db)));
  const drafts = extractTasksJson(text);
  if (drafts.length === 0) throw new Error('秘书未返回可解析的任务列表');

  // assignee 解析：成员名直派；团队名且设有组长 → 组长分配（失败回落组长本人）。
  // 不同团队的组长并行选人；同一组长串行排队（一个 agent 同时只能跑一个会话）
  const leadChains = new Map<string, Promise<unknown>>();
  const queuedOnLead = <T>(leadId: string, job: () => Promise<T>): Promise<T> => {
    const prev = leadChains.get(leadId) ?? Promise.resolve();
    const next = prev.then(job, job);
    leadChains.set(leadId, next);
    return next;
  };
  const teamInfos = getTeamInfos(db);
  // 解析执行人 + 编排者：直接点名 → 编排者是秘书；路由给组长再分配 → 编排者是组长
  const resolved = await Promise.all(
    drafts.map((draft): Promise<{ assigneeId: string | null; assignerId: string | null }> => {
      const byName = agents.find((a) => a.name === draft.assignee);
      if (byName) return Promise.resolve({ assigneeId: byName.id, assignerId: brain.id });
      const members = teamMembers(agents, draft.assignee);
      const lead = teamLead(members, teamInfos.get(draft.assignee));
      if (!lead) return Promise.resolve({ assigneeId: null, assignerId: brain.id });
      return queuedOnLead(lead.id, async () => {
        const picked = await leadAssign(bus, runner, draft.assignee, lead, members, draft.title, draft.description);
        return { assigneeId: (picked ?? lead).id, assignerId: lead.id };
      });
    }),
  );

  const goalId = randomUUID();
  const tasks: TaskCard[] = [];
  for (const [index, draft] of drafts.entries()) {
    // deps 序号（1 开始）映射为已创建任务的 id，只接受指向前面任务的引用，天然无环
    const depIds = draft.deps
      .filter((d) => d >= 1 && d <= index)
      .map((d) => tasks[d - 1]!.id);
    tasks.push(
      createTask(db, {
        title: draft.title,
        description: draft.description,
        status: 'todo',
        assigneeId: resolved[index]?.assigneeId ?? null,
        workdir: workdir ?? '',
        deps: depIds,
        goalId,
        goalTitle: goal,
        assignerId: resolved[index]?.assignerId ?? brain.id,
      }),
    );
  }
  for (const task of tasks) {
    bus.publish({ type: 'task.updated', taskId: task.id, status: task.status, at: task.updatedAt });
  }

  // 自动派发只启动没有前置依赖的任务；下游任务由前置任务验收通过后逐级触发
  let dispatched = 0;
  if (autoDispatch) {
    for (const task of tasks) {
      if (!task.assigneeId || task.deps.length > 0) continue;
      const result = dispatchTaskById(db, bus, runner, task.id);
      if (result.session) dispatched += 1;
    }
  }
  return { sessionId, tasks, dispatched, goalId };
}

const TRANSCRIPT_CAP = 6_000;
const DIFF_CAP = 4_000;

function buildReviewPrompt(title: string, description: string, transcript: string, diff: string): string {
  return [
    `请验收以下任务的执行结果。`,
    '',
    `任务标题：${title}`,
    `任务描述：${description || '（无）'}`,
    '',
    '执行记录（节选）：',
    transcript || '（无执行记录）',
    '',
    diff ? `工作区变更 diff（节选）：\n${diff}` : '工作区无代码变更。',
    '',
    '判断任务是否完成且质量合格。只输出 JSON，格式：',
    '{"verdict":"approve" 或 "reject","feedback":"一两句验收意见"}',
  ].join('\n');
}

export async function reviewTask(
  db: DatabaseSync,
  bus: EventBus,
  runner: Runner,
  taskId: string,
): Promise<ReviewVerdict> {
  const task = getTask(db, taskId);
  if (!task) throw new Error('任务不存在');

  const session = latestSessionForTask(db, taskId);
  const transcript = session
    ? sessionEvents(db, session.id)
        .map((event) => {
          if (event.type === 'message.delta') return event.text;
          if (event.type === 'tool.call') return `[工具] ${event.tool} ${event.detail}`;
          return '';
        })
        .filter(Boolean)
        .join('\n')
        .slice(-TRANSCRIPT_CAP)
    : '';
  const diffResult = session ? captureDiff(session.workdir) : null;
  const diff = diffResult?.isGitRepo ? diffResult.diff.slice(0, DIFF_CAP) : '';

  // 验收人：执行人所在组的组长优先（不能自己验收自己）；无组长或组长执行的任务由秘书验收
  const brain = getOrCreateBrainAgent(db);
  let reviewer = brain;
  const executor = task.assigneeId ? getAgent(db, task.assigneeId) : null;
  if (executor) {
    const agents = listAgents(db);
    const infos = getTeamInfos(db);
    for (const teamName of executor.teams) {
      const lead = teamLead(teamMembers(agents, teamName), infos.get(teamName));
      if (lead && lead.id !== executor.id) {
        reviewer = lead;
        break;
      }
    }
  }

  const prompt = buildReviewPrompt(task.title, task.description, transcript, diff);
  let text: string;
  try {
    ({ text } = await runAndCollect(bus, runner, reviewer, prompt));
  } catch (error) {
    // 组长正忙或验收会话失败 → 秘书兜底
    if (reviewer.id === brain.id) throw error;
    reviewer = brain;
    ({ text } = await runAndCollect(bus, runner, brain, prompt));
  }
  const verdict = extractVerdictJson(text);
  if (!verdict) throw new Error(`${reviewer.name} 未返回可解析的验收结论`);
  verdict.reviewer = reviewer.name;

  // 验收结论记入 feedback：打回的在卡上展示并拼进重派 prompt；通过的存档供完成卡回看
  const updated =
    verdict.verdict === 'approve'
      ? updateTask(db, taskId, { status: 'done', feedback: `${reviewer.name} 验收通过：${verdict.feedback || '质量合格'}` })
      : updateTask(db, taskId, {
          status: 'todo',
          feedback: `${reviewer.name} 验收打回：${verdict.feedback || '未通过，请完善后重试'}`,
        });
  if (updated) bus.publish({ type: 'task.updated', taskId: updated.id, status: updated.status, at: updated.updatedAt });
  // 验收通过 → 自动派发依赖此任务且前置已全部完成的下游任务（委托卡先选人，异步进行不阻塞验收响应）
  if (verdict.verdict === 'approve') void dispatchDependents(db, bus, runner, taskId).catch(() => undefined);
  return verdict;
}
