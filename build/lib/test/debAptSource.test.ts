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
	const key = '/usr/share/keyrings/microsoft.gpg';
	const externalKey = '/usr/share/keyrings/external.gpg';
	const generated = (architectures: string, signedBy = key) => `### THIS FILE IS AUTOMATICALLY CONFIGURED ###
# You may comment out this entry, but any other modifications may be lost.
${code}Architectures: ${architectures}
Signed-By: ${signedBy}
`;
	const other = code.replace(repo, 'https://example.org/debian');
	const commented = code.replace(/^(.+)$/gm, '# $1');
	const foldedComment = code.replace(repo, `\n\t${repo}/`).replace(/^(.+)$/gm, '# $1');

	function fixture(t: TestContext) {
		const root = mkdtempSync(join(tmpdir(), 'vscode-apt-source-'));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const parts = join(root, 'sources.list.d');
		const main = join(root, 'sources.list');
		mkdirSync(parts);
		const managed = join(parts, 'vscode.sources');
		const configure = (arch = 'amd64', defaults = arch) => {
			const result = spawnSync('bash', ['-c', 'source "$0" && vscode_configure_apt_source "$@"', helper, `${parts}/`, main, arch, defaults, key], { encoding: 'utf8' });
			assert.ifError(result.error);
			assert.strictEqual(result.status, 0, result.stderr);
			return existsSync(managed) ? readFileSync(managed, 'utf8') : undefined;
		};
		return { parts, main, managed, configure };
	}

	for (const [label, file, contents, skipRegistration] of [
		['refresh an active managed source despite an unrelated disabled stanza', 'vscode.sources', `${other}Enabled: no\n\n${code}`, false],
		['preserve a commented managed source', 'vscode.sources', commented, true],
		['preserve a commented managed source with a folded URI', 'vscode.sources', foldedComment, true],
		['preserve a folded opt-out across an ordinary comment', 'vscode.sources', foldedComment.replace('# URIs:', '# URIs:\n# Repository URL follows'), true],
		['preserve a commented continuation in a live URIs field', 'vscode.sources', other.replace('Suites:', `#   ${repo}\nSuites:`), true],
		['do not attribute a commented continuation of another field to URIs', 'vscode.sources', `# URIs:\n#   https://example.org/debian\n# Other:\n#   ${repo}\n`, false],
		['preserve a disabled managed stanza with Enabled before URIs', 'vscode.sources', `Enabled: no\n${code}`, true],
		['ignore commented external entries', 'admin.sources', commented, false],
		['ignore source-only repositories for binary coverage', 'admin.sources', code.replace('Types: deb', 'Types: deb-src'), false],
		['recognize a binary type on a continuation line', 'admin.sources', code.replace('Types: deb', 'Types: deb-src\n deb'), true],
		['ignore a disabled external Code stanza alongside another active feed', 'admin.sources', `${code}Enabled: no\n\n${other}`, false],
		['use the last Enabled field as APT does', 'admin.sources', `${code}Enabled: no\nEnabled: yes\n`, true],
		['evaluate the complete folded Enabled value', 'admin.sources', `${code}Enabled: yes\n no\n`, true],
		['ignore a superseded external URIs field', 'admin.sources', `URIs: ${repo}\n${other}`, false],
		['detect a folded external Code URI independently of a disabled stanza', 'admin.sources', `${other}Enabled: no\n\n${other.replace('example.org/debian', `example.org/debian\n ${repo}/`)}`, true],
		['detect an active classic entry in the main sources list', 'sources.list', `deb [arch=amd64 signed-by=/key] ${repo} stable main`, true],
		['ignore an external source restricted to a different architecture', 'admin.sources', `${code}Architectures: arm64\n`, false],
		['detect a matching architecture in a folded field', 'admin.sources', `${code}Architectures: arm64\n amd64\n`, true],
		['respect a removed architecture', 'admin.sources', `${code}Architectures-Remove: amd64\n`, false],
		['ignore a classic entry restricted to different architectures', 'admin.list', `deb [arch=armhf,arm64] ${repo} stable main`, false],
		['detect the package architecture in a classic list', 'admin.list', `deb [arch=arm64,amd64] ${repo} stable main`, true],
		['ignore a classic source that only mentions Code in a comment', 'admin.list', `deb https://example.org/debian stable main # ${repo}`, false],
	] as const) {
		test(label, t => {
			const { parts, main, managed, configure } = fixture(t);
			const source = file === 'sources.list' ? main : join(parts, file);
			writeFileSync(source, contents);
			const result = configure();
			if (skipRegistration) {
				assert.strictEqual(result, source === managed ? contents : undefined);
			} else {
				assert.ok(result?.endsWith(generated('amd64')));
			}
		});
	}

	for (const [label, name, entry, initial, expected] of [
		['retain binary updates beside a source-only entry', 'admin.sources', generated('amd64', externalKey).replace('Types: deb', 'Types: deb-src'), 'amd64', 'amd64'],
		['use the external key when adding a missing architecture', 'admin.sources', generated('arm64', externalKey), undefined, 'amd64'],
		['use the classic entry key when refreshing a disjoint architecture', 'admin.list', `deb [signed-by=${externalKey} arch=armhf,arm64] ${repo} stable main\n`, 'amd64', 'amd64'],
		['use the external key for remaining managed architectures', 'admin.sources', generated('amd64', externalKey), 'amd64 arm64', 'arm64'],
	] as const) {
		test(label, t => {
			const { parts, managed, configure } = fixture(t);
			const external = join(parts, name);
			writeFileSync(external, entry);
			if (initial) {
				writeFileSync(managed, generated(initial));
			}
			assert.deepStrictEqual([configure(), readFileSync(external, 'utf8')], [generated(expected, externalKey), entry]);
		});
	}

	test('remove only covered managed architectures across multiple external sources', t => {
		const { parts, managed, main, configure } = fixture(t);
		writeFileSync(managed, `${code}Architectures: amd64 arm64 armhf\n\n${other}`);
		writeFileSync(main, `deb [arch=amd64] ${repo} stable main\n`);
		writeFileSync(join(parts, 'admin.sources'), `${code}Architectures: arm64\n`);
		assert.strictEqual(configure('arm64'), `${other}\n${generated('armhf')}`);
	});

	test('keep other feeds on all configured architectures when splitting a mixed stanza', t => {
		const { managed, main, configure } = fixture(t);
		writeFileSync(managed, other.replace('Suites:', ` ${repo}\nSuites:`));
		writeFileSync(main, `deb [arch=amd64] ${repo} stable main\n`);
		assert.strictEqual(configure('amd64', 'amd64\narm64'), `${other}\n${generated('arm64')}`);
	});

	test('append a missing architecture without replacing uncovered managed or legacy sources', t => {
		const { parts, managed, configure } = fixture(t);
		const legacy = join(parts, 'vscode.list');
		const armhf = `deb [arch=armhf] ${repo} stable main\n`;
		writeFileSync(managed, generated('arm64'));
		writeFileSync(legacy, armhf);
		assert.deepStrictEqual([configure(), readFileSync(legacy, 'utf8')], [generated('arm64 amd64'), armhf]);
	});

	const differentKey = code + `Signed-By: ${externalKey}\n`;
	for (const [label, managed, result] of [
		['remove only the active managed duplicate', code, undefined],
		['keep a disabled managed entry beside an active external entry', foldedComment, foldedComment],
		['leave a file containing only another feed untouched', other, other],
		['keep other and disabled stanzas when removing an active duplicate', `${code}\n${other}\n${foldedComment}`, `${other}\n${foldedComment}`],
		['remove only the duplicate URI in a multi-URI stanza', code.replace(repo, `https://example.org/debian\n ${repo}/`), other],
		['drop a duplicate final stanza without leaving an empty URI field', `${other}\nURIs: https://example.org/old\n${code}`, other],
	] as const) {
		test(label, t => {
			const { parts, managed: file, configure } = fixture(t);
			const external = join(parts, 'admin.sources');
			writeFileSync(file, managed);
			writeFileSync(external, differentKey);
			assert.deepStrictEqual([configure(), readFileSync(external, 'utf8')], [result, differentKey]);
		});
	}

	test('a second name for the managed file is not an independent external source', t => {
		const { parts, managed, configure } = fixture(t);
		writeFileSync(managed, code);
		symlinkSync(managed, join(parts, 'admin.sources'));
		assert.strictEqual(configure(), code);
	});

	test('refresh an empty or stale key but keep the installed key on failed or empty dearmor output', t => {
		const { parts } = fixture(t);
		const path = join(parts, 'microsoft.gpg');
		writeFileSync(path, '');
		const refresh = (input: string, status = 0) => {
			const result = spawnSync('bash', ['-c', `
				source "$0" || exit $?
				status=$2
				gpg() { cat; return "$status"; }
				vscode_install_apt_key "$1"
			`, helper, path, String(status)], { input, encoding: 'utf8' });
			assert.ifError(result.error);
			return [result.status, readFileSync(path, 'utf8')];
		};
		assert.deepStrictEqual([refresh('first'), refresh('second'), refresh('partial', 1), refresh('')], [
			[0, 'first'], [0, 'second'], [1, 'second'], [1, 'second']
		]);
	});
});
