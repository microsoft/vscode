# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

# Collect active Code architectures or filter covered architectures out of the managed file.
vscode_apt_source() {
	awk -v mode="$1" -v defaults="$3" -v covered="${4-}" '
		function has_code_uri(text) { return tolower(text) ~ /(^|[ \t])https:\/\/packages\.microsoft\.com\/repos\/code\/?([ \t]|$)/ }
		function emit(text) {
			if (text != "") {
				printf "%s%s", separator, text
				separator = eol
			}
		}
		function finish(    active, count, values, i, arch, duplicate, keep) {
			active = code && tolower(enabled) !~ /^[ \t]*(no|false|off|0|disable|without)[ \t]*$/
			if (mode == "disabled" && !active && (code || commented)) found = 1
			if (active && mode != "disabled") {
				count = split((architectures ~ /[^ \t]/ ? architectures : defaults) " " added, values, /[ ,\t\n]+/)
				gsub(/[ ,\t]+/, " ", removed)
				for (i = 1; i <= count; i++) {
					arch = values[i]
					if (!arch || index(" " removed " ", " " arch " ") || index(keep " ", " " arch " ")) continue
					if (mode == "architectures") printf "%s ", arch
					else if (index(covered, " " arch " ")) duplicate = 1
					else keep = keep " " arch
				}
			}
			if (mode == "filter") {
				if (!duplicate) emit(original)
				else {
					# Only narrow the Code URI, not the other feeds in the same stanza.
					if (other) emit(filtered)
					if (keep != "") emit(code_only "Architectures:" keep eol)
				}
			}
			original = filtered = code_only = field = enabled = architectures = added = removed = ""
			code = other = commented = commented_uris = 0
		}
		{
			line = $0
			eol = sub(/\r$/, "", line) ? "\r\n" : "\n"
			if (FILENAME !~ /\.sources$/) {
				if (!sub(/^[ \t]*[Dd][Ee][Bb][ \t]+/, "", line)) next
				if (line ~ /^\[/) {
					n = split(substr(line, 2, index(line, "]") - 2), options, /[ \t]+/)
					for (i = 1; i <= n; i++) {
						if (sub(/^arch=/, "", options[i])) architectures = options[i]
						else if (sub(/^arch\+=/, "", options[i])) added = options[i]
						else if (sub(/^arch-=/, "", options[i])) removed = options[i]
					}
					sub(/^\[[^]]*\][ \t]+/, "", line)
				}
				sub(/[ \t].*$/, "", line)
				code = has_code_uri(line)
				finish()
				next
			}
			if (line == "") { finish(); next }
			if (mode == "filter") original = original $0 "\n"
			if (line ~ /^#/) {
				# A folded URI can have ordinary comments before its continuation.
				sub(/^#+[ \t]*/, "", line)
				if (sub(/^[Uu][Rr][Ii][Ss]:/, "", line)) commented_uris = 1
				else if (line ~ /^[A-Za-z0-9-]+:[ \t]*$/) commented_uris = 0
				if (commented_uris && has_code_uri(line)) commented = 1
				if (mode == "filter") {
					filtered = filtered $0 "\n"
					code_only = code_only $0 "\n"
				}
				next
			}

			# APT uses the last occurrence of a field, including its continuations.
			header = line !~ /^[ \t]/
			if (header) {
				colon = index(line, ":")
				field = tolower(substr(line, 1, colon - 1))
				line = substr(line, colon + 1)
				if (field == "uris") code = other = 0
			}
			commented_uris = field == "uris"
			if (field == "enabled") enabled = header ? line : enabled " " line
			if (field == "architectures") architectures = header ? line : architectures " " line
			if (field == "architectures-add") added = header ? line : added " " line
			if (field == "architectures-remove") removed = header ? line : removed " " line
			if (mode == "filter") {
				if (field == "uris" && header) code_only = code_only "URIs: https://packages.microsoft.com/repos/code" eol
				else if (field != "uris" && field !~ /^architectures(-add|-remove)?$/) code_only = code_only $0 "\n"
			}
			if (field != "uris" || !has_code_uri(line)) {
				if (field == "uris" && line ~ /[^ \t]/) other = 1
				if (mode == "filter") filtered = filtered $0 "\n"
				next
			}

			code = 1
			if (mode != "filter") next
			n = split(line, values, /[ \t]+/)
			remaining = ""
			for (i = 1; i <= n; i++) {
				if (values[i] != "" && !has_code_uri(values[i])) remaining = remaining " " values[i]
			}
			if (remaining != "") other = 1
			if (header || remaining != "") {
				filtered = filtered (header ? substr($0, 1, colon) : "") remaining eol
			}
		}
		END {
			finish()
			if (mode == "disabled") print found ? "yes" : "no"
		}
	' "$2"
}

# Refresh the generated source (yes), preserve it (no), or add a missing architecture alongside existing entries (append).
vscode_prepare_apt_source() (
	local parts=${1%/} arch=$3 defaults=${4:-$3} file external=" " arches disabled tmp write=yes filter=no current
	local -a managed_arches
	local managed="$parts/vscode.sources"
	for file in "$parts"/*.list "$parts"/*.sources "$2"; do
		[[ -f "$file" && "$file" != "$managed" ]] || continue
		if [[ "$file" -ef "$managed" ]]; then
			write=no
		else
			arches=$(vscode_apt_source architectures "$file" "$defaults") || exit $?
			external+="$arches"
			# Refreshing also removes vscode.list, which may still supply a different architecture.
			[[ "$file" == "$parts/vscode.list" && -n "$arches" && "$write" == yes ]] && write=append
		fi
	done

	[[ "$external" == *" $arch "* ]] && write=no
	if [[ -f "$managed" && "$write" != no ]]; then
		disabled=$(vscode_apt_source disabled "$managed" "$defaults") || exit $?
		[[ "$disabled" == yes ]] && write=no
	fi

	if [[ -f "$managed" && "$external" != " " ]]; then
		arches=$(vscode_apt_source architectures "$managed" "$defaults") || exit $?
		read -r -a managed_arches <<< "$arches"
		for current in "${managed_arches[@]}"; do
			[[ "$external" == *" $current "* ]] && filter=yes
			[[ "$current" != "$arch" && "$write" == yes ]] && write=append
		done
		[[ "$write" == append && " $arches" == *" $arch "* ]] && write=no
	fi
	echo "$write"
	[[ "$filter" == yes ]] || exit 0

	tmp=$(mktemp -- "${managed}.XXXXXXXX") || exit $?
	trap 'rm -f -- "$tmp"' EXIT
	vscode_apt_source filter "$managed" "$defaults" "$external" > "$tmp" || exit $?
	if [[ -s "$tmp" ]]; then
		cp --attributes-only --preserve=mode,ownership -- "$managed" "$tmp" && mv -fT -- "$tmp" "$managed"
	else
		rm -f -- "$managed"
	fi
)
