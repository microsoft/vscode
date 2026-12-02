#!/usr/bin/env bash
#
# Launches the Code OSS Agents window with the Sessions list prototypes and a
# mock session catalog, in a dedicated profile that keeps its state between
# launches.
#
#   scripts/session-list-prototypes/launch.sh [--reset] [--prototypes <list>] [--user-data-dir <dir>] [-- <extra code.sh args>]
#
#   --reset            Recreate the profile: fresh prototype state, reseeded from mockSessions.json.
#   --prototypes       The prototypes to show, comma-separated: tags (Tags and Views), quiet (Quiet List),
#                      autodone (Auto Done), all, or none. The profile keeps the choice; a new profile
#                      shows tags only.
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
PROTOTYPES=""
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
	case "$1" in
		--reset) RESET=1; shift ;;
		--prototypes)
			[[ -n "${2:-}" ]] || { echo "--prototypes needs a list, such as tags or all" >&2; exit 1; }
			PROTOTYPES="$2"; shift 2 ;;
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

# Turn on the mock sessions and the chosen prototypes, keeping any other setting the profile changed since.
node -e '
const fs = require("fs");
const [file, list] = process.argv.slice(1);
const prototypes = {
	tags: "sessions.prototype.tagsAndViews.enabled",
	quiet: "sessions.prototype.quietList.enabled",
	autodone: "sessions.prototype.autoDone.enabled",
};
const chosen = list === "all" ? Object.keys(prototypes) : list === "none" ? [] : list ? list.split(",").map(name => name.trim().toLowerCase()).filter(Boolean) : undefined;
const unknown = (chosen ?? []).filter(name => !(name in prototypes));
if (unknown.length) {
	console.error(`[prototypes] unknown prototype ${unknown.join(", ")}: use tags, quiet, autodone, all or none.`);
	process.exit(1);
}
// A new profile shows Tags and Views alone, so a demo of it does not mix in the other prototypes.
const defaults = {
	"sessions.prototype.mockSessions.enabled": true,
	[prototypes.tags]: true,
	[prototypes.quiet]: false,
	[prototypes.autodone]: false,
	"telemetry.telemetryLevel": "off",
	"workbench.tips.enabled": false,
};
let settings = {};
try {
	settings = JSON.parse(fs.readFileSync(file, "utf8") || "{}");
} catch (error) {
	if (fs.existsSync(file)) {
		console.error(`[prototypes] ${file} is not plain JSON; leaving it unchanged.`);
		process.exit(chosen ? 1 : 0);
	}
}
const choice = chosen ? Object.fromEntries(Object.entries(prototypes).map(([name, key]) => [key, chosen.includes(name)])) : {};
const next = { ...defaults, ...settings, ...choice, "sessions.prototype.mockSessions.enabled": true };
fs.writeFileSync(file, JSON.stringify(next, undefined, "\t") + "\n");
const shown = Object.entries(prototypes).filter(([, key]) => next[key]).map(([name]) => name);
console.error(`[prototypes] showing ${shown.join(", ") || "no prototype"}`);
' "$USER_DATA_DIR/User/settings.json" "$PROTOTYPES"

unset ELECTRON_RUN_AS_NODE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
export COPILOT_HOME="$USER_DATA_DIR/copilot-home"

echo "[prototypes] launching the Agents window with profile $USER_DATA_DIR" >&2
exec "$ROOT/scripts/code.sh" --agents \
	"--user-data-dir=$USER_DATA_DIR" \
	"--extensions-dir=$USER_DATA_DIR/extensions" \
	"${EXTRA_ARGS[@]}"
