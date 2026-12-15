#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

detect_target() {
  local os arch

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    MINGW* | MSYS* | CYGWIN*) os=win32 ;;
    *) echo "Unsupported OS: $(uname -s)" >&2; exit 1 ;;
  esac

  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
  esac

  echo "${os}-${arch}"
}

load_node() {
  if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
    . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
    nvm install
    nvm use
  elif command -v fnm >/dev/null 2>&1; then
    eval "$(fnm env)"
    fnm install
    fnm use
  else
    echo "nvm or fnm not found" >&2
    exit 1
  fi
}

TARGET="${1:-$(detect_target)}"

case "$TARGET" in
  darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64 | win32-x64 | win32-arm64) ;;
  *) echo "Invalid target: $TARGET" >&2; exit 1 ;;
esac

if [ -z "${ACTION_STUDIO_SKIP_NODE_SETUP:-}" ]; then
  load_node
fi

corepack enable
pnpm install --frozen-lockfile
"$ROOT/action-studio/branding/apply-branding.sh"
pnpm run gulp "vscode-${TARGET}-min"
