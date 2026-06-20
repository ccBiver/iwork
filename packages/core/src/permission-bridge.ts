import { createInterface } from 'node:readline';

// 权限桥:claude 以 --permission-prompt-tool 指向本 MCP 的 approve 工具。
// 每当 claude 要用 ask 名单里的工具,就调用 approve;我们转发给 daemon 长轮询,
// 等前端用户点"允许/拒绝"后,把结果按 claude 约定的格式返回。
// 这是同一份可执行(SEA/tsx)以 --permission-mcp 参数启动的"第二身份",随 claude 进程而生灭。
export function runPermissionBridge(): void {
  const port = Number(process.env.IWORK_PORT) || 4517;
  const sessionId = process.env.IWORK_SESSION_ID || '';
  const send = (obj: unknown): void => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (msg.method === 'initialize') {
      const protocolVersion = (msg.params?.['protocolVersion'] as string) || '2025-06-18';
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'iwork-permissions', version: '0.1.0' },
        },
      });
      return;
    }

    if (msg.method === 'tools/list') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: 'approve',
              description: 'iwork 用户授权钩子(由 --permission-prompt-tool 调用)',
              inputSchema: { type: 'object', additionalProperties: true },
            },
          ],
        },
      });
      return;
    }

    if (msg.method === 'tools/call') {
      const args = (msg.params?.['arguments'] as Record<string, unknown>) || {};
      const toolName = String(args['tool_name'] ?? 'unknown');
      const input = args['input'] ?? {};
      void (async () => {
        let decision: { behavior: 'allow' | 'deny'; message?: string };
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/permission/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId, tool: toolName, input }),
          });
          decision = (await res.json()) as { behavior: 'allow' | 'deny'; message?: string };
        } catch {
          // 取不到 daemon(异常)→ 默认拒绝,宁可不放行
          decision = { behavior: 'deny', message: '无法联系 iwork 授权服务' };
        }
        const payload =
          decision.behavior === 'allow'
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: decision.message || '用户拒绝' };
        send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } });
      })();
      return;
    }

    // 其余带 id 的请求给个空结果,通知类(无 id)忽略
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} });
  });
}
