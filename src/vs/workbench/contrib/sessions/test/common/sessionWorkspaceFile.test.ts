/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { parse as parseJson, ParseError } from '../../../../../base/common/json.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SessionWorkspaceFile } from '../../common/sessionWorkspaceFile.js';
import { localDrive, localFile, pathOf } from './sessionWorkspaceTestPaths.js';

suite('SessionWorkspaceFile', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const file = localFile('/work/platform.code-workspace');
	const workspaceFile = new SessionWorkspaceFile(extUri);

	function parse(content: string, remoteAuthority?: string) {
		const parsed = workspaceFile.parse(content, file, { remoteAuthority });
		return { ...parsed, folders: parsed.folders.map(pathOf) };
	}

	test('reads the name, icon and color, naming a file without a name after its file and skipping invalid folders', () => {
		assert.deepStrictEqual({
			named: parse('{ "name": " Platform ", "icon": "rocket", "color": "#00AA00", "folders": [{ "path": "vscode" }, { "uri": "file:///work/docs" }] }'),
			unnamed: parse('{ "name": " ", "icon": 1, "folders": [{ "path": "/abs" }, { "nope": true }, "x"] }'),
		}, {
			named: { name: 'Platform', icon: 'rocket', color: '#00AA00', folders: ['/work/vscode', '/work/docs'], hasErrors: false },
			unnamed: { name: 'platform', folders: ['/abs'], hasErrors: true },
		});
	});

	test('rejects content that is not a workspace file', () => {
		assert.throws(() => workspaceFile.parse('{ "folders": ', file), /is not a valid workspace file/);
		assert.throws(() => workspaceFile.parse('{ "name": "x" }', file), /is not a valid workspace file/);
		assert.throws(() => workspaceFile.parse('{ "folders": [{ "uri": "no scheme" }] }', file), /is not a valid workspace file/);
	});

	test('skips folder paths in a local file of a remote workspace, which are paths on the remote and not on this computer', () => {
		assert.deepStrictEqual({
			stored: parse('{ "remoteAuthority": "ssh-remote+box", "folders": [{ "path": "/home/me/vscode" }, { "uri": "vscode-remote://ssh-remote+box/home/me/docs" }] }'),
			recent: parse('{ "folders": [{ "path": "/home/me/vscode" }] }', 'wsl+Ubuntu'),
		}, {
			stored: { name: 'platform', folders: ['/home/me/docs'], hasErrors: true },
			recent: { name: 'platform', folders: [], hasErrors: true },
		});
	});

	test('never writes content that is not a workspace file', () => {
		assert.throws(() => workspaceFile.stringify(file, { icon: 'rocket' }, { existing: '{ "folders": ' }), /is not a valid workspace file/);
		assert.throws(() => workspaceFile.stringify(file, { name: 'Platform' }), /is not a valid workspace file/);
	});

	test('writes the icon and color as properties of a workspace file, keeping its comments and the rest of it, and removes them again', () => {
		const content = '{\n\t// my workspace\n\t"folders": [{ "path": "vscode" }],\n\t"settings": {\n\t\t"a": 1 // one\n\t}\n}\n';

		const written = workspaceFile.stringify(file, { icon: 'rocket', color: 'charts.blue' }, { existing: content });
		const removed = workspaceFile.stringify(file, { icon: null, color: null }, { existing: written });

		assert.deepStrictEqual({ written, removed }, {
			written: '{\n\t// my workspace\n\t"folders": [{ "path": "vscode" }],\n\t"settings": {\n\t\t"a": 1 // one\n\t},\n\t"icon": "rocket",\n\t"color": "charts.blue"\n}\n',
			removed: content,
		});
	});

	test('writes a new workspace file with folders relative to it, or absolute when asked', () => {
		const folders = [localFile('/work/vscode'), localFile('/other/docs')];

		assert.deepStrictEqual({
			relative: JSON.parse(workspaceFile.stringify(file, { name: 'Platform', folders })),
			absolute: JSON.parse(workspaceFile.stringify(file, { folders }, { forceAbsolute: true })),
		}, {
			relative: { folders: [{ path: 'vscode' }, { path: '../other/docs' }], name: 'Platform' },
			absolute: { folders: [{ path: `${localDrive}/work/vscode` }, { path: `${localDrive}/other/docs` }] },
		});
	});

	test('changing the folders keeps the folder entries that are not read, and writes folders as URIs in a local file of a remote workspace', () => {
		const content = '{ "remoteAuthority": "ssh-remote+box", "folders": [{ "path": "/home/me/vscode" }, { "uri": "vscode-remote://ssh-remote+box/home/me/docs" }, { "nope": true }] }';

		const written = workspaceFile.stringify(file, { folders: [URI.parse('vscode-remote://ssh-remote+box/home/me/chat'), URI.file('/work/vscode')] }, { existing: content });
		const recent = workspaceFile.stringify(file, { folders: [URI.file('/work/docs')] }, { existing: '{ "folders": [{ "path": "/home/me/vscode" }] }', remoteAuthority: 'wsl+Ubuntu' });

		assert.deepStrictEqual({ written: JSON.parse(written).folders, recent: JSON.parse(recent).folders }, {
			written: [{ uri: 'vscode-remote://ssh-remote+box/home/me/chat' }, { uri: 'file:///work/vscode' }, { path: '/home/me/vscode' }, { nope: true }],
			recent: [{ uri: 'file:///work/docs' }, { path: '/home/me/vscode' }],
		});
	});

	test('changing the folders keeps the names given to them, which workspace folder variables refer to', () => {
		const local = workspaceFile.stringify(file, { folders: [localFile('/work/vscode-docs'), localFile('/work/vscode'), localFile('/work/chat')] }, {
			existing: '{ "folders": [{ "path": "vscode", "name": "Code" }, { "path": "vscode-docs", "name": "Docs" }] }',
		});
		const remote = workspaceFile.stringify(file, { folders: [URI.parse('vscode-remote://ssh-remote+box/home/me/chat'), URI.parse('vscode-remote://ssh-remote+box/home/me/docs')] }, {
			existing: '{ "remoteAuthority": "ssh-remote+box", "folders": [{ "uri": "vscode-remote://ssh-remote+box/home/me/docs", "name": "Docs" }] }',
		});

		assert.deepStrictEqual({ local: JSON.parse(local).folders, remote: JSON.parse(remote).folders }, {
			local: [{ name: 'Docs', path: 'vscode-docs' }, { name: 'Code', path: 'vscode' }, { path: 'chat' }],
			remote: [{ uri: 'vscode-remote://ssh-remote+box/home/me/chat' }, { name: 'Docs', uri: 'vscode-remote://ssh-remote+box/home/me/docs' }],
		});
	});

	test('rejects malformed JSON, non-object roots, non-array folders, and empty folder URIs', () => {
		const invalidInputs = [
			'',
			'not json',
			'{ "folders": [}',
			'[]',
			'"workspace"',
			'42',
			'null',
			'true',
			'{ "folders": "vscode" }',
			'{ "folders": {} }',
			'{ "folders": null }',
			'{ "folders": [{ "uri": "" }] }',
		];

		const rejected = invalidInputs.map(input => {
			try {
				workspaceFile.parse(input, file);
				return false;
			} catch (error) {
				return error instanceof Error && /is not a valid workspace file/.test(error.message);
			}
		});

		assert.deepStrictEqual(rejected, invalidInputs.map(() => true));
	});

	test('skips folder entries with non-string paths, URIs, or names and omits empty paths', () => {
		assert.deepStrictEqual({
			invalidEntries: parse(JSON.stringify({
				folders: [
					{ path: 'vscode' },
					{ path: 123 },
					{ uri: 456 },
					{ path: 'bad-name', name: 42 },
					{ uri: localFile('/work/bad-uri-name').toString(true), name: true },
					null,
					42,
					{},
					{ uri: localFile('/work/docs').toString(true) },
				],
			})),
			emptyPath: parse('{ "folders": [{ "path": "" }] }'),
		}, {
			invalidEntries: { name: 'platform', folders: ['/work/vscode', '/work/docs'], hasErrors: true },
			emptyPath: { name: 'platform', folders: [], hasErrors: false },
		});
	});

	test('ignores non-string or blank metadata values, trims valid ones, and derives basenames with or without the suffix', () => {
		assert.deepStrictEqual({
			nonStrings: parse(JSON.stringify({ name: 123, icon: { id: 'rocket' }, color: ['blue'], folders: [] })),
			booleansAndNull: parse(JSON.stringify({ name: null, icon: true, color: null, folders: [] })),
			blankStrings: parse(JSON.stringify({ name: '', icon: '', color: '   \t ', folders: [] })),
			trimmed: parse(JSON.stringify({ name: '  Platform  ', icon: '  rocket  ', color: '  charts.blue  ', folders: [] })),
			basenames: [
				workspaceFile.getBasename(localFile('/work/platform.code-workspace')),
				workspaceFile.getBasename(localFile('/work/custom.json')),
				workspaceFile.getBasename(localFile('/work/platform.code-workspace.code-workspace')),
			],
		}, {
			nonStrings: { name: 'platform', folders: [], hasErrors: false },
			booleansAndNull: { name: 'platform', folders: [], hasErrors: false },
			blankStrings: { name: 'platform', folders: [], hasErrors: false },
			trimmed: { name: 'Platform', icon: 'rocket', color: 'charts.blue', folders: [], hasErrors: false },
			basenames: ['platform', 'custom.json', 'platform.code-workspace'],
		});
	});

	test('deduplicates equivalent folder entries on read and preserves the first name on edit', () => {
		const existing = JSON.stringify({
			folders: [
				{ path: 'vscode', name: 'First' },
				{ path: './vscode', name: 'Second' },
				{ path: 'vscode/' },
				{ uri: localFile('/work/vscode').toString(true) },
				{ path: 'docs' },
			],
		});

		const read = parse(existing);
		const edited = workspaceFile.stringify(file, { folders: [localFile('/work/vscode'), localFile('/work/docs')] }, { existing });
		const roundTripped = parse(workspaceFile.stringify(file, { folders: [localFile('/work/vscode'), localFile('/work/vscode'), localFile('/work/docs')] }));

		assert.deepStrictEqual({ read, editedFolders: JSON.parse(edited).folders, roundTripped }, {
			read: { name: 'platform', folders: ['/work/vscode', '/work/docs'], hasErrors: false },
			editedFolders: [{ name: 'First', path: 'vscode' }, { path: 'docs' }],
			roundTripped: { name: 'platform', folders: ['/work/vscode', '/work/docs'], hasErrors: false },
		});
	});

	test('sanitizes workspace names into valid file names and falls back for blank, reserved, or overlong names', () => {
		const maxValid = 'a'.repeat(240);
		const tooLong = 'a'.repeat(241);

		assert.deepStrictEqual({
			invalidChars: workspaceFile.toFileName('a\\b/c:d*e?f"g<h>i|j\u0007k', true),
			dotsAndSpaces: [
				workspaceFile.toFileName('  Platform  ', true),
				workspaceFile.toFileName('...Platform', true),
				workspaceFile.toFileName('Platform...', true),
				workspaceFile.toFileName('...', true),
				workspaceFile.toFileName('   ', true),
				workspaceFile.toFileName('', true),
			],
			reservedWindows: ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', 'con.backup'].map(name => workspaceFile.toFileName(name, true)),
			reservedPosix: workspaceFile.toFileName('CON', false),
			lengths: [workspaceFile.toFileName(maxValid, true), workspaceFile.toFileName(tooLong, true)],
			alreadySuffixed: [
				workspaceFile.toFileName('Platform.code-workspace', true),
				workspaceFile.getBasename(localFile(`/work/${workspaceFile.toFileName('Platform.code-workspace', true)}`)),
			],
		}, {
			invalidChars: 'a-b-c-d-e-f-g-h-i-j-k.code-workspace',
			dotsAndSpaces: [
				'Platform.code-workspace',
				'Platform.code-workspace',
				'Platform....code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
			],
			reservedWindows: [
				'workspace.code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
				'workspace.code-workspace',
			],
			reservedPosix: 'CON.code-workspace',
			lengths: [`${maxValid}.code-workspace`, 'workspace.code-workspace'],
			alreadySuffixed: ['Platform.code-workspace.code-workspace', 'Platform.code-workspace'],
		});
	});

	test('normalizes same-directory, trailing-slash, UNC, cross-drive, and remote folder paths on read and write', () => {
		const sameDirWritten = workspaceFile.stringify(file, { folders: [localFile('/work'), localFile('/work/vscode/')] });
		const trailingRead = parse(JSON.stringify({ folders: [{ path: '.' }, { path: 'vscode/' }, { path: `${localDrive}/work/docs/` }] }));

		const uncFile = URI.from({ scheme: 'file', authority: 'server', path: '/share/platform.code-workspace' });
		const uncFolder = URI.from({ scheme: 'file', authority: 'server', path: '/share/repo' });
		const uncSameShare = workspaceFile.stringify(uncFile, { folders: [uncFolder] });
		const uncFromLocal = workspaceFile.stringify(file, { folders: [uncFolder] });

		const remoteFile = URI.parse('vscode-remote://ssh-remote+box/home/me/platform.code-workspace');
		const remoteSameAuthority = URI.parse('vscode-remote://ssh-remote+box/home/me/app');
		const remoteOtherAuthority = URI.parse('vscode-remote://ssh-remote+other/home/me/lib');
		const remoteRelative = workspaceFile.stringify(remoteFile, { folders: [remoteSameAuthority, remoteOtherAuthority, localFile('/work/vscode')] });
		const remoteAbsolute = workspaceFile.stringify(remoteFile, { folders: [remoteSameAuthority] }, { forceAbsolute: true });
		const newLocalForRemote = workspaceFile.stringify(file, { folders: [remoteSameAuthority, localFile('/work/vscode')] }, { remoteAuthority: 'ssh-remote+box' });

		assert.deepStrictEqual({
			sameDirWritten: JSON.parse(sameDirWritten).folders,
			trailingRead: trailingRead.folders,
			uncSameShare: JSON.parse(uncSameShare).folders,
			uncFromLocal: JSON.parse(uncFromLocal).folders,
			remoteRelative: JSON.parse(remoteRelative).folders,
			remoteAbsolute: JSON.parse(remoteAbsolute).folders,
			newLocalForRemote: JSON.parse(newLocalForRemote).folders,
		}, {
			sameDirWritten: [{ path: '.' }, { path: 'vscode' }],
			trailingRead: ['/work', '/work/vscode', '/work/docs'],
			uncSameShare: [{ path: 'repo' }],
			uncFromLocal: [{ path: uncFolder.fsPath }],
			remoteRelative: [
				{ path: 'app' },
				{ uri: 'vscode-remote://ssh-remote+other/home/me/lib' },
				{ uri: localFile('/work/vscode').toString(true) },
			],
			remoteAbsolute: [{ path: '/home/me/app' }],
			newLocalForRemote: [
				{ uri: 'vscode-remote://ssh-remote+box/home/me/app' },
				{ uri: localFile('/work/vscode').toString(true) },
			],
		});

		if (isWindows) {
			const cWorkspace = URI.file('C:\\work\\platform.code-workspace');
			const dFolder = URI.file('D:\\other\\repo');
			const crossDriveWritten = workspaceFile.stringify(cWorkspace, { folders: [dFolder] });
			const crossDriveRead = workspaceFile.parse(crossDriveWritten, cWorkspace);
			assert.deepStrictEqual({
				written: JSON.parse(crossDriveWritten).folders,
				read: crossDriveRead.folders.map(uri => uri.fsPath),
			}, {
				written: [{ path: 'D:/other/repo' }],
				read: [dFolder.fsPath],
			});
		}
	});

	test('preserves JSONC comments, trailing commas, and unrelated top-level sections across edits', () => {
		const content = [
			'{',
			'\t/* workspace header */',
			'\t"folders": [',
			'\t\t{ "path": "vscode", "name": "Code", }, // primary folder',
			'\t],',
			'\t"settings": {',
			'\t\t// editor preferences',
			'\t\t"editor.tabSize": 4,',
			'\t},',
			'\t"extensions": {',
			'\t\t/* recommended tools */',
			'\t\t"recommendations": ["dbaeumer.vscode-eslint",],',
			'\t},',
			'\t"launch": {',
			'\t\t"version": "0.2.0",',
			'\t\t"configurations": [],',
			'\t},',
			'}',
			'',
		].join('\n');

		const edited = workspaceFile.stringify(file, {
			name: 'Platform',
			folders: [localFile('/work/vscode'), localFile('/work/docs')],
			icon: 'rocket',
			color: '#00AA00',
		}, { existing: content });

		const errors: ParseError[] = [];
		const parsedJson = parseJson(edited, errors);

		assert.deepStrictEqual({
			errors,
			hasHeaderComment: edited.includes('/* workspace header */'),
			hasSettingsComment: edited.includes('// editor preferences'),
			hasExtensionsComment: edited.includes('/* recommended tools */'),
			parsed: parse(edited),
			settings: parsedJson.settings,
			extensions: parsedJson.extensions,
			launch: parsedJson.launch,
		}, {
			errors: [],
			hasHeaderComment: true,
			hasSettingsComment: true,
			hasExtensionsComment: true,
			parsed: { name: 'Platform', icon: 'rocket', color: '#00AA00', folders: ['/work/vscode', '/work/docs'], hasErrors: false },
			settings: { 'editor.tabSize': 4 },
			extensions: { recommendations: ['dbaeumer.vscode-eslint'] },
			launch: { version: '0.2.0', configurations: [] },
		});
	});

	test('detects ambiguous folder paths only in local files without a remote authority', () => {
		const remoteFile = URI.parse('vscode-remote://ssh-remote+box/home/me/platform.code-workspace');

		assert.deepStrictEqual({
			localWithPath: workspaceFile.hasAmbiguousFolderPaths('{ "folders": [{ "path": "vscode" }] }', file),
			localWithUriOnly: workspaceFile.hasAmbiguousFolderPaths(`{ "folders": [{ "uri": "${localFile('/work/vscode').toString(true)}" }] }`, file),
			localEmpty: workspaceFile.hasAmbiguousFolderPaths('{ "folders": [] }', file),
			localWithRemoteAuthority: workspaceFile.hasAmbiguousFolderPaths('{ "remoteAuthority": "ssh-remote+box", "folders": [{ "path": "/home/me/vscode" }] }', file),
			remoteFileWithPath: workspaceFile.hasAmbiguousFolderPaths('{ "folders": [{ "path": "vscode" }] }', remoteFile),
		}, {
			localWithPath: true,
			localWithUriOnly: false,
			localEmpty: false,
			localWithRemoteAuthority: false,
			remoteFileWithPath: false,
		});
		assert.throws(() => workspaceFile.hasAmbiguousFolderPaths('{ "folders": ', file), /is not a valid workspace file/);
	});

	test('trims whitespace and strips leading dots in toFileName before replacing control characters', () => {
		assert.deepStrictEqual(
			['   \t\n ', '\tPlatform\n', '  ...Platform  ', '  ...  ', '...  Platform', '  . . .  '].map(name => workspaceFile.toFileName(name, true)),
			['workspace.code-workspace', 'Platform.code-workspace', 'Platform.code-workspace', 'workspace.code-workspace', 'Platform.code-workspace', 'workspace.code-workspace'],
		);
	});

	test('deduplicates folders when writing a workspace file, including trailing slashes, while keeping the first existing folder name', () => {
		const docsUri = localFile('/work/docs').toString(true);
		const existing = JSON.stringify({
			folders: [
				{ path: 'vscode', name: 'Code' },
				{ uri: docsUri, name: 'Docs' },
				{ uri: `${docsUri}/`, name: 'Alias' },
			],
		});
		const written = workspaceFile.stringify(file, {
			folders: [localFile('/work/vscode/'), localFile('/work/vscode'), localFile('/work/docs'), localFile('/work/docs/'), localFile('/work/chat')],
		}, { existing });

		assert.deepStrictEqual(JSON.parse(written).folders, [
			{ name: 'Code', path: 'vscode' },
			{ name: 'Docs', path: 'docs' },
			{ path: 'chat' },
		]);
	});

	test('skips folder entries whose name is a falsy non-string value', () => {
		const parsed = parse(JSON.stringify({
			folders: [
				{ path: 'vscode' },
				{ path: 'bad-false', name: false },
				{ path: 'bad-zero', name: 0 },
				{ uri: localFile('/work/bad-null').toString(true), name: null },
				{ uri: localFile('/work/docs').toString(true), name: '' },
			],
		}));

		assert.deepStrictEqual(parsed, { name: 'platform', folders: ['/work/vscode', '/work/docs'], hasErrors: true });
	});
});
