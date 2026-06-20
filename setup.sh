#!/usr/bin/env bash
set -euo pipefail

# iwork — First-time setup
# Usage: ./setup.sh

echo "=== iwork Setup ==="
echo ""

# ── Prerequisite checks ──────────────────────────────────────────────────────

# Node 22+ (required for node:sqlite)
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is not installed or not in PATH."
  echo "  Install via nvm: https://github.com/nvm-sh/nvm"
  echo "  Or via Homebrew: brew install node"
  exit 1
fi

NODE_MAJOR="$(node -e 'process.stdout.write(String(process.versions.node.split(".")[0]))')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js 22+ is required (found $(node -v))."
  echo "  node:sqlite (used by the daemon) is only available in Node 22+."
  echo "  Upgrade via nvm: nvm install 22 && nvm use 22"
  exit 1
fi
echo "Node $(node -v) — OK"

# npm (bundled with Node, but check anyway)
if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm not found. It should ship with Node.js."
  exit 1
fi

# Optional: warn if Rust / Tauri CLI are absent (only needed for tauri dev/build)
if ! command -v rustc >/dev/null 2>&1; then
  echo ""
  echo "Note: Rust toolchain not found. You can still run the daemon + Vite frontend"
  echo "  without it. To build the full desktop app (Tauri), install Rust:"
  echo "  https://rustup.rs/"
fi

# Optional: warn if neither claude nor codex CLI is installed
HAVE_CLI=false
if command -v claude >/dev/null 2>&1 || command -v codex >/dev/null 2>&1; then
  HAVE_CLI=true
fi
if [ "$HAVE_CLI" = "false" ]; then
  echo ""
  echo "Note: Neither 'claude' nor 'codex' CLI found in PATH."
  echo "  Agents cannot run without at least one CLI installed and logged in."
  echo "  claude: https://docs.anthropic.com/en/docs/claude-code"
  echo "  codex:  https://github.com/openai/codex"
fi

echo ""

# ── Environment ───────────────────────────────────────────────────────────────

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
  echo "  Review .env — most values are optional; defaults work for local dev."
else
  echo ".env already exists — skipping"
fi

echo ""

# ── Dependencies ──────────────────────────────────────────────────────────────

echo "Installing npm dependencies (all workspaces)..."
npm install
echo "Dependencies installed."

echo ""
echo "=== Setup complete! ==="
echo ""
echo "Next steps:"
echo ""
echo "  1. Ensure 'claude' and/or 'codex' CLI is installed and logged in."
echo ""
echo "  2. Start development (two terminals):"
echo "       Terminal 1:  npm run core       # daemon on http://localhost:4517"
echo "       Terminal 2:  npm run desktop    # Vite on http://localhost:5173"
echo ""
echo "  3. Or run the full Tauri desktop app:"
echo "       cd apps/desktop && npm run tauri dev"
echo "     (requires Rust toolchain — see https://tauri.app/start/prerequisites/)"
echo ""
echo "  4. Before 'tauri build', build the sidecar binary:"
echo "       bash apps/desktop/scripts/build-sidecar.sh"
echo ""
echo "  Using Claude Code? CLAUDE.md has the full architecture and all commands."
