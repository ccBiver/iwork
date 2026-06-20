import { serve } from '@hono/node-server';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { WebSocketServer } from 'ws';
import type { Server } from 'node:http';
import { augmentPath } from './env.ts';
import { getOrCreateBrainAgent } from './brain.ts';
import { openDb } from './db.ts';
import { EventBus } from './bus.ts';
import { Runner } from './runner.ts';
import { createApp } from './server.ts';
import { seedIfEmpty } from './seed.ts';
import { failStaleRunningSessions } from './store/sessions.ts';
import { resetAllAgentStatus } from './store/agents.ts';
import { PermissionBroker } from './permission.ts';
import { runPermissionBridge } from './permission-bridge.ts';

// 以 --permission-mcp 启动时,本进程化身为"权限桥"(被 claude 当 MCP server 拉起),
// 不开 HTTP/DB,只跑 stdio MCP 循环,然后立即返回。必须在任何重初始化之前分流。
if (process.argv.includes('--permission-mcp')) {
  runPermissionBridge();
} else {
  startServer();
}

function startServer(): void {
  // Node 的 fetch 默认不走 http(s)_proxy 环境变量，外部 API（如配额查询）在代理网络下会直连失败
  setGlobalDispatcher(new EnvHttpProxyAgent());
  // GUI 启动的 sidecar PATH 很小,先补全,后续 spawn claude/codex 才找得到
  augmentPath();

  const PORT = Number(process.env.IWORK_PORT) || 4517;
  // 打成单文件可执行(SEA)后 import.meta.url 可能取不到真实路径;容错回退到 cwd。
  let rootDir: string;
  try {
    rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  } catch {
    rootDir = process.cwd();
  }
  // 数据目录：生产由宿主 app 通过 IWORK_DATA_DIR 指到用户目录(每用户独立、可写);dev 沿用仓库 data/
  const dataDir = process.env.IWORK_DATA_DIR || path.join(rootDir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const skillsDir = path.join(dataDir, 'skills');
  const worktreesDir = path.join(dataDir, 'worktrees');
  const avatarsDir = path.join(dataDir, 'avatars');

  const db = openDb(dataDir);
  seedIfEmpty(db);
  getOrCreateBrainAgent(db);
  // 启动对账:上次 daemon 异常退出残留的"运行中"会话/非 idle 成员都收尾归零,
  // 否则刘海一直显示运行中、桌宠一直顶着工作/出错脸
  failStaleRunningSessions(db);
  resetAllAgentStatus(db);

  const bus = new EventBus(db);
  const broker = new PermissionBroker(db, bus);
  // 如何把"自己"作为权限桥再拉起:claude 会用它 spawn MCP server,IWORK_PORT/SESSION_ID 经 env 传入。
  // 关键:dev 下 tsx 的加载器在 execArgv(--require/--import),不在 argv;必须带上,否则
  // 等于用裸 node 跑 .ts 会崩。SEA 下 execArgv 为空、argv 仅 [sidecar],天然退化为 [--permission-mcp]。
  const askBridge = {
    command: process.argv[0] ?? 'node',
    args: [...process.execArgv, ...process.argv.slice(1), '--permission-mcp'],
    port: PORT,
  };
  const runner = new Runner(db, bus, skillsDir, worktreesDir, broker, askBridge);
  const app = createApp(db, bus, runner, skillsDir, avatarsDir, broker);

  const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
    console.log(`[iwork-core] listening on http://localhost:${info.port}`);
  });

  // 监听端口被占(多半是上轮实例没退干净)：明确报错并退出,交给宿主 supervisor 重试。
  (server as Server).on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[iwork-core] 端口 ${PORT} 已被占用，退出（已有实例在跑或残留进程）`);
    } else {
      console.error('[iwork-core] HTTP 服务错误:', err);
    }
    process.exit(1);
  });

  const wss = new WebSocketServer({ server: server as Server, path: '/ws' });
  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'history', events: bus.recent(50) }));
  });
  bus.subscribe((event) => {
    const payload = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
  });

  // 进程级兜底:CLI 子进程处理偶发的异常/未处理 reject 不应拖垮整个 daemon。
  process.on('uncaughtException', (err) => {
    console.error('[iwork-core] uncaughtException:', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[iwork-core] unhandledRejection:', reason);
  });

  // 优雅退出:关 WS / HTTP / DB,释放 WAL 锁,确保下次干净启动
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[iwork-core] 收到 ${signal}，正在优雅退出`);
    for (const client of wss.clients) client.terminate();
    wss.close();
    (server as Server).close(() => {
      try {
        db.close();
      } catch {
        // 已关或无需关
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // 宿主存活看护:宿主 app 退出后,孤儿 daemon 会一直占着端口,导致下次启动复用僵尸进程。
  const parentPid = Number(process.env.IWORK_PARENT_PID) || 0;
  if (parentPid > 0) {
    setInterval(() => {
      try {
        process.kill(parentPid, 0); // 仅探测存活,不真正发信号
      } catch {
        console.log('[iwork-core] 宿主进程已退出，daemon 自我了断');
        process.exit(0);
      }
    }, 3_000).unref();
  }
}
