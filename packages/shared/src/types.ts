export type AgentBackend = 'claude' | 'codex';

export type AgentMode = 'chat' | 'work' | 'code';

export type AgentStatus = 'idle' | 'thinking' | 'working' | 'waiting' | 'error';

export interface Agent {
  id: string;
  name: string;
  emoji: string;
  backend: AgentBackend;
  model: string;
  // 所属团队（可多个）；空数组归入「未分组」。组长身份记在团队上（TeamInfo.leadId）
  teams: string[];
  // 职务（如「前端开发工程师」）：秘书/组长派工时的主要匹配依据
  title: string;
  skills: string[];
  systemPrompt: string;
  workdir: string;
  status: AgentStatus;
  createdAt: string;
  // 系统角色标记（如编排秘书）：不可删除，改名后界面显示角色括号
  role?: 'brain';
}

// 计划项：随手记下想做的事，开始时选 code/work 模式生成任务
// 秘书澄清后确定下来的方案
export interface PlanProposal {
  goal: string; // 一句话目标
  decisions: string[]; // 关键决定
  steps: string[]; // 执行步骤 / 里程碑
  gaps: { roles: string[]; skills: string[] }; // 还缺的角色 / 技能
}

export interface PlanItem {
  id: string;
  text: string;
  createdAt: string;
  status: 'draft' | 'refined'; // 草稿 / 已定方案
  proposal: PlanProposal | null;
}

// 一键补齐缺口的预览：秘书拟的新组 + 各新角色人设（形象用默认小人，用户后续自行调整）
export interface PlanProvisionRole {
  name: string;
  title: string;
  backend: 'claude' | 'codex';
  systemPrompt: string;
  skills: string[];
}
export interface PlanProvision {
  teamName: string;
  roles: PlanProvisionRole[];
}

export interface TeamInfo {
  name: string;
  // 本组负责什么；秘书拆解/指派时按职责把任务路由到组
  description: string;
  // 组长（团队属性，至多一个）：秘书把任务路由给团队时由组长分配组内成员
  leadId: string | null;
}

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done';

export const TASK_STATUSES: TaskStatus[] = ['backlog', 'todo', 'in_progress', 'review', 'done'];

export interface TaskCard {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  assigneeId: string | null;
  // 最近一次验收打回意见或执行失败原因；重派时拼进 prompt，验收通过后清空
  feedback: string | null;
  // 任务执行的工作目录（秘书拆解时由目标的工作空间带入）；空则用 agent 默认目录
  workdir: string;
  // 前置任务 id 列表；全部完成（或已删除）后该任务才会被自动派发
  deps: string[];
  // 委托选人标记：'' 无 | 'brain' 秘书选人 | 'team:<团队名>' 组长选人；执行前一刻才解析为具体 assignee
  delegate: string;
  // 秘书一次拆解出的任务共享同一 goalId + 目标标题；刘海据此把同一目标的多个并行任务合成一行
  goalId: string;
  goalTitle: string;
  // 编排者 agent id：秘书直接分配则为秘书；路由给组长再分配则为组长。目标汇总行用它选头像
  assignerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SessionStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface Session {
  id: string;
  agentId: string;
  mode: AgentMode;
  prompt: string;
  status: SessionStatus;
  taskId: string | null;
  workdir: string;
  startedAt: string;
  endedAt: string | null;
  // 内部编排会话（秘书拆解、组长选人、验收）：活动展示（刘海/桌宠/办公室）不露出，只在会话历史可见
  internal: boolean;
}

export interface PricingEntry {
  inputPer1M: number;
  outputPer1M: number;
}

export type PricingTable = Record<string, PricingEntry>;

export interface SkillMeta {
  name: string;
  description: string;
  // 展示用中文译文(安装时若已翻译则一并存,仅用于 UI;注入 agent 仍用 description 原文)
  descriptionZh?: string;
  // 来源 skillstore 的 slug(从市场安装时存),用于查看时拉取富详情;自建技能无此值
  slug?: string;
  // 分类(skillstore 分类 slug,或秘书归类),仅用于展示图标/分组
  category?: string;
}

// 技能的结构化详情(自建技能由秘书生成、中文;市场技能则来自 skillstore),用于详情弹窗展示
export interface SkillDetail {
  valueStatement?: string;
  useCases?: { title?: string; description?: string }[];
  limitations?: string[];
}

export interface Skill extends SkillMeta {
  content: string;
  detail?: SkillDetail;
}

export interface SessionDiff {
  workdir: string;
  isGitRepo: boolean;
  diff: string;
  untracked: string[];
}

export interface UsageRecord {
  id: string;
  sessionId: string;
  agentId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  at: string;
}

export interface UsageSummaryRow {
  agentId: string;
  agentName: string;
  model: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}
