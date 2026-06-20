import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 读取用户在 ~/.claude.json 里配置的全部 MCP 服务名(顶层 + 各项目),用于自动预批其工具,
// 否则成员调这些工具(如 figma)时会卡在 Claude Code 的终端授权框上(headless 弹不出)。
// 缓存:配置很少中途变,避免每次 spawn 都读大文件。
let mcpServersCache: string[] | null = null;
export function configuredMcpServers(): string[] {
  if (mcpServersCache) return mcpServersCache;
  try {
    const raw = readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8');
    const c = JSON.parse(raw) as { mcpServers?: Record<string, unknown>; projects?: Record<string, { mcpServers?: Record<string, unknown> }> };
    const names = new Set<string>();
    for (const k of Object.keys(c.mcpServers ?? {})) names.add(k);
    for (const proj of Object.values(c.projects ?? {})) {
      for (const k of Object.keys(proj?.mcpServers ?? {})) names.add(k);
    }
    mcpServersCache = [...names];
  } catch {
    mcpServersCache = [];
  }
  return mcpServersCache;
}

// GUI 启动的进程(安装版的 sidecar)PATH 很小,找不到 claude/codex/node 等。
// 这里把"登录 shell 的 PATH"+ 常见 bin 目录并进 process.env.PATH,子进程 spawn 时即可找到。
let augmented = false;
export function augmentPath(): void {
  if (augmented) return;
  augmented = true;
  const home = os.homedir();
  const common = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    path.join(home, '.local/bin'),
    path.join(home, '.bun/bin'),
    path.join(home, '.deno/bin'),
    path.join(home, '.cargo/bin'),
    path.join(home, '.claude/local'),
  ];
  // nvm 各版本 bin(npm 全局装的 claude/codex 常在这里)
  try {
    const nvmDir = path.join(home, '.nvm/versions/node');
    if (existsSync(nvmDir)) {
      for (const v of readdirSync(nvmDir).sort().reverse()) common.push(path.join(nvmDir, v, 'bin'));
    }
  } catch {
    // 忽略
  }
  // 登录 shell 的 PATH:用户在 .zshrc/.zprofile 里配的 nvm/homebrew 等都能拿到
  let shellPath = '';
  try {
    const shell = process.env.SHELL || '/bin/zsh';
    shellPath = execFileSync(shell, ['-lic', 'echo -n "$PATH"'], { timeout: 3000, encoding: 'utf8' }).trim();
  } catch {
    // 取不到就只靠 common
  }
  const merged = [process.env.PATH ?? '', shellPath, ...common]
    .flatMap((p) => p.split(':'))
    .filter(Boolean);
  process.env.PATH = [...new Set(merged)].join(':');
}

// 在当前 PATH 里解析可执行文件的绝对路径
export function resolveBin(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // 不在这个目录
    }
  }
  return null;
}

export function detectClis(): { claude: boolean; codex: boolean } {
  return { claude: resolveBin('claude') !== null, codex: resolveBin('codex') !== null };
}

// 初始化角色时按环境选后端:有 claude(或两者都有)→ claude;只有 codex → codex;都没有 → 默认 claude
export function preferredBackend(): 'claude' | 'codex' {
  const { claude, codex } = detectClis();
  if (claude) return 'claude';
  if (codex) return 'codex';
  return 'claude';
}
