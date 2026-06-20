# iwork 设计系统

> 风格基准：WorkBuddy —— 轻盈、留白充足、大圆角胶囊、细描边、克制的品牌蓝点缀。
> 浅色为默认主题，深色为对等变体；所有颜色经语义 token 引用，组件内不出现裸色值。
> Token 定义见 `apps/desktop/src/styles.css`，主题切换逻辑见 `apps/desktop/src/lib/theme.ts`。

## 主题机制

- `<html data-theme="light|dark">` 控制主题；首次启动跟随系统 `prefers-color-scheme`。
- 持久化在 `localStorage('iwork-theme')`，多窗口（主窗/托盘）通过 `storage` 事件同步。
- 桌宠（Pet）与刘海（Notch）悬浮窗是覆盖在桌面上的 HUD，保持固定深色玻璃风格，不随主题切换。

## 颜色 Token

| Token | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--canvas` | `#fcfcfa` | `#161618` | 主区画布 |
| `--sidebar` | `#f6f5f1` | `#1c1c1f` | 侧栏背景 |
| `--surface-1` | `#fefefc` | `#1f1f23` | 面板/卡片 |
| `--surface-2/3` | `#f2f1ec` | `#29292e` | 输入、chip、气泡 |
| `--well` | `#f5f4f0` | `#1b1b1e` | 看板列等凹陷容器 |
| `--hairline` | `#eae9e2` | `#2c2c31` | 常规描边 |
| `--hairline-strong` | `#dcdad0` | `#3a3a41` | 控件描边 |
| `--ink` | `#1a1a1e` | `#f4f4f5` | 主文字 |
| `--ink-muted / subtle / tertiary` | 灰阶递减 | 灰阶递减 | 次级文字层次 |
| `--accent` | `#4442fb` | `#7b78ff` | 品牌蓝紫（取自应用图标渐变中段；logo、焦点、强调） |
| `--accent-hover` | `#3a38e0` | `#9d9bff` | 强调文字/悬停（浅色下保证 4.5:1） |
| `--success / warning / danger` | 600 系 | 400 系 | 语义状态 |
| `--btn-bg / --btn-ink` | 墨黑/白字 | 白/墨黑字 | 主按钮（WorkBuddy 式墨色胶囊，深色反转） |

## 形状与动效

- 圆角：面板 14px（`--radius`）、控件 10px（`--radius-sm`）、按钮与 chip 全胶囊 `99px`。
- 投影：浅色用 `--shadow-card` 轻投影，深色去投影靠描边分层。
- 缓动统一 `cubic-bezier(0.16, 1, 0.3, 1)`，时长 100–150ms；尊重 `prefers-reduced-motion`。
- 主按钮按下 `scale(0.97)`；禁用态 `opacity 0.45`。

## 组件约定

- **导航**：16px lucide 风格线性 SVG 图标（stroke 1.8），禁止 emoji 作结构性图标；激活项 = 灰底胶囊 + 600 字重。
- **表单**：聚焦态 = accent 描边 + 3px `--accent-soft` 光环；checkbox 用 `accent-color`。
- **看板**：列用 `--well` 凹陷底，卡片白底轻投影，拖拽悬停列高亮 accent。
- **表格**：表头小号大写字距，行 hover 着色，数字列 `tabular-nums`。
- **可达性**：全局 `:focus-visible` accent 焦点环；文字对比浅色 ≥4.5:1。

## 修改原则

- 新增颜色一律先定义语义 token（两个主题各给一个值），再在组件引用。
- agent 的 emoji 是内容（角色形象），保留；界面结构图标必须用 SVG。
