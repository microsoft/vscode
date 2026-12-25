#!/usr/bin/env sh
#
# Copyright (c) Microsoft Corporation. All rights reserved.
#

case "$1" in
	--inspect*) INSPECT="$1"; shift;;
esac

ROOT="$(dirname "$(dirname "$(readlink -f "$0")")")"

patch_glibc() {
	# Reapplying --set-interpreter can grow the executable on every reconnect.
	# Set rpath first (https://github.com/NixOS/patchelf/issues/524).
	if [ "$("$VSCODE_SERVER_PATCHELF_PATH" --print-rpath "$1")" != "$VSCODE_SERVER_CUSTOM_GLIBC_PATH" ]; then
		echo "Patching glibc from $VSCODE_SERVER_CUSTOM_GLIBC_PATH with $VSCODE_SERVER_PATCHELF_PATH..."
		"$VSCODE_SERVER_PATCHELF_PATH" --set-rpath "$VSCODE_SERVER_CUSTOM_GLIBC_PATH" "$1" || return 1
	fi
	if [ "$("$VSCODE_SERVER_PATCHELF_PATH" --print-interpreter "$1")" != "$VSCODE_SERVER_CUSTOM_GLIBC_LINKER" ]; then
		echo "Patching linker from $VSCODE_SERVER_CUSTOM_GLIBC_LINKER with $VSCODE_SERVER_PATCHELF_PATH..."
		"$VSCODE_SERVER_PATCHELF_PATH" --set-interpreter "$VSCODE_SERVER_CUSTOM_GLIBC_LINKER" "$1" || return 1
	fi
}

if [ -n "$VSCODE_SERVER_CUSTOM_GLIBC_LINKER" ] && [ -n "$VSCODE_SERVER_CUSTOM_GLIBC_PATH" ] && [ -n "$VSCODE_SERVER_PATCHELF_PATH" ]; then
	# The Copilot SDK starts a separate executable that does not inherit Node's linker.
	for binary in "$ROOT/node" \
		"$ROOT"/node_modules/@microsoft/copilot-sdk-linux-*/prebuilds/linux-*/copilot-runtime \
		"$ROOT"/node_modules/@github/copilot-sdk-linux-*/prebuilds/linux-*/copilot-runtime; do
		[ -f "$binary" ] || continue
		patch_glibc "$binary" || echo "Failed to apply the custom glibc to $binary" >&2
	done
fi

exec "$ROOT/node" ${INSPECT:-} "$ROOT/out/server-main.js" "$@"
