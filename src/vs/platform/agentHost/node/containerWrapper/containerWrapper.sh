#!/bin/sh
# The VS Code Container Wrapper: a Docker CLI that runs its commands with Apple's container CLI.
# It runs with the Node.js runtime of VSCODE_CONTAINER_WRAPPER_NODE, e.g. VS Code's executable, or else with node on the PATH,
# see containerWrapperLaunch.ts.
WRAPPER_MAIN="$(dirname "$0")/containerWrapperMain.js"
if [ -n "$VSCODE_CONTAINER_WRAPPER_NODE" ]; then
	ELECTRON_RUN_AS_NODE=1 exec "$VSCODE_CONTAINER_WRAPPER_NODE" "$WRAPPER_MAIN" "$@"
fi
exec node "$WRAPPER_MAIN" "$@"
