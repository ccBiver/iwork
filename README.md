# iwork

**English** · [简体中文](README.zh-CN.md)

> Manage a fleet of AI coding agents the way you'd manage a team — give them names,
> personas, teams, skills and models; watch what they're doing, what they've done, and
> what they cost; and let an orchestration **brain** break down goals and hand out the work.

**iwork** is a cross-platform desktop app that wraps the `claude` and `codex` CLIs you already
use into a team of AI coworkers with faces. Instead of juggling terminal tabs, you get a kanban
board, a session timeline, a live **pixel office**, an always-on-top **desktop pet**, a macOS
**notch HUD**, and a tray menu with your quota and running work — all driven by one local daemon.

It's **local-first and single-user**: no cloud, no model proxy, no accounts. iwork shells out to
the CLIs already installed and logged in on your machine, so your usage, billing, and auth stay
exactly where they are today.

> **UI language:** The interface and seed data are primarily in **Simplified Chinese (简体中文)**.
> English internationalization is on the roadmap — contributions very welcome.

---

## Why iwork

Plenty of tools run agents. iwork's bet is the *combination* — none of these on their own, but
all of them wired to one event bus:

- **Agents with personas, not just prompts** — each agent has a name, avatar, role/title, team,
  system prompt, bound skills, and a chosen model + backend.
- **One orchestration brain** — a built-in 🧠 agent that turns a goal into tasks and routes them
  by skill and availability, with a human approval gate by default.
- **Three run modes in one place** — lightweight `chat`, kanban-driven `work`, and
  worktree-isolated `code`.
- **Ambient visualization** — a pixel-art office and a desktop pet make "what are my agents doing
  right now" a glance, not a log dive.
- **Cost you can see and cap** — per-agent/model/day token and dollar tracking, plus a daily
  budget circuit-breaker.

**Who it's for:** developers who lean hard on Claude Code / Codex, want to run several agents in
parallel, and refuse to give up a sense of control over what they're doing and spending.

---

## Features

### Agents & teams
- Per-agent **name, avatar, role, team, persona prompt, bound skills, model, and backend**.
- Two CLI backends — **Claude Code (`claude`)** and **Codex (`codex`)** — behind a unified event
  protocol; the adapter layer is built to take more.
- Agents grouped by team; AI-generated avatars (optional, see below).

### Three run modes
| Mode | What it does |
|------|--------------|
| **`chat`** | Lightweight conversation with an agent, carrying the last ~12 turns of context. |
| **`work`** | Kanban-driven: dispatch a task card to an agent. On success it auto-moves to **review**; on failure it stays put with the reason attached, ready to re-dispatch. |
| **`code`** | Runs in a real working directory with edit permissions (`claude` uses `acceptEdits`, `codex` uses `--sandbox workspace-write`). Concurrent sessions on the same repo get **isolated git worktrees**, and you can inspect the per-session diff (+/- coloring, untracked-file list). |

### Orchestration brain (🧠)
- An auto-created brain agent: give it a **goal**, it decomposes into 2–6 tasks, assigns each by
  skill/persona, and files them into the backlog.
- **Human gate on by default** — you approve dispatch; optional auto-dispatch for hands-off runs.
- **Acceptance pass** — for cards awaiting review, the brain reads the execution record + diff and
  either approves (→ done) or rejects (→ back to todo with its review notes attached).

### Skills marketplace
- Each skill is a plain **`SKILL.md`** file under `data/skills/<name>/`.
- Bind skills per agent; they're injected at runtime (into the system prompt for `claude`, into the
  prompt for `codex`; truncated at ~6k/skill, ~18k total).
- Browse and install community skills from **[skillstore.io](https://skillstore.io)**.

### Ambient visualization
- **Pixel office (像素办公室)** — every agent has a desk. The event stream drives animation:
  thinking bubbles, typing + screen-glow while working, an exclamation on error, idle blink/breathe.
  Idle agents get up and wander the corridor; busy ones walk back and sit down. The current tool
  call is shown live in a status bar. **External** `claude` sessions (scanned from
  `~/.claude/projects`) show up as 👤 visitor desks.
- **Desktop pet (桌宠)** — a transparent, always-on-top sprite of one agent. Drag it anywhere,
  click for a status card + chat, right-click to switch which agent it shows.
- **macOS notch HUD (刘海)** — a live session feed rendered right in the notch.
- **Tray menu** — Claude **5h / 7d quota** progress bars (read from your local OAuth state),
  running-session stats, kanban stats, and internal + external session lists.

### Cost & control
- **Usage dashboard** — token and dollar tracking aggregated by agent, model, and day, with a
  14-day bar chart and an editable pricing table.
- **Budget circuit-breaker** — set a daily cost cap; once hit, new sessions are rejected (HTTP 429)
  until the next day.
- **Session replay** — every session is event-sourced; tool calls and messages are recorded and
  can be replayed on the Sessions page.
- **Native notifications** — a session finishing or erroring fires a desktop notification.

---

## Screenshots

_Screenshots coming soon — contributions welcome._

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Tauri v2 shell (Rust)                                       │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────┐  │
│  │  Main window │  │  Pet window  │  │  Notch HUD window │  │
│  │  (React)     │  │  (React)     │  │  (React)          │  │
│  └──────┬───────┘  └──────┬───────┘  └─────────┬─────────┘  │
│         │      REST /api  +  WebSocket /ws       │           │
│  ┌──────▼───────────────────────────────────────▼────────┐  │
│  │  Node daemon  (packages/core)  :4517 dev / :4518 prod  │  │
│  │  Hono HTTP · WebSocket · node:sqlite · EventBus        │  │
│  │  ┌──────────────┐   ┌──────────────┐                   │  │
│  │  │ claude adapt.│   │ codex adapt. │  ← CLI subprocesses│  │
│  │  └──────────────┘   └──────────────┘                   │  │
│  └────────────────────────────────────────────────────────┘ │
│         spawns (dev: tsx watch · prod: SEA sidecar binary)   │
└─────────────────────────────────────────────────────────────┘
            data/  (gitignored, created at runtime)
            ├── iwork.db        SQLite via node:sqlite
            ├── uploads/        pasted attachments
            ├── avatars/        agent avatar frames
            ├── skills/         installed skill SKILL.md files
            └── worktrees/      isolated git worktrees (code mode)
```

- **`apps/desktop`** — React frontend + the Tauri (Rust) shell in `apps/desktop/src-tauri`. The
  shell renders three windows (main / pet / notch) and a tray menu.
- **`packages/core`** — the Node/TypeScript daemon: a Hono HTTP server + WebSocket event bus on
  `IWORK_PORT`, SQLite via `node:sqlite`, the CLI adapters, the orchestration brain, and all stores.
- **`packages/shared`** — TypeScript types shared across the daemon and the UI.

The daemon is a **separate Node process**. In development the Tauri shell auto-spawns it via `tsx`;
in production it ships as a **Node SEA sidecar binary** you build locally with
`bash apps/desktop/scripts/build-sidecar.sh`. The frontend talks to it over REST + WebSocket, so
you can also run the daemon and a browser tab without Tauri at all (see Quick Start).

### External service dependency
The **Skills** page fetches listings from `https://skillstore.io/api/…`. If it's unreachable the
page degrades gracefully to an empty list; nothing else is affected.

---

## Prerequisites

| Requirement | Notes |
|-------------|-------|
| **Node.js 22+** | Required — the daemon uses `node:sqlite` (built into Node 22). |
| **npm** | Bundled with Node. |
| **`claude` CLI** | Required to run Claude agents — installed and logged in. |
| **`codex` CLI** | Required to run Codex agents — installed and logged in. |
| **Rust + Tauri prerequisites** | Only for `tauri dev` / `tauri build` — see the [Tauri docs](https://tauri.app/start/prerequisites/). |

At least one of `claude` or `codex` must be present to run agents.

Install the CLIs:
- `claude` → https://docs.anthropic.com/en/docs/claude-code
- `codex` → https://github.com/openai/codex

---

## Quick Start

```bash
git clone https://github.com/YOUR_USERNAME/iwork.git
cd iwork
./setup.sh
```

**Run in the browser (no Rust needed)** — two terminals:

```bash
# Terminal 1 — daemon
npm run core

# Terminal 2 — Vite frontend → http://localhost:5173
npm run desktop
```

**Run the full desktop app** (requires the Rust + Tauri toolchain):

```bash
cd apps/desktop && npm run tauri dev
```

---

## Configuration

```bash
cp .env.example .env
```

All settings are optional — defaults work for local dev:

| Variable | Default | Description |
|----------|---------|-------------|
| `IWORK_PORT` | `4517` | Daemon HTTP/WebSocket port. |
| `IWORK_DATA_DIR` | `<repo>/data/` | Where SQLite + uploads + avatars + skills + worktrees live. |

**Avatar image generation** is optional and configured in-app (Settings → Avatar) using a key you
supply (Gemini or OpenAI). On macOS the key is stored in the **Keychain** (service:
`iwork-imagegen`); on other platforms it falls back to plaintext in SQLite — a known limitation.

---

## Known gotchas

**Codex.app PATH shadowing** — if `Codex.app/Contents/Resources` precedes nvm/homebrew in your
`PATH`, Vite's native rollup plugin fails with `ERR_DLOPEN_FAILED`. Fix: put nvm/homebrew node
ahead of Codex in your shell config, or use `npm start` (which sets `PATH` explicitly).

**Sidecar required for `tauri build`** — build it first; it's gitignored and must be compiled
locally:
```bash
bash apps/desktop/scripts/build-sidecar.sh
```

---

## Project status

iwork has shipped through **M1–M4** (single-agent → multi-agent orchestration → pixel office + pet
→ desktop packaging). It is usable day-to-day but pre-1.0; expect rough edges and Chinese-only UI
for now. See [`docs/ROADMAP.md`](docs/ROADMAP.md) for the full breakdown and what's next
(brain v2 / agent peer-review, worktree merge UI, macOS notarization + auto-update, a mobile
monitor + approval client). Background and scope live in [`docs/PRD.md`](docs/PRD.md) and
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Using with Claude Code

This repo ships a [`CLAUDE.md`](CLAUDE.md) that gives Claude Code full project context — commands,
architecture, key files, and gotchas. Just run `claude` in the repo root and it's picked up
automatically.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, the monorepo layout, code style, and commit
conventions. Issues and PRs welcome — English help on internationalization especially.

---

## License

[MIT](LICENSE) © iwork contributors
