import type { Agent, IworkEvent, Session } from '@iwork/shared';

// 跨后端统一的权限档位：只读规划 / 安全编辑（工作区内写）/ 完全放开 / 逐次询问(交互授权)
export type PermissionLevel = 'plan' | 'safe' | 'full' | 'ask';

export const PERMISSION_LEVELS: readonly PermissionLevel[] = ['plan', 'safe', 'full', 'ask'];

export interface RunContext {
  session: Session;
  agent: Agent;
  cwd: string;
  permission?: PermissionLevel;
  // CLI 原生会话 id:有则续接(claude --resume / codex exec resume),实现同一记录多轮记忆
  resumeId?: string;
  // 附加可访问目录(附件所在目录):让 CLI 能读取工作区之外的文件,如聊天里拖入的 PDF
  extraDirs?: string[];
  // ask 模式(交互授权):提供权限桥的启动方式,claude 经它把工具请求转给用户决议
  askPermission?: { command: string; args: string[]; port: number };
  onEvent: (event: IworkEvent) => void;
}

export interface RunHandle {
  cancel: () => void;
}

export interface AgentAdapter {
  backend: Agent['backend'];
  run(ctx: RunContext): RunHandle;
}

export function createLineSplitter(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let buffer = '';
  return (chunk) => {
    buffer += chunk.toString();
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.length > 0) onLine(line);
      index = buffer.indexOf('\n');
    }
  };
}

// 判断 CLI 失败输出是否为"登录过期/未认证"(用于提示用户重新登录而非笼统报错)。
// 只在进程非零退出的 stderr 上判断,故可用较宽的认证特征词,误报代价低。
export function looksLikeAuthError(text: string): boolean {
  if (!text) return false;
  return /not authenticated|not logged in|unauthorized|http 401|status 401|\b401\b|invalid api key|authentication (failed|error|required)|oauth|token (has )?expired|expired token|credential|please (run|sign|log).{0,12}(login|in)|run `?(claude|codex) login|session expired|登录(已)?(过期|失效)|未登录|重新登录/i.test(
    text,
  );
}

// 判断"输出正文"是否其实是认证错误。claude 未登录时会把
// "Not logged in · Please run /login" 当普通消息打到 stdout 且退出码可能为 0。
// 这里只认 CLI 那句明确的"去登录"指令(Please run /login、run `codex login`),
// 极严——避免把"讨论登录功能"这类正常回复(含"未登录/登录"字样)误判为认证失败。
export function looksLikeAuthFailureMessage(text: string): boolean {
  if (!text) return false;
  return /please run \/login\b|please run `?(claude|codex) login`?|\brun `?(claude|codex) login`?|`?(claude|codex) login`? to (authenticate|sign in|log in)/i.test(
    text,
  );
}

export function tryParseJson(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
