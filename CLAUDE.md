# iwork

**Version:** 0.1.0 | **Daemon port:** 4517 (dev) / 4518 (prod) | **Stack:** Tauri v2 + React + TypeScript + Node.js daemon (Hono + node:sqlite)

## What

iwork is a cross-platform desktop app that turns the `claude` and `codex` CLIs into a team of AI
coworkers. A Node/TypeScript daemon orchestrates CLI sessions; a Tauri Rust shell renders multi-window
UI: a main panel, a desktop pet (桌宠), and a macOS notch HUD.

## Quick Start

```bash
./setup.sh                          # First-time bootstrap
npm run core                        # Terminal 1: start daemon (port 4517)
npm run desktop                     # Terminal 2: start Vite dev server (port 5173)
# OR: run Tauri (opens all windows)
cd apps/desktop && npm run tauri dev
```

## Commands

```bash
# Install
npm install                         # Install all workspace dependencies

# Development (run in separate terminals)
npm run core                        # Daemon: tsx watch packages/core/src/index.ts
npm run desktop                     # Frontend: Vite dev server on :5173

# Full Tauri desktop (requires Rust toolchain)
cd apps/desktop && npm run tauri dev

# Testing
npm run test -w @iwork/core         # Run core unit tests (Node test runner)
npm run typecheck -w @iwork/core    # Type-check core

# Build
npm run build                       # Build all workspaces
cd apps/desktop && npm run build    # Frontend-only production build

# Sidecar (production Tauri binary — build once before tauri build)
bash apps/desktop/scripts/build-sidecar.sh
cd apps/desktop && npm run tauri build
```

## Architecture

```
iwork/
├── packages/
│   ├── shared/         # Shared TS types + unified event protocol (events.ts, types.ts)
│   └── core/           # Node daemon: Hono REST + WebSocket + node:sqlite + CLI adapters
│       └── src/
│           ├── index.ts          # Entry point — HTTP + WS server bootstrap
│           ├── server.ts         # All REST routes (Hono app)
│           ├── runner.ts         # Session lifecycle, CLI adapter dispatch
│           ├── brain.ts          # AI orchestration (plan / dispatch / review)
│           ├── bus.ts            # In-process event bus, persists to DB
│           ├── db.ts             # node:sqlite schema + migrations
│           ├── adapters/         # claude.ts + codex.ts — CLI subprocess adapters
│           └── store/            # agents / tasks / sessions / skills / usage / ...
├── apps/
│   └── desktop/
│       ├── src/                  # React frontend
│       │   ├── pages/            # AgentsPage, KanbanPage, OfficePage, PetPage, NotchPage, ...
│       │   └── lib/api.ts        # Typed fetch client → daemon REST API
│       └── src-tauri/
│           └── src/main.rs       # Rust: multi-window setup, sidecar spawn, notch hover watcher
└── data/               # Runtime only (gitignored): iwork.db, uploads/, avatars/, skills/, worktrees/
```

Vite (:5173) proxies `/api` and `/ws` to the daemon (:4517). In production the daemon ships as a Node
SEA sidecar binary (`iwork-daemon`) spawned and supervised by the Rust shell.

## Key Files

```
packages/shared/src/types.ts          Domain types (Agent, Task, Session, PlanItem, …)
packages/shared/src/events.ts         Unified event protocol (all UI state flows from this)
packages/core/src/index.ts            Daemon entry — reads IWORK_PORT / IWORK_DATA_DIR env vars
packages/core/src/server.ts           All HTTP routes: /api/agents, /api/tasks, /api/sessions, /api/market/…
packages/core/src/adapters/claude.ts  Claude CLI subprocess adapter
packages/core/src/adapters/codex.ts   Codex CLI subprocess adapter
apps/desktop/src/lib/api.ts           Frontend API client (fetch wrappers)
apps/desktop/src-tauri/src/main.rs    Tauri entry: window management, sidecar supervisor, notch watcher
apps/desktop/scripts/build-sidecar.sh Builds Node SEA binary for production Tauri bundle
apps/desktop/vite.config.ts           Vite proxy config (/api → :4517, /ws → :4517)
```

## Configuration

All configuration is via environment variables. See `.env.example`:

| Variable          | Required | Default          | Description                                      |
|-------------------|----------|------------------|--------------------------------------------------|
| `IWORK_PORT`      | No       | `4517`           | Daemon listen port (4518 in production sidecar)  |
| `IWORK_DATA_DIR`  | No       | `<repo>/data/`   | Data directory: iwork.db, uploads/, avatars/, …  |
| `IWORK_PARENT_PID`| No       | (set by Tauri)   | Daemon self-terminates when parent PID exits      |
| `HTTP_PROXY`      | No       | —                | Proxy for outbound API calls (standard env var)  |

Image-generation API key is configured in-app (Settings > Avatar) and stored in the macOS Keychain
under service name `iwork-imagegen` — never in a file or environment variable.

## Gotchas

- **Node 22+ required.** The daemon uses `node:sqlite` (built-in, Node 22+). `npm install` will
  refuse on older versions.
- **`claude` and/or `codex` CLI must be installed and logged in** before running agents. The app
  shells out to them directly — no embedded API key.
- **Sidecar must be built before `tauri build`.** Run `bash apps/desktop/scripts/build-sidecar.sh`
  first. The sidecar is a Node SEA binary (`iwork-daemon`) gitignored from this repo.
- **macOS Keychain for image gen.** On non-macOS platforms the API key falls back to plaintext in
  the SQLite `settings` table. This is a known limitation.
- **Codex.app PATH shadowing.** If `Codex.app/Contents/Resources` appears before nvm/homebrew in
  PATH, Vite's native rollup plugin will fail (`ERR_DLOPEN_FAILED`). Fix: ensure nvm/homebrew node
  precedes Codex in your shell config, or use the `npm start` alias which sets PATH explicitly.
- **Skills Marketplace external dependency.** The Skills page fetches from `https://skillstore.io/api/…`.
  It degrades gracefully (empty list) if the service is unreachable.
- **UI language.** The app and seed data are primarily in Simplified Chinese (简体中文).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
