import type { AgentMode, AgentStatus, SessionStatus, TaskStatus } from './types.ts';

interface BaseEvent {
  at: string;
}

export interface SessionStartEvent extends BaseEvent {
  type: 'session.start';
  sessionId: string;
  agentId: string;
  mode: AgentMode;
  prompt: string;
}

export interface MessageDeltaEvent extends BaseEvent {
  type: 'message.delta';
  sessionId: string;
  agentId: string;
  text: string;
  // 逐 token 的流式片段：前端直接拼接（不加换行）；整段消息则按段落换行拼接
  partial?: boolean;
}

export interface ToolCallEvent extends BaseEvent {
  type: 'tool.call';
  sessionId: string;
  agentId: string;
  tool: string;
  detail: string;
}

export interface ToolResultEvent extends BaseEvent {
  type: 'tool.result';
  sessionId: string;
  agentId: string;
  tool: string;
  ok: boolean;
}

export interface UsageEvent extends BaseEvent {
  type: 'usage';
  sessionId: string;
  agentId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

export interface AgentStatusEvent extends BaseEvent {
  type: 'agent.status';
  agentId: string;
  status: AgentStatus;
}

export interface AgentsChangedEvent extends BaseEvent {
  type: 'agents.changed';
}

// 形象更新（导入/生成/上传后）：各窗口据此清掉旧抠图缓存并重载该 agent 的帧
export interface AvatarUpdatedEvent extends BaseEvent {
  type: 'avatar.updated';
  agentId: string;
}

export interface TaskUpdatedEvent extends BaseEvent {
  type: 'task.updated';
  taskId: string;
  status: TaskStatus;
}

export interface SessionEndEvent extends BaseEvent {
  type: 'session.end';
  sessionId: string;
  agentId: string;
  status: SessionStatus;
  summary: string;
}

// CLI 原生会话 id(claude session_id / codex thread_id):前端按任务记录存,下轮 --resume 续接,实现多轮记忆
export interface SessionMetaEvent extends BaseEvent {
  type: 'session.meta';
  sessionId: string;
  agentId: string;
  cliSessionId: string;
}

// 工具授权请求(ask 模式):claude 经权限桥发来,前端在输入框上方显示允许/拒绝
export interface PermissionRequestEvent extends BaseEvent {
  type: 'permission.request';
  id: string;
  sessionId: string;
  agentId: string;
  tool: string;
  // 入参摘要(如 Bash 的命令、Write 的文件路径),供用户判断
  summary: string;
}

// 授权已决议(用户点了/超时/会话结束):前端据此清掉对应审批条
export interface PermissionResolvedEvent extends BaseEvent {
  type: 'permission.resolved';
  id: string;
  sessionId: string;
  behavior: 'allow' | 'deny';
}

// CLI 登录过期/未登录:成员任务因认证失败退出时发出,前端据此提示重新登录
export interface AuthRequiredEvent extends BaseEvent {
  type: 'auth.required';
  backend: 'claude' | 'codex';
  // 触发的会话(用于把那条原始英文报错替换成友好提示);主动探测时无
  sessionId?: string;
}

export type IworkEvent =
  | SessionStartEvent
  | MessageDeltaEvent
  | ToolCallEvent
  | ToolResultEvent
  | UsageEvent
  | AgentStatusEvent
  | AgentsChangedEvent
  | AvatarUpdatedEvent
  | TaskUpdatedEvent
  | SessionEndEvent
  | SessionMetaEvent
  | PermissionRequestEvent
  | PermissionResolvedEvent
  | AuthRequiredEvent;
