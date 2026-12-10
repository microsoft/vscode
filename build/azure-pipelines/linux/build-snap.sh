#!/usr/bin/env bash
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

set -euo pipefail

case "${VSCODE_ARCH:-}" in
  x64) SNAP_ARCH=amd64; ELF_ARCH=x86-64 ;;
  arm64) SNAP_ARCH=arm64; ELF_ARCH=aarch64 ;;
  *) echo "Unsupported Snap architecture: ${VSCODE_ARCH:-unset}" >&2; exit 1 ;;
esac

SNAP_ROOT="$(pwd)/.build/linux/snap/$VSCODE_ARCH"
# Ignore previously packed .snap files when locating the prepared source.
SNAP_SOURCE=()
for candidate in "$SNAP_ROOT"/code-*; do
  if [ -d "$candidate" ]; then
    SNAP_SOURCE+=("$candidate")
  fi
done
if [ "${#SNAP_SOURCE[@]}" -ne 1 ]; then
  echo "Expected one prepared Snap source in $SNAP_ROOT." >&2
  exit 1
fi

SNAP_BASE=$(awk '/^base: / { print $2; exit }' "${SNAP_SOURCE[0]}/snap/snapcraft.yaml")
case "$SNAP_BASE" in
  core22|core24|core26) ;;
  *) echo "Unsupported Snap base in the prepared package: $SNAP_BASE" >&2; exit 1 ;;
esac
if [ -n "${VSCODE_SNAP_BASE:-}" ] && [ "$SNAP_BASE" != "$VSCODE_SNAP_BASE" ]; then
  echo "The prepared Snap uses $SNAP_BASE, but VSCODE_SNAP_BASE is $VSCODE_SNAP_BASE." >&2
  exit 1
fi

# Validate the host-built client, then re-enter a builder matching the Snap base and architecture.
if [ "${VSCODE_SNAP_BUILD_CONTAINER:-}" != true ]; then
  SNAP_NAME=$(awk '/^name: / { print $2; exit }' "${SNAP_SOURCE[0]}/snap/snapcraft.yaml")
  binaryInfo=$(file -b "${SNAP_SOURCE[0]}/usr/share/$SNAP_NAME/$SNAP_NAME")
  if [[ "$binaryInfo" != *"$ELF_ARCH"* ]]; then
    echo "The prepared $SNAP_NAME executable is not $ELF_ARCH: $binaryInfo" >&2
    exit 1
  fi

  case "$SNAP_BASE" in
    core22)
      SNAPCRAFT_IMAGE="ghcr.io/canonical/snapcraft:9_core22@sha256:0eaca5095427dd9e13a1a31d1da4bd89e33568df00dfdd765b8164f1a8bc4500"
      ;;
    core24)
      if [ "$VSCODE_ARCH" = x64 ]; then
        SNAPCRAFT_IMAGE="vscodehub.azurecr.io/vscode-linux-build-agent:snapcraft-x64@sha256:70c056520b8d03d484c0d04e789af83006fb6843a6cd7de4f5de068619343491"
      else
        SNAPCRAFT_IMAGE="ghcr.io/canonical/snapcraft:9_core24@sha256:cbbfaf9a1efb900d089fd0aa9d1dd158ee82439986c24c221a3d7c21c80e792b"
      fi
      ;;
    core26)
      # No verified multi-architecture core26 image exists, so require a native host.
      if [ ! -r /etc/os-release ]; then
        echo "Cannot determine the host release for a core26 Snap build." >&2
        exit 1
      fi
      . /etc/os-release
      if [ "${ID:-}" != ubuntu ] || [ "${VERSION_ID:-}" != 26.04 ] || [ "$(dpkg --print-architecture)" != "$SNAP_ARCH" ]; then
        echo "core26 Snap builds require native Ubuntu 26.04 on $SNAP_ARCH." >&2
        exit 1
      fi
      SNAPCRAFT_VERSION=$(snapcraft --version)
      if [[ ! "$SNAPCRAFT_VERSION" =~ ^snapcraft[[:space:]]+(9|[1-9][0-9]+)\. ]]; then
        echo "core26 requires Snapcraft 9 or newer, found: $SNAPCRAFT_VERSION" >&2
        exit 1
      fi
      export VSCODE_SNAP_BUILD_CONTAINER=true
      exec "$0"
      ;;
  esac

  dockerArgs=(--rm --platform "linux/$SNAP_ARCH" -e VSCODE_ARCH -e VSCODE_QUALITY -e VSCODE_SNAP_BASE
    -e VSCODE_SNAP_BUILD_CONTAINER=true -v "$(pwd):/work" -w /work)
  # The private builder accepts a command; the public rocks need their entrypoint overridden.
  if [ "$SNAP_BASE" = core24 ] && [ "$VSCODE_ARCH" = x64 ]; then
    exec sudo -E docker run "${dockerArgs[@]}" "$SNAPCRAFT_IMAGE" /bin/bash -c "./build/azure-pipelines/linux/build-snap.sh"
  else
    exec sudo -E docker run "${dockerArgs[@]}" --entrypoint /bin/bash "$SNAPCRAFT_IMAGE" ./build/azure-pipelines/linux/build-snap.sh
  fi
fi

if [ "$(dpkg --print-architecture)" != "$SNAP_ARCH" ]; then
  echo "Snap builder architecture does not match $SNAP_ARCH." >&2
  exit 1
fi

run_as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo --preserve-env "$@"
  fi
}

if [ "$SNAP_BASE" != core26 ]; then
  # Snapcraft copies the host Apt configuration for stage-package downloads.
  run_as_root sh -c 'echo "Acquire::Retries \"5\";" > /etc/apt/apt.conf.d/80-retries'
  run_as_root sh -c 'echo "Acquire::http::Timeout \"15\";" > /etc/apt/apt.conf.d/80-timeout'
  for src in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
    [ -f "$src" ] || continue
    run_as_root sed -i \
      -e 's|http://archive.ubuntu.com|http://azure.archive.ubuntu.com|g' \
      -e 's|http://ports.ubuntu.com|http://azure.ports.ubuntu.com|g' \
      "$src"
  done
  run_as_root apt-get update
  run_as_root env DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
  run_as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y curl apt-transport-https ca-certificates gcc

  # The public Snapcraft rocks ship an obsolete patchelf; use the base's package.
  if [ ! -x /snap/bin/patchelf ]; then
    run_as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y patchelf
  fi
fi

# The private x64 builder has a newer patchelf than the one bundled with Snapcraft.
SNAPCRAFT_PATCHELF="${SNAP:-/snap/snapcraft/current}/bin/patchelf"
if [ -x /snap/bin/patchelf ] && [ -e "$SNAPCRAFT_PATCHELF" ]; then
  run_as_root ln -sf /snap/bin/patchelf "$SNAPCRAFT_PATCHELF"
fi
SNAPCRAFT_PATH="${SNAP:-/snap/snapcraft/current}/bin:${SNAP:-/snap/snapcraft/current}/libexec/snapcraft:/usr/libexec/snapcraft:$PATH"
PATH="$SNAPCRAFT_PATH" patchelf --version

# Link the matching static archives in the target base for the Copilot SDK.
OPENSSL_PREBUILT_DIR="$SNAP_ROOT/openssl"
for prebuild_dir in "${SNAP_SOURCE[0]}"/usr/share/*/resources/app/node_modules.asar.unpacked/@microsoft/copilot-sdk-linux-*/prebuilds/linux-*; do
  [ -d "$prebuild_dir" ] || continue
  if [ ! -f "$OPENSSL_PREBUILT_DIR/libcrypto.a" ] || [ ! -f "$OPENSSL_PREBUILT_DIR/libssl.a" ]; then
    echo "Missing OpenSSL static archives for the Copilot SDK in $OPENSSL_PREBUILT_DIR." >&2
    exit 1
  fi
  gcc -shared -Wl,-soname,libcrypto.so.3 \
    -Wl,--whole-archive "$OPENSSL_PREBUILT_DIR/libcrypto.a" -Wl,--no-whole-archive \
    -ldl -pthread -o "$prebuild_dir/libcrypto.so.3"
  gcc -shared -Wl,-soname,libssl.so.3 \
    -Wl,-rpath,'$ORIGIN' \
    -Wl,--whole-archive "$OPENSSL_PREBUILT_DIR/libssl.a" -Wl,--no-whole-archive \
    -L"$prebuild_dir" -l:libcrypto.so.3 -ldl -pthread -o "$prebuild_dir/libssl.so.3"
done

BUILD_VERSION="$(date +%s)"
SNAP_FILENAME="code-$VSCODE_QUALITY-$VSCODE_ARCH-$BUILD_VERSION.snap"
SNAP_PATH="$SNAP_ROOT/$SNAP_FILENAME"
case "$VSCODE_ARCH" in
  x64) SNAPCRAFT_TARGET_ARGS=() ;;
  arm64) SNAPCRAFT_TARGET_ARGS=(--build-for arm64) ;;
esac
(
  cd "${SNAP_SOURCE[0]}"
  snapcraftLog=$(mktemp)
  trap 'rm -f "$snapcraftLog"' EXIT

  # Retry only Store initialization throttling; once parts exist, packing is no longer a fresh attempt.
  for delay in 30 60 120 0; do
    # Snapcraft 9 requires the output inside the project, so move it after packing.
    if run_as_root env "PATH=$SNAPCRAFT_PATH" snapcraft pack --destructive-mode "${SNAPCRAFT_TARGET_ARGS[@]}" --output "$SNAP_FILENAME" 2>&1 | tee "$snapcraftLog"; then
      break
    else
      exitCodes=("${PIPESTATUS[@]}")
    fi

    (( exitCodes[1] == 0 )) || exit "${exitCodes[1]}"
    if (( delay == 0 || exitCodes[0] != 1 )) ||
      [[ -d parts && -n "$(find parts -mindepth 1 -print -quit)" ]] ||
      [[ -e "$SNAP_FILENAME" ]] ||
      [[ "$(awk 'NF { last = $0 } END { print last }' "$snapcraftLog")" != 'Issue encountered while processing your request: [429] Too Many Requests.' ]]; then
      exit "${exitCodes[0]}"
    fi

    delay=$((delay + RANDOM % 30))
    echo "Snap Store HTTP 429 before any parts ran; retrying initialization in ${delay}s." >&2
    sleep "$delay"
  done

  if [ ! -s "$SNAP_FILENAME" ]; then
    echo "Snapcraft did not create $SNAP_FILENAME." >&2
    exit 1
  fi
  run_as_root mv "$SNAP_FILENAME" "$SNAP_PATH"
)

if [ ! -s "$SNAP_PATH" ]; then
  echo "Snap package is missing at $SNAP_PATH." >&2
  exit 1
fi
