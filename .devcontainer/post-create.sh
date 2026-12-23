#!/bin/bash

# Use the Node.js version pinned by the repository's .nvmrc.
export NVM_DIR="${NVM_DIR:-/usr/local/share/nvm}"
. "$NVM_DIR/nvm.sh" --no-use || exit $?
nvm install || exit $?
nvm alias default "$(nvm current)" || exit $?

# Stop if dependency installation fails instead of attempting to prepare Electron.
set -e
# Install the pnpm version that the `packageManager` field of package.json pins
npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('+')[0].split('@')[1]")"
pnpm install
pnpm run electron
