# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

# Check for active or disabled Code entries, or filter active Code URIs out of a managed file.
vscode_deb822_source() {
	awk -v mode="$1" '
		function has_code_uri(text) { return tolower(text) ~ /(^|[ \t])https:\/\/packages\.microsoft\.com\/repos\/code\/?([ \t]|$)/ }
		function finish(    active, output) {
			active = code && tolower(enabled) !~ /^[ \t]*(no|false|off|0|disable|without)[ \t]*$/
			if (mode == "active" && active) found = 1
			if (mode == "disabled" && !active && (code || commented)) found = 1
			output = active ? filtered : original
			if (mode == "filter" && output != "" && (!active || other)) {
				printf "%s%s", separator, output
				separator = eol
			}
			original = filtered = field = enabled = ""
			code = other = commented = commented_uris = 0
		}
		{
			line = $0
			eol = sub(/\r$/, "", line) ? "\r\n" : "\n"
			if (line == "") { finish(); next }
			if (mode == "filter") original = original $0 "\n"
			if (line ~ /^#/) {
				# A folded URI can have ordinary comments before its continuation.
				sub(/^#+[ \t]*/, "", line)
				if (sub(/^[Uu][Rr][Ii][Ss]:/, "", line)) commented_uris = 1
				else if (line ~ /^[A-Za-z0-9-]+:[ \t]*$/) commented_uris = 0
				if (commented_uris && has_code_uri(line)) commented = 1
				if (mode == "filter") filtered = filtered $0 "\n"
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
			if (mode != "filter") print found ? "yes" : "no"
		}
	' "$2"
}

# Remove active duplicates of an external source and tell postinst whether to write vscode.sources.
vscode_prepare_apt_source() (
	local parts=${1%/} file external=no active disabled tmp write=yes
	local managed="$parts/vscode.sources"
	for file in "$parts"/*.list "$parts"/*.sources "$2"; do
		[[ -f "$file" && "$file" != "$managed" ]] || continue
		if [[ "$file" -ef "$managed" ]]; then
			write=no
		elif [[ "$file" == *.sources ]]; then
			external=$(vscode_deb822_source active "$file") || exit $?
		elif grep -Eiq '^[[:space:]]*deb[[:space:]]+(\[[^]]*\][[:space:]]+)?https://packages\.microsoft\.com/repos/code/?([[:space:]]|$)' "$file"; then
			external=yes
		elif [[ $? != 1 ]]; then
			exit 1
		fi
		[[ "$external" == yes ]] && break
	done

	if [[ "$external" == no ]]; then
		if [[ -f "$managed" ]]; then
			disabled=$(vscode_deb822_source disabled "$managed") || exit $?
			[[ "$disabled" == yes ]] && write=no
		fi
		echo "$write"
		exit 0
	fi

	echo no
	[[ -f "$managed" ]] || exit 0
	active=$(vscode_deb822_source active "$managed") || exit $?
	[[ "$active" == yes ]] || exit 0

	# A customized file may also contain unrelated URIs and disabled stanzas.
	tmp=$(mktemp -- "${managed}.XXXXXXXX") || exit $?
	trap 'rm -f -- "$tmp"' EXIT
	vscode_deb822_source filter "$managed" > "$tmp" || exit $?
	if [[ -s "$tmp" ]]; then
		cp --attributes-only --preserve=mode,ownership -- "$managed" "$tmp" && mv -fT -- "$tmp" "$managed"
	else
		rm -f -- "$managed"
	fi
)
