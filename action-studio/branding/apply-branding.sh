#!/usr/bin/env bash
set -euo pipefail

BRANDING="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$BRANDING/../.." && pwd)"

copy_if_present() {
  local src="$1"
  local dest="$2"

  if [ -f "$src" ]; then
    mkdir -p "$(dirname "$dest")"
    cp "$src" "$dest"
    echo "copiado: $dest"
  else
    echo "ausente: $src"
  fi
}

copy_if_present "$BRANDING/code.png" "$ROOT/resources/linux/code.png"
copy_if_present "$BRANDING/code.icns" "$ROOT/resources/darwin/code.icns"
copy_if_present "$BRANDING/code.ico" "$ROOT/resources/win32/code.ico"
