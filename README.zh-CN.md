# iwork

[English](README.md) · **简体中文**

> 像管理一个团队一样管理多个 AI coding agent —— 给它们命名、组队、配技能、调模型，
> 看见它们正在干什么、干了什么、花了多少钱，并由一个编排**大脑**统一拆解目标、派活。

**iwork** 是一个跨平台桌面应用，把你已经在用的 `claude` 和 `codex` 命令行工具，包装成一支
"有脸"的 AI 同事团队。不用再在一堆终端标签页之间来回切 —— 你得到的是一块看板、一条会话时间线、
一个活的**像素办公室**、一只始终置顶的**桌宠**、一个 macOS **刘海屏 HUD**，还有一个能看配额和
在跑任务的托盘菜单 —— 全部由一个本地 daemon 驱动。

它是**本地优先、单机单用户**的：没有云、没有模型代理层、不用注册账号。iwork 直接调用你本机上
**已安装、已登录**的 CLI，所以你的用量、计费、鉴权都还在原来的地方，一点不变。

> **界面语言：** 应用界面和初始数据以**简体中文**为主。英文国际化已列入路线图，非常欢迎贡献。

---

## 为什么是 iwork

能跑 agent 的工具不少。iwork 赌的是这套**组合** —— 单拎出来哪个都不稀奇，但全部接到同一条
事件总线上，目前没人这么做：

- **有人格的 agent，不只是提示词** —— 每个 agent 有名字、头像、职务、所属团队、人设提示词、
  绑定技能，以及自选的模型 + 后端。
- **一个统一的编排大脑** —— 内置的 🧠 agent，把一个目标变成若干任务，按技能和空闲度派发，
  默认带人工审批门禁。
- **三种模式合一** —— 轻量 `chat`、看板驱动的 `work`、worktree 隔离的 `code`。
- **环境式可视化** —— 像素办公室和桌宠，让"我的 agent 现在在干嘛"变成一眼的事，而不是翻日志。
- **看得见、刹得住的成本** —— 按 agent/模型/天统计 token 和花费，外加每日预算熔断。

**适合谁：** 重度使用 Claude Code / Codex、想并行跑多个 agent、又不愿对它们在干什么、花了多少钱
失去掌控感的开发者。

---

## 功能

### Agent 与团队
- 每个 agent 可单独设置 **名字、头像、职务、团队、人设提示词、绑定技能、模型、后端**。
- 两种 CLI 后端 —— **Claude Code（`claude`）** 与 **Codex（`codex`）** —— 统一事件协议在下层，
  适配层留了加新后端的口子。
- agent 按团队分组展示；AI 生成头像（可选，见下文）。

### 三种运行模式
| 模式 | 干什么 |
|------|--------|
| **`chat`** | 与 agent 轻量对话，携带最近约 12 轮上下文。 |
| **`work`** | 看板驱动：把任务卡派给 agent。成功自动进 **review**；失败留在原列并附上原因，可直接重新派发。 |
| **`code`** | 在真实工作目录里带编辑权限运行（`claude` 用 `acceptEdits`，`codex` 用 `--sandbox workspace-write`）。同一仓库的并发会话自动开**独立 git worktree**，每个会话的 diff 可单独查看（+/- 着色、未跟踪文件列表）。 |

### 编排大脑（🧠）
- 自动创建的大脑 agent：给它一个**目标**，它拆成 2–6 个任务，按技能/人设逐个指派，建卡进待办。
- **默认开人工门禁** —— 派发由你点头；也可开"自动派发"放手跑。
- **验收环节** —— 对待验收的卡，大脑读执行记录 + diff，要么通过（→ 已完成），要么打回
  （→ 退回待办，并附上它的验收意见）。

### 技能市场
- 每个技能就是 `data/skills/<name>/` 下的一份纯文本 **`SKILL.md`**。
- 按 agent 绑定技能，运行时注入（`claude` 进系统提示词，`codex` 进 prompt；单技能约 6k、
  总计约 18k 截断）。
- 从 **[skillstore.io](https://skillstore.io)** 浏览并安装社区技能。

### 环境式可视化
- **像素办公室** —— 每个 agent 一张工位。事件流驱动动画：思考冒泡、执行时打字 + 屏幕发光、
  出错时感叹号、待机眨眼/呼吸。空闲的 agent 会起身在走廊溜达，忙起来又走回去坐下。当前调用的
  工具名实时显示在状态栏。**外部** `claude` 会话（扫描 `~/.claude/projects`）会以 👤 访客工位
  出现。
- **桌宠** —— 某个 agent 的透明、始终置顶的精灵。可随意拖动，单击弹状态卡 + 聊天，右键换人。
- **macOS 刘海屏 HUD** —— 直接在刘海条里渲染实时会话动态。
- **托盘菜单** —— Claude **5h / 7d 配额**进度条（读本机 OAuth 态）、运行中会话统计、看板统计、
  内部 + 外部会话列表。

### 成本与掌控
- **用量看板** —— token 与花费按 agent、模型、天聚合，含近 14 天条形图和可编辑的价格表。
- **预算熔断** —— 设每日成本上限；一旦触顶，新会话被拒（HTTP 429），到第二天恢复。
- **会话回放** —— 每个会话都是事件溯源的；工具调用与消息都被记录，可在会话页回放。
- **原生通知** —— 会话完成或出错时弹桌面通知。

---

## 截图

_截图待补 —— 欢迎贡献。_

---

## 架构

```
┌─────────────────────────────────────────────────────────────┐
│  Tauri v2 外壳 (Rust)                                        │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────┐  │
│  │   主窗口     │  │   桌宠窗口   │  │   刘海 HUD 窗口   │  │
│  │  (React)     │  │  (React)     │  │  (React)          │  │
│  └──────┬───────┘  └──────┬───────┘  └─────────┬─────────┘  │
│         │     REST /api  +  WebSocket /ws        │           │
│  ┌──────▼───────────────────────────────────────▼────────┐  │
│  │  Node daemon  (packages/core)  :4517 开发 / :4518 生产 │  │
│  │  Hono HTTP · WebSocket · node:sqlite · EventBus        │  │
│  │  ┌──────────────┐   ┌──────────────┐                   │  │
│  │  │ claude 适配器│   │ codex 适配器 │  ← CLI 子进程      │  │
│  │  └──────────────┘   └──────────────┘                   │  │
│  └────────────────────────────────────────────────────────┘ │
│       spawn(开发: tsx watch · 生产: SEA sidecar 二进制)      │
└─────────────────────────────────────────────────────────────┘
            data/  (gitignore，运行时自动创建)
            ├── iwork.db        node:sqlite 数据库
            ├── uploads/        粘贴的附件
            ├── avatars/        agent 形象帧
            ├── skills/         已安装技能的 SKILL.md
            └── worktrees/      隔离的 git worktree(code 模式)
```

- **`apps/desktop`** —— React 前端 + 位于 `apps/desktop/src-tauri` 的 Tauri（Rust）外壳。外壳渲染
  三个窗口（主窗 / 桌宠 / 刘海）和一个托盘菜单。
- **`packages/core`** —— Node/TypeScript daemon：跑在 `IWORK_PORT` 上的 Hono HTTP 服务 +
  WebSocket 事件总线，`node:sqlite` 存储，CLI 适配器，编排大脑，以及所有数据 store。
- **`packages/shared`** —— daemon 与 UI 共用的 TypeScript 类型。

daemon 是一个**独立的 Node 进程**。开发时由 Tauri 外壳通过 `tsx` 自动拉起；生产环境打包成一个
**Node SEA sidecar 二进制**，需你本地用 `bash apps/desktop/scripts/build-sidecar.sh` 自行构建。
前端通过 REST + WebSocket 与它通信，所以你**也可以**完全不用 Tauri，只跑 daemon + 浏览器标签页
（见快速开始）。

### 外部服务依赖
**技能**页面会从 `https://skillstore.io/api/…` 拉取列表。该服务不可达时页面优雅降级为空列表，
不影响其他功能。

---

## 前置条件

| 要求 | 说明 |
|------|------|
| **Node.js 22+** | 必需 —— daemon 使用 `node:sqlite`（Node 22 内置）。 |
| **npm** | 随 Node 一起安装。 |
| **`claude` CLI** | 运行 Claude agent 必需 —— 需已安装并登录。 |
| **`codex` CLI** | 运行 Codex agent 必需 —— 需已安装并登录。 |
| **Rust + Tauri 依赖** | 仅 `tauri dev` / `tauri build` 需要 —— 见 [Tauri 文档](https://tauri.app/start/prerequisites/)。 |

`claude` 与 `codex` 至少装一个才能运行 agent。

安装 CLI：
- `claude` → https://docs.anthropic.com/en/docs/claude-code
- `codex` → https://github.com/openai/codex

---

## 快速开始

```bash
git clone https://github.com/YOUR_USERNAME/iwork.git
cd iwork
./setup.sh
```

**在浏览器里跑（不需要 Rust）** —— 开两个终端：

```bash
# 终端 1 —— daemon
npm run core

# 终端 2 —— Vite 前端 → http://localhost:5173
npm run desktop
```

**跑完整桌面应用**（需要 Rust + Tauri 工具链）：

```bash
cd apps/desktop && npm run tauri dev
```

---

## 配置

```bash
cp .env.example .env
```

全部可选 —— 本地开发用默认值即可：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `IWORK_PORT` | `4517` | daemon 的 HTTP/WebSocket 端口。 |
| `IWORK_DATA_DIR` | `<仓库>/data/` | SQLite + 附件 + 形象 + 技能 + worktree 的存放位置。 |

**形象图片生成**为可选，在应用内配置（设置 → 形象），用你自己提供的密钥（Gemini 或 OpenAI）。
macOS 上密钥存在 **钥匙串**（服务名：`iwork-imagegen`）；其他平台退化为明文存进 SQLite —— 已知限制。

---

## 已知坑点

**Codex.app 的 PATH 遮蔽** —— 如果 `Codex.app/Contents/Resources` 在你的 `PATH` 里排在
nvm/homebrew 之前，Vite 的原生 rollup 插件会以 `ERR_DLOPEN_FAILED` 失败。解决：在 shell 配置里
让 nvm/homebrew 的 node 排在 Codex 之前，或用 `npm start`（会显式设置 `PATH`）。

**`tauri build` 需要 sidecar** —— 先构建；它被 gitignore，必须本地编译：
```bash
bash apps/desktop/scripts/build-sidecar.sh
```

---

## 项目状态

iwork 已经走完 **M1–M4**（单 agent 可用 → 多 agent 编排 → 像素办公室 + 桌宠 → 桌面打包），
日常可用，但还在 1.0 之前；目前会有粗糙的地方，界面也还是纯中文。完整拆解和下一步见
[`docs/ROADMAP.md`](docs/ROADMAP.md)（大脑 v2 / agent 互审、worktree 合并 UI、macOS 公证 +
自动更新、移动端监控 + 审批客户端）。背景与边界见 [`docs/PRD.md`](docs/PRD.md) 和
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

---

## 配合 Claude Code 使用

本仓库带了一份 [`CLAUDE.md`](CLAUDE.md)，给 Claude Code 提供完整项目上下文 —— 命令、架构、
关键文件和坑点。在仓库根目录跑 `claude` 即自动读取。

---

## 贡献

开发环境搭建、monorepo 布局、代码风格与提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。
欢迎提 Issue 和 PR —— 尤其欢迎帮忙做英文国际化。

---

## 许可证

[MIT](LICENSE) © iwork contributors
