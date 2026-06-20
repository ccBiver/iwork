# iwork 架构（v0.1）

## 三层结构

```
客户端层    桌面主面板 (Tauri 2 + React)   桌宠窗口   移动端(二期)
                 │ WebSocket(事件流) + REST(配置/操作)
核心服务    本地常驻 daemon (Node/TS)
            ├── Agent 注册表（命名/团队/模型/技能）
            ├── 看板任务存储（work 模式）
            ├── 会话管理（chat / work / code）
            ├── 事件总线（统一事件协议，追加式持久化）
            ├── 用量统计（token/成本聚合）
            └── 编排大脑（M2：拆解→派发→验收，人工门禁）
                 │ 适配器接口
适配器层    Claude 适配器 (claude -p --output-format stream-json)
            Codex  适配器 (codex exec --json)
            后续：Gemini / OpenCode …
```

## 关键决策

1. **核心与界面分离**：所有状态在 daemon，UI 是纯客户端。移动端 = 另一个客户端，连同一套 WS/REST。
2. **统一事件协议**（`packages/shared/src/events.ts`）：适配器把各家 CLI 的输出归一化为
   `session.start / message.delta / tool.call / tool.result / usage / agent.status / task.updated / session.end`。
   看板进度、agent 状态卡、像素办公室、桌宠、用量统计全部是这条流的消费者。
3. **事件溯源**：events 表只追加不修改，"工作记录"即回放；usage 单独聚合表加速查询。
4. **存储**：Node 内置 `node:sqlite`（零原生依赖），库文件在 `data/iwork.db`。
5. **适配器契约**：`AgentAdapter.run({ session, agent, prompt, onEvent }) → { cancel }`。
   新后端只需实现这一个接口；每个适配器配契约测试对抗上游 CLI 协议变动。
6. **并发隔离**（M2）：code 模式下每个 agent 任务跑在独立 git worktree。
7. **Skills**（M2）：以 Claude Code 的 SKILL.md 目录为标准格式；Codex 侧由适配器编译进 AGENTS.md。

## 端口与协议

- daemon：`http://localhost:4517`，REST 在 `/api/*`，WebSocket 在 `/ws`
- 前端开发模式 Vite `:5173` 代理到 daemon

## 安全（M4 强化）

- 密钥不落库：复用 CLI 自身登录态；将来 API key 入系统钥匙串
- 工具调用权限分级 + 审批流；agent/任务级预算熔断
- 移动端远程访问走 Tailscale 或 token 鉴权
