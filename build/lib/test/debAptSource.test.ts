/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

suite('Debian APT source registration', { skip: process.platform !== 'linux' }, () => {
	const helper = fileURLToPath(new URL('../../../resources/linux/debian/apt-source.sh', import.meta.url));
	const repo = 'https://packages.microsoft.com/repos/code';
	const code = `Types: deb\nURIs: ${repo}\nSuites: stable\nComponents: main\n`;
	const other = code.replace(repo, 'https://example.org/debian');
	const commented = code.replace(/^(.+)$/gm, '# $1');
	const foldedComment = code.replace(repo, `\n\t${repo}/`).replace(/^(.+)$/gm, '# $1');

	function fixture(t: TestContext) {
		const root = mkdtempSync(join(tmpdir(), 'vscode-apt-source-'));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const parts = join(root, 'sources.list.d');
		const main = join(root, 'sources.list');
		mkdirSync(parts);
		const action = () => {
			const result = spawnSync('bash', ['-c', `
				source "$0" || exit $?
				action=$(vscode_apt_source_action "$1" "$2") || exit $?
				if [ "$action" = deduplicate ]; then vscode_remove_duplicate_apt_source "$1/vscode.sources" || exit $?; fi
				printf '%s' "$action"
			`, helper, `${parts}/`, main], { encoding: 'utf8' });
			assert.ifError(result.error);
			assert.strictEqual(result.status, 0, result.stderr);
			return result.stdout;
		};
		return { parts, main, action };
	}

	for (const [label, file, contents, preserve] of [
		['refresh an active managed source despite an unrelated disabled stanza', 'vscode.sources', `${other}Enabled: no\n\n${code}`, false],
		['preserve a commented managed source', 'vscode.sources', commented, true],
		['preserve a commented managed source with a folded URI', 'vscode.sources', foldedComment, true],
		['do not attribute a commented continuation of another field to URIs', 'vscode.sources', `# URIs:\n#   https://example.org/debian\n# Other:\n#   ${repo}\n`, false],
		['preserve a disabled managed stanza with Enabled before URIs', 'vscode.sources', `Enabled: no\n${code}`, true],
		['ignore commented external entries', 'admin.sources', commented, false],
		['ignore a disabled external Code stanza alongside another active feed', 'admin.sources', `${code}Enabled: no\n\n${other}`, false],
		['detect a folded external Code URI independently of a disabled stanza', 'admin.sources', `${other}Enabled: no\n\n${other.replace('example.org/debian', `example.org/debian\n ${repo}/`)}`, true],
		['detect an active classic entry in the main sources list', 'sources.list', `deb [arch=amd64 signed-by=/key] ${repo} stable main`, true],
		['ignore a classic source that only mentions Code in a comment', 'admin.list', `deb https://example.org/debian stable main # ${repo}`, false],
	] as const) {
		test(label, t => {
			const { parts, main, action } = fixture(t);
			writeFileSync(file === 'sources.list' ? main : join(parts, file), contents);
			assert.strictEqual(action(), preserve ? 'keep' : 'write');
		});
	}

	const differentKey = code + 'Signed-By: /usr/share/keyrings/external.gpg\n';
	for (const [label, managed, expectedAction, result] of [
		['remove only the active managed duplicate', code, 'deduplicate', undefined],
		['keep a disabled managed entry beside an active external entry', foldedComment, 'keep', foldedComment],
		['leave a file containing only another feed untouched', other, 'keep', other],
		['keep other and disabled stanzas when removing an active duplicate', `${code}\n${other}\n${foldedComment}`, 'deduplicate', `${other}\n${foldedComment}`],
		['remove only the duplicate URI in a multi-URI stanza', code.replace(repo, `https://example.org/debian\n ${repo}/`), 'deduplicate', other],
	] as const) {
		test(label, t => {
			const { parts, action } = fixture(t);
			const file = join(parts, 'vscode.sources');
			const external = join(parts, 'admin.sources');
			writeFileSync(file, managed);
			writeFileSync(external, differentKey);
			assert.deepStrictEqual([action(), existsSync(file) ? readFileSync(file, 'utf8') : undefined, readFileSync(external, 'utf8')], [expectedAction, result, differentKey]);
		});
	}

	test('a second name for the managed file is not an independent external source', t => {
		const { parts, action } = fixture(t);
		const managed = join(parts, 'vscode.sources');
		writeFileSync(managed, code);
		symlinkSync(managed, join(parts, 'admin.sources'));
		assert.strictEqual(action(), 'keep');
	});
});
