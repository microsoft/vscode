# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

# Preserve a disabled Code entry in the managed file, or an active Code entry elsewhere.
vscode_should_preserve_apt_source() {
	local source_parts=${1%/} sources_list=$2 file status
	for file in "$source_parts"/*.list "$source_parts"/*.sources "$sources_list"; do
		[ -f "$file" ] || continue

		if [[ "$file" == *.sources ]]; then
			awk -v managed="$source_parts/vscode.sources" '
				function code_uri(value) {
					return value ~ /(^|[[:space:]])https:\/\/packages\.microsoft\.com\/repos\/code\/?([[:space:]]|$)/
				}
				function preserve_stanza() {
					if (FILENAME == managed) return has_uri ? disabled : commented_uri
					return has_uri && !disabled
				}
				{ sub(/\r$/, ""); line = tolower($0) }
				/^$/ {
					if (preserve_stanza()) found = 1
					has_uri = commented_uri = disabled = 0
					field = ""
					next
				}
				/^#/ {
					if (sub(/^#[#[:blank:]]*uris:/, "", line) && code_uri(line)) commented_uri = 1
					next
				}
				/^[^[:blank:]]/ {
					field = line
					sub(/:.*/, "", field)
					sub(/^[^:]*:/, "", line)
				}
				field == "uris" && code_uri(line) { has_uri = 1 }
				field == "enabled" && line ~ /^[[:blank:]]*(no|false|off|0|disable|without)[[:blank:]]*$/ { disabled = 1 }
				END { exit !(found || preserve_stanza()) }
			' "$file"
		else
			grep -Eiq '^[[:space:]]*deb[[:space:]]+(\[[^]]*\][[:space:]]+)?https://packages\.microsoft\.com/repos/code/?([[:space:]]|$)' "$file"
		fi
		status=$?
		case "$status" in
			0) return 0 ;;
			1) ;;
			*) exit "$status" ;;
		esac
	done
	return 1
}
