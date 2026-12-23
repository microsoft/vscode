# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

vscode_install_apt_key() (
	local tmp
	tmp=$(mktemp -- "$1.XXXXXXXX") || exit $?
	trap 'rm -f -- "$tmp"' EXIT
	gpg --dearmor > "$tmp" || exit $?
	if [[ ! -s "$tmp" ]]; then
		echo "gpg produced an empty APT keyring" >&2
		exit 1
	fi
	chmod 644 "$tmp" && mv -fT -- "$tmp" "$1"
)

# Read independent sources first, then rebuild only the managed Code entry.
vscode_configure_apt_source() (
	local parts=${1%/} file tmp change
	local managed="$parts/vscode.sources"
	local -a files=(/dev/null)
	for file in "$parts"/*.list "$parts"/*.sources "$2"; do
		[[ -f "$file" && "$file" != "$managed" ]] || continue
		[[ "$file" -ef "$managed" ]] && exit 0
		files+=("$file")
	done
	[[ -f "$managed" ]] && files+=("$managed")

	tmp=$(mktemp -- "$managed.XXXXXXXX") || exit $?
	trap 'rm -f -- "$tmp"' EXIT
	change=$(awk -v managed="$managed" -v out="$tmp" -v arch="$3" -v defaults="${4:-$3}" -v key="$5" '
		BEGIN { repo = "https://packages.microsoft.com/repos/code" }
		function contains(list, value) {
			gsub(/[ ,\t\n]+/, " ", list)
			return index(" " list " ", " " value " ")
		}
		function is_code(uri) { return tolower(uri) == repo || tolower(uri) == repo "/" }
		function want(a) {
			if (!(a in covered) && !contains(wanted, a)) wanted = wanted " " a
		}
		function keep(text) {
			if (text != "") kept = kept (kept ? "\n" : "") text
		}
		function stanza(    i, n, values, code, other, disabled, active, binary, list) {
			n = split(fields["uris"], values, /[ \t\n]+/)
			for (i = 1; i <= n; i++) {
				if (is_code(values[i])) code = 1
				else if (values[i] != "") other = other " " values[i]
			}
			disabled = tolower(fields["enabled"]) ~ /^[ \t\n]*(no|false|off|0|disable|without)[ \t\n]*$/
			active = code && !disabled && contains(fields["suites"], "stable")
			binary = active && contains(fields["types"], "deb") && contains(fields["components"], "main")
			# Signed-By applies to the entire URI/suite, even for deb-src and other architectures.
			if (active && (!ours || !binary) && fields["signed-by"] != "") key = fields["signed-by"]
			if (active && !ours) external = 1
			if (!binary) {
				if (ours && (disabled && code || !code && commented)) optout = 1
				if (ours) keep(original)
				return
			}
			if (ours) {
				refresh = 1
				if (other != "") keep(before "URIs:" other "\n" after)
				if (!external) return
			}

			list = fields["architectures"] ~ /[^ \t\n]/ ? fields["architectures"] : defaults
			n = split(list " " fields["architectures-add"], values, /[ ,\t\n]+/)
			for (i = 1; i <= n; i++) {
				if (!values[i] || contains(fields["architectures-remove"], values[i])) continue
				if (ours) want(values[i])
				else covered[values[i]] = 1
			}
		}
		function finish() {
			stanza()
			delete fields
			field = original = before = after = ""
			commented = in_uris = saw_uris = 0
		}
		FNR == 1 { finish(); ours = FILENAME == managed }
		{
			line = $0
			sub(/\r$/, "", line)
			if (FILENAME !~ /\.sources$/) {
				sub(/[ \t]*#.*/, "", line)
				if (!sub(/^[ \t]*deb(-src)?[ \t]+/, "", line)) next
				fields["types"] = $1
				if (line ~ /^\[/) {
					n = split(substr(line, 2, index(line, "]") - 2), options, /[ \t]+/)
					for (i = 1; i <= n; i++) {
						if (sub(/^arch=/, "", options[i])) fields["architectures"] = options[i]
						else if (sub(/^arch\+=/, "", options[i])) fields["architectures-add"] = options[i]
						else if (sub(/^arch-=/, "", options[i])) fields["architectures-remove"] = options[i]
						else if (sub(/^signed-by=/, "", options[i])) fields["signed-by"] = options[i]
					}
					sub(/^\[[^]]*\][ \t]+/, "", line)
				}
				split(line, words, /[ \t]+/)
				fields["uris"] = words[1]
				fields["suites"] = words[2]
				fields["components"] = line
				finish()
				next
			}
			if (line == "") { finish(); next }
			if (ours) original = original $0 "\n"
			if (sub(/^#+[ \t]*/, "", line)) {
				# An ordinary comment may precede a commented URI continuation.
				if (sub(/^[Uu][Rr][Ii][Ss]:/, "", line)) in_uris = 1
				else if (line ~ /^[A-Za-z0-9-]+:[ \t]*$/) in_uris = 0
				if (in_uris && (contains(tolower(line), repo) || contains(tolower(line), repo "/"))) commented = 1
			} else {
				# APT uses the last occurrence of a field, including its continuations.
				if (line ~ /^[ \t]/) fields[field] = fields[field] "\n" line
				else {
					field = tolower(substr(line, 1, index(line, ":") - 1))
					sub(/^[^:]*:[ \t]*/, "", line)
					fields[field] = line
				}
				in_uris = field == "uris"
				if (in_uris) { saw_uris = 1; next }
			}
			if (ours) {
				if (saw_uris) after = after $0 "\n"
				else before = before $0 "\n"
			}
		}
		END {
			finish()
			if (optout && !external) exit
			if (!optout) want(arch)
			if (!refresh && !wanted) exit
			if (wanted) {
				keep("### THIS FILE IS AUTOMATICALLY CONFIGURED ###\n" \
					"# You may comment out this entry, but any other modifications may be lost.\n" \
					"Types: deb\nURIs: " repo "\nSuites: stable\nComponents: main\n" \
					"Architectures:" wanted "\nSigned-By: " key "\n")
			}
			printf "%s", kept > out
			print "update"
		}
	' "${files[@]}") || exit $?
	[[ "$change" == update ]] || exit 0
	if [[ ! -s "$tmp" ]]; then
		rm -f -- "$managed"
	else
		if [[ -f "$managed" ]]; then
			cp --attributes-only --preserve=mode,ownership -- "$managed" "$tmp" || exit $?
		else
			chmod 644 "$tmp" || exit $?
		fi
		mv -fT -- "$tmp" "$managed"
	fi
)
