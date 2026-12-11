# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

# Read the state of Code entries, or omit their active URIs when an external source takes precedence.
vscode_deb822_source() {
	awk -v mode="$1" '
		function code_uri(uri) { return tolower(uri) ~ /^https:\/\/packages\.microsoft\.com\/repos\/code\/?$/ }
		function finish(separator,    output) {
			if (has_code && !disabled) active = 1
			else if (has_code || commented_code) inactive = 1
			if (mode == "filter") {
				output = (!has_code || disabled) ? original : (has_other ? filtered : "")
				if (original != "") kept_stanza = (output != "")
				if (kept_stanza) printf "%s%s", output, separator
			}
			original = filtered = field = ""
			has_code = has_other = commented_code = commented_uris = disabled = 0
		}
		{
			line = $0
			sub(/\r$/, "", line)
			if (line == "") { finish($0 "\n"); next }
			replacement = $0 "\n"
			if (line ~ /^#/) {
				sub(/^#+/, "", line)
				if (sub(/^[ \t]*[Uu][Rr][Ii][Ss]:/, "", line)) commented_uris = 1
				else if (line !~ /^[ \t]+[A-Za-z][A-Za-z0-9+.-]*:\//) commented_uris = 0
				if (commented_uris) {
					n = split(line, values, /[ \t]+/)
					for (i = 1; i <= n; i++) if (code_uri(values[i])) commented_code = 1
				}
			} else {
				commented_uris = 0
				header = line !~ /^[ \t]/
				if (header) {
					colon = index(line, ":")
					field = tolower(substr(line, 1, colon - 1))
					line = substr(line, colon + 1)
				}
				if (field == "enabled" && tolower(line) ~ /^[ \t]*(no|false|off|0|disable|without)[ \t]*$/) disabled = 1
				if (field == "uris") {
					n = split(line, values, /[ \t]+/)
					remaining = ""
					remove_uri = 0
					for (i = 1; i <= n; i++) {
						if (code_uri(values[i])) has_code = remove_uri = 1
						else if (values[i] != "") { has_other = 1; remaining = remaining " " values[i] }
					}
					if (remove_uri) {
						replacement = (header ? substr($0, 1, colon) : "") remaining
						if (replacement != "") replacement = replacement ($0 ~ /\r$/ ? "\r\n" : "\n")
					}
				}
			}
			if (mode == "filter") { original = original $0 "\n"; filtered = filtered replacement }
		}
		END {
			finish("")
			if (mode == "state") print (active ? (inactive ? "active+disabled" : "active") : (inactive ? "disabled" : "absent"))
		}
	' "$2"
}

# Report whether postinst should write the managed file, keep it, or remove its active duplicates.
vscode_apt_source_action() {
	local source_parts=${1%/} sources_list=$2 file state status managed_state=absent external=no alias=no
	local managed="$source_parts/vscode.sources"
	if [ -f "$managed" ]; then
		managed_state=$(vscode_deb822_source state "$managed") || return $?
	fi
	for file in "$source_parts"/*.list "$source_parts"/*.sources "$sources_list"; do
		[[ -f "$file" && "$file" != "$managed" ]] || continue
		if [[ "$file" -ef "$managed" ]]; then
			alias=yes
			continue
		fi
		if [[ "$file" == *.sources ]]; then
			state=$(vscode_deb822_source state "$file") || return $?
			[[ "$state" == active* ]] || continue
		else
			grep -Eiq '^[[:space:]]*deb[[:space:]]+(\[[^]]*\][[:space:]]+)?https://packages\.microsoft\.com/repos/code/?([[:space:]]|$)' "$file" || {
				status=$?
				[ "$status" -eq 1 ] && continue
				return "$status"
			}
		fi
		external=yes
		break
	done
	if [[ "$external" == yes && "$managed_state" == active* ]]; then
		echo deduplicate
	elif [[ "$external" == yes || "$alias" == yes || "$managed_state" == *disabled ]]; then
		echo keep
	else
		echo write
	fi
}

vscode_remove_duplicate_apt_source() (
	local managed=$1 tmp
	tmp=$(mktemp -- "${managed}.XXXXXXXX") || exit $?
	trap 'rm -f -- "$tmp"' EXIT
	vscode_deb822_source filter "$managed" > "$tmp" || exit $?
	if [ -s "$tmp" ]; then
		# A customized managed file can also contain unrelated or disabled sources.
		cp --attributes-only --preserve=mode,ownership -- "$managed" "$tmp" && mv -fT -- "$tmp" "$managed"
	else
		rm -f -- "$managed"
	fi
)
