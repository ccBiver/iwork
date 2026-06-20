# Contributing to iwork

Thank you for your interest in contributing. This document covers everything you need to get from
a fresh clone to a merged pull request.

## Development Setup

```bash
git clone https://github.com/YOUR_USERNAME/iwork.git
cd iwork
./setup.sh
```

See [CLAUDE.md](CLAUDE.md) for the full command reference and architecture overview.

**Prerequisites:**
- Node.js 22+ (the daemon uses `node:sqlite`, a Node 22 built-in)
- npm (bundled with Node)
- `claude` and/or `codex` CLI installed and logged in
- Rust + Tauri prerequisites only if you need to run `tauri dev` or `tauri build`
  (see https://tauri.app/start/prerequisites/)

## Monorepo Layout

```
iwork/
├── packages/
│   ├── shared/          # @iwork/shared — shared TypeScript types + event protocol
│   │   └── src/
│   │       ├── types.ts     # Domain types: Agent, Task, Session, Plan, …
│   │       └── events.ts    # Unified event protocol (all realtime state flows from here)
│   └── core/            # @iwork/core — Node.js daemon
│       ├── src/
│       │   ├── index.ts         # Entry point
│       │   ├── server.ts        # All HTTP routes (Hono)
│       │   ├── runner.ts        # Session lifecycle + CLI adapter dispatch
│       │   ├── brain.ts         # AI orchestration (plan / dispatch / review)
│       │   ├── bus.ts           # Event bus (in-process + WebSocket broadcast)
│       │   ├── db.ts            # node:sqlite schema + migrations
│       │   ├── adapters/        # claude.ts, codex.ts
│       │   └── store/           # agents, tasks, sessions, skills, usage, …
│       └── test/            # Node built-in test runner (*.test.ts)
└── apps/
    └── desktop/         # @iwork/desktop — Tauri v2 + React + Vite
        ├── src/
        │   ├── pages/           # One file per view (AgentsPage, KanbanPage, …)
        │   └── lib/api.ts       # Typed HTTP client wrapping daemon REST API
        └── src-tauri/
            └── src/main.rs      # Rust: window management, sidecar supervisor, notch watcher
```

## Running in Development

```bash
# Two terminals:
npm run core       # Daemon with tsx watch (hot-reloads on save)
npm run desktop    # Vite dev server at http://localhost:5173

# Or full Tauri (opens native windows):
cd apps/desktop && npm run tauri dev
```

## Running Tests

```bash
npm run test -w @iwork/core       # All core tests
npm run typecheck -w @iwork/core  # Type-check daemon
cd apps/desktop && npm run build  # Type-check + build frontend
```

Tests live in `packages/core/test/` and use Node's built-in test runner. Each adapter has a
contract test to catch upstream CLI protocol changes. Add tests when fixing bugs or adding features.

## Code Style

**TypeScript everywhere.** Strict mode is on in both `packages/core` and `apps/desktop`.

**Immutability.** Never mutate existing objects in place — return new copies. This prevents hidden
side effects and makes event-sourced state easier to reason about.

**Small, focused files.** Aim for 200–400 lines; 800 is the hard cap. Extract utilities and split
by feature domain, not by type. The `store/` directory is a good reference: one file per entity.

**Error handling.** Handle errors explicitly at every level. API routes must return structured JSON
errors (never plain strings, never silent 500s). Daemon-internal errors are logged with context.

**No hardcoded values.** Configuration goes in environment variables. Secrets never go in source
code or `.env` files — use the in-app settings + system keychain.

**Conventional Commits.** All commits must follow the format:

```
<type>: <short description>

<optional body>
```

Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`

Examples:
```
feat: add codex adapter retry on rate limit
fix: daemon fails to start when IWORK_DATA_DIR contains spaces
docs: clarify sidecar build step in CLAUDE.md
```

## Adding a New CLI Adapter

1. Create `packages/core/src/adapters/<name>.ts` implementing the `AgentAdapter` interface
   (see `adapters/types.ts` for the contract).
2. Add a contract test in `packages/core/test/adapters.test.ts`.
3. Register the adapter in `runner.ts`.
4. Add the backend name to the `AgentBackend` union type in `packages/shared/src/types.ts`.

## Adding a New API Route

1. Add the route handler in `packages/core/src/server.ts` (Hono).
2. Add the store function in the relevant `packages/core/src/store/*.ts` file.
3. Add a typed fetch wrapper in `apps/desktop/src/lib/api.ts`.
4. Handle errors explicitly; return `{ error: string }` JSON on failure.

## Branch and Pull Request Workflow

1. Fork the repo and create a feature branch:
   ```bash
   git checkout -b feat/your-feature
   ```
2. Make small, focused commits following conventional commit format.
3. Ensure `npm run test -w @iwork/core` passes and TypeScript compiles cleanly.
4. Open a pull request against `main` with a clear description of what and why.
5. Link any related issues in the PR description.

PRs are squash-merged. Keep the PR focused — one feature or fix per PR.

## Reporting Issues

Use the GitHub issue templates:
- **Bug report** — include reproduction steps, Node version, OS, and which CLI backend is affected.
- **Feature request** — describe the problem you are solving, not just the solution.

Before opening an issue, check whether it already exists in the issue tracker.

## Using Claude Code

This project ships a `CLAUDE.md` with full context for Claude Code. Running `claude` from the repo
root will load it automatically — use it to explore the codebase, generate code, or get answers
about architecture decisions.

## License

By contributing you agree that your contributions will be licensed under the [MIT License](LICENSE).
