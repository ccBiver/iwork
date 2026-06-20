# iwork 路线图

## M0 技术验证 ✅（本次）
- [x] 选型：Node 24 + npm workspaces + Vite/React，Tauri 2 后置（本机暂无 Rust 工具链）
- [x] DESIGN.md（linear.app 风格）入库
- [x] claude / codex CLI 本机可用性确认（claude 2.1.170 / codex 0.131）
- [x] 统一事件协议 v0 + Claude/Codex 适配器 v0
- [x] daemon + 面板骨架（看板 / Agents / 用量 / 事件流）

## M1 单 agent 可用 ✅（2026-06-11 完成）
- [x] 看板卡片 → 一键派发给 agent 执行并回写状态（in_progress → 完成自动到 review，出错留在原列）
- [x] 会话回放（事件溯源 UI，会话页 + 实时追加）
- [x] 工作目录选择（agent 级 workdir，code/work 模式生效）
- [x] 适配器契约测试（claude/codex 输出样本固化，`npm test -w @iwork/core`）
- [x] 用量面板：近 14 天按日条形图
- [x] code 模式：claude 带 --permission-mode acceptEdits、codex 带 --sandbox workspace-write；
      会话页可查看工作区 diff（+/- 着色、未跟踪文件列表）
- [x] 价格表配置（/api/pricing + 用量页编辑器；costUsd 为空的 usage 按表补算，仅对新会话生效）

## M2 多 agent 编排（主体完成 2026-06-11）
- [x] 编排大脑 v1：🧠大脑 agent 自动创建；给目标 → 拆解 2-6 个任务 → 按技能/人设指派 →
      建卡进待办（人工门禁默认开，"自动派发"可选）；JSON 解析 4 例单测
- [x] Skills 库：data/skills/<name>/SKILL.md 文件池 + CRUD API + 技能库页面；
      运行时注入（claude 进系统提示词 / codex 进 prompt，单技能 6k / 总 18k 截断）
- [x] chat 模式：Chat 页对话气泡，带最近 12 轮上下文
- [x] 团队分组展示（Agents 页按团队分区）；技能从库中点选绑定
- [x] git worktree 并发隔离：同仓并发的非 chat 会话自动开 worktree
      （data/worktrees/<id>，分支 iwork/<id>；diff 视图跟随会话目录）
- [x] 大脑验收 v1：待验收卡"🧠 验收"→ 读执行记录 + diff → approve 进已完成 /
      reject 打回待办并附【大脑验收意见】
- [ ] agent 互审与团队 leader（大脑 v2）；worktree 清理与合并回主分支的 UI
- [ ] 评估借用：agent-teams-ai 的消息/互审机制、Claude Code 内置 Agent Teams

## M3 可视化与桌宠（主体完成 2026-06-11）
- [x] 像素办公室（自绘渲染层，借鉴 pixel-agents 状态机思路）：每 agent 一张工位，
      事件流驱动——思考冒泡、执行打字+屏幕发光、出错感叹号、待机眨眼/呼吸，
      工具名实时显示在状态栏
- [x] 桌宠视图：`/?pet=1&agent=名字` 独立路由，同套精灵放大渲染、状态实时同步
      （M4 由 Tauri 透明置顶窗加载即成真桌宠）
- [x] 小人走动：空闲起身在走廊散步/驻足（L 形路径），忙碌自动走回工位入座；
      站立/行走腿部动画
- [x] 外部会话进办公室：扫描 ~/.claude/projects 活跃 JSONL，👤 访客工位实时显示
      项目名与最近工具；排除面板自跑会话（realpath 规范化防 /tmp 符号链接误判）
- [ ] pixel-agents 原版素材移植（更精细的像素画与互动）
- [ ] macOS TermiPet 联动（hook 兼容接口）

## M4 产品化（进行中）
- [x] Rust 工具链（rustup stable 1.96）+ Tauri 2 壳（2026-06-11）：
      主窗加载面板，桌宠窗透明/置顶/无边框/可拖拽加载 /?pet=1，已真机验证悬浮效果
- [x] 像素风应用图标（app-icon.png 程序生成 + tauri icon 全套）
- [x] 菜单栏托盘（2026-06-11）：托盘图标点击弹出状态面板（失焦自动隐藏）——
      Claude 5h/7d 配额进度条（/api/quota 读本机 OAuth 态）、运行中统计、
      看板任务统计、内部+外部会话列表
- [x] 桌宠互动：可靠拖拽（startDragging API）、单击状态卡 + 宠内聊天、右键换人
- [x] daemon 随应用自启：启动探测 4517，未监听则自动拉起 core
      （node 路径按 nvm/homebrew 顺序探测，适配 GUI 启动的精简 PATH）
- [x] 生产构建：tauri build 出 .app/.dmg（REST/WS 生产态指向 localhost:4517）
- [x] 预算熔断：每日成本上限（用量页设置），超限拒绝新会话（429）
- [x] 系统通知：会话完成/出错弹原生通知（tauri-plugin-notification，主窗桥接）
- [x] imagegen 密钥入 macOS 钥匙串（SQLite 仅存占位符，其他平台回退）
- [ ] Mac 公证 + Win 签名、自动更新（需开发者证书）
- [ ] 工具调用审批流（需 MCP permission-tool 集成，列入下轮）

## M5 移动端（二期）
- [ ] 远程监控 + 审批轻客户端（参考 Omnara），Tailscale/token 鉴权
