#!/usr/bin/env bash
#
# Launches the Code OSS Agents window with the Sessions list prototypes and a
# mock session catalog, in a dedicated profile that keeps its state between
# launches.
#
#   scripts/session-list-prototypes/launch.sh [--reset] [--user-data-dir <dir>] [-- <extra code.sh args>]
#
#   --reset            Recreate the profile: fresh prototype state, reseeded from mockSessions.json.
#   --user-data-dir    Profile folder. Defaults to ~/.vscode-oss-session-list-prototypes.
#
# The profile's User/mockSessions.json lists the mock sessions; edit it and
# reload the window to change them. COPILOT_HOME points into the profile, so the
# local agent host does not list your real Copilot sessions next to the mocks.

set -e

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/scripts/session-list-prototypes"
USER_DATA_DIR="$HOME/.vscode-oss-session-list-prototypes"
RESET=0
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
	case "$1" in
		--reset) RESET=1; shift ;;
		--user-data-dir) USER_DATA_DIR="$2"; shift 2 ;;
		--) shift; EXTRA_ARGS=("$@"); break ;;
		*) echo "Unknown argument: $1" >&2; exit 1 ;;
	esac
done

if [[ "$RESET" == "1" && -d "$USER_DATA_DIR" ]]; then
	echo "[prototypes] resetting $USER_DATA_DIR" >&2
	rm -rf "$USER_DATA_DIR"
fi

mkdir -p "$USER_DATA_DIR/User" "$USER_DATA_DIR/extensions" "$USER_DATA_DIR/copilot-home"

if [[ ! -f "$USER_DATA_DIR/User/mockSessions.json" ]]; then
	cp "$HERE/mockSessions.json" "$USER_DATA_DIR/User/mockSessions.json"
	echo "[prototypes] wrote $USER_DATA_DIR/User/mockSessions.json" >&2
fi

# Turn on the mock sessions and the prototypes, keeping any setting the profile changed since.
node -e '
const fs = require("fs");
const file = process.argv[1];
const defaults = {
	"sessions.prototype.mockSessions.enabled": true,
	"sessions.prototype.tagsAndViews.enabled": true,
	"sessions.prototype.quietList.enabled": true,
	"sessions.prototype.autoDone.enabled": true,
	"telemetry.telemetryLevel": "off",
	"workbench.tips.enabled": false,
};
let settings = {};
try {
	settings = JSON.parse(fs.readFileSync(file, "utf8") || "{}");
} catch (error) {
	if (fs.existsSync(file)) {
		console.error(`[prototypes] ${file} is not plain JSON; leaving it unchanged.`);
		process.exit(0);
	}
}
const next = { ...defaults, ...settings, "sessions.prototype.mockSessions.enabled": true };
fs.writeFileSync(file, JSON.stringify(next, undefined, "\t") + "\n");
' "$USER_DATA_DIR/User/settings.json"

unset ELECTRON_RUN_AS_NODE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
export COPILOT_HOME="$USER_DATA_DIR/copilot-home"

echo "[prototypes] launching the Agents window with profile $USER_DATA_DIR" >&2
exec "$ROOT/scripts/code.sh" --agents \
	"--user-data-dir=$USER_DATA_DIR" \
	"--extensions-dir=$USER_DATA_DIR/extensions" \
	"${EXTRA_ARGS[@]}"
