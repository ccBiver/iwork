import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolveBin } from './env.ts';

export type Backend = 'claude' | 'codex';
export type LoginState = 'pending' | 'done' | 'error';

interface LoginSession {
  id: string;
  backend: Backend;
  child: ChildProcess;
  url: string;
  state: LoginState;
  message: string;
  timer: ReturnType<typeof setTimeout>;
}

// CLI 登录命令:claude 走 `claude auth login`(开浏览器+回调页给授权码,从 stdin 读),
// codex 走 `codex login`(ChatGPT OAuth,多为 localhost 回调,进程自行完成)
function loginArgs(backend: Backend): { bin: string; args: string[] } {
  if (backend === 'claude') return { bin: resolveBin('claude') ?? 'claude', args: ['auth', 'login'] };
  return { bin: resolveBin('codex') ?? 'codex', args: ['login'] };
}

const URL_RE = /(https?:\/\/[^\s\]\\]+)/;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

// 终端会把 URL 包进 OSC-8 超链接转义(\x1b]8;;URL\x1b\\可见文本\x1b]8;;),
// 不清理会把"目标URL+可见URL"粘成一坨。先去掉 OSC 开头、ST 终止符、SGR 颜色码。
function stripAnsi(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\]8;;/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\\/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/\x07/g, ' ');
}

// 浏览器登录编排:拉起 CLI 登录子进程,捕获其打印的授权 URL(交前端开浏览器),
// 维持子进程存活直到:claude 用户粘回授权码(写 stdin)/ codex 自动回调 → 进程退出 0 即成功。
export class LoginManager {
  private readonly sessions = new Map<string, LoginSession>();

  start(backend: Backend): Promise<{ loginId: string; url: string }> {
    const { bin, args } = loginArgs(backend);
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const id = randomUUID();
    const session: LoginSession = {
      id,
      backend,
      child,
      url: '',
      state: 'pending',
      message: '',
      timer: setTimeout(() => this.fail(id, '登录超时'), LOGIN_TIMEOUT_MS),
    };
    this.sessions.set(id, session);

    let urlResolved = false;
    return new Promise((resolve, reject) => {
      const scan = (chunk: Buffer) => {
        const text = stripAnsi(chunk.toString());
        if (!urlResolved) {
          const m = URL_RE.exec(text);
          if (m && m[1]) {
            urlResolved = true;
            session.url = m[1];
            resolve({ loginId: id, url: m[1] });
          }
        }
      };
      child.stdout?.on('data', scan);
      child.stderr?.on('data', scan);

      child.on('error', (err) => {
        clearTimeout(session.timer);
        session.state = 'error';
        session.message = err.message;
        if (!urlResolved) reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(session.timer);
        session.state = code === 0 ? 'done' : 'error';
        if (code !== 0 && !session.message) session.message = `登录进程退出码 ${code}`;
        // 进程没打印 URL 就退出(多半是命令不存在/立即失败)
        if (!urlResolved) reject(new Error(session.message || '登录未能启动'));
      });
    });
  }

  // claude 粘回的授权码:写进登录子进程 stdin
  submitCode(loginId: string, code: string): boolean {
    const s = this.sessions.get(loginId);
    if (!s || s.state !== 'pending') return false;
    try {
      s.child.stdin?.write(`${code.trim()}\n`);
      return true;
    } catch {
      return false;
    }
  }

  state(loginId: string): { state: LoginState; message: string } | null {
    const s = this.sessions.get(loginId);
    return s ? { state: s.state, message: s.message } : null;
  }

  cancel(loginId: string): void {
    const s = this.sessions.get(loginId);
    if (!s) return;
    clearTimeout(s.timer);
    try {
      s.child.kill('SIGTERM');
    } catch {
      // 已退出
    }
    this.sessions.delete(loginId);
  }

  private fail(loginId: string, message: string): void {
    const s = this.sessions.get(loginId);
    if (!s) return;
    s.state = 'error';
    s.message = message;
    try {
      s.child.kill('SIGTERM');
    } catch {
      // 已退出
    }
  }
}

// 读取某后端当前是否已登录(只读),用于主动探测与登录后清提示
export async function checkLoggedIn(backend: Backend): Promise<boolean> {
  return new Promise((resolve) => {
    const { bin } = loginArgs(backend);
    const args = backend === 'claude' ? ['auth', 'status'] : ['login', 'status'];
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout?.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve(true); // 查询超时不误报未登录,避免误弹
    }, 8_000);
    child.on('error', () => {
      clearTimeout(timer);
      resolve(true); // CLI 缺失等问题不当作"未登录"(那是另一条横幅的事)
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // claude: status JSON 含 "loggedIn": true;codex: "Logged in"。两者退出 0 且无"not logged in"即视为已登录
      if (code !== 0) return resolve(false);
      if (/"loggedIn"\s*:\s*false|not logged in|not authenticated|logged out/i.test(out)) return resolve(false);
      resolve(true);
    });
  });
}
