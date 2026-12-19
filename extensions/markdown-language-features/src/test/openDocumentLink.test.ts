/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import type { ResolvedDocumentLinkTarget } from '../client/protocol';
import { getAbsoluteLocalFileUri, getAbsoluteUri, getRangeFromPositionOrRange, MdLinkOpener } from '../util/openDocumentLink';

suite('Open Markdown document link', () => {
	test('recognizes absolute links without treating relative links as URIs', () => {
		assert.deepStrictEqual({
			github: getAbsoluteUri('https://github.com/microsoft/vscode/issues/123')?.toString(),
			session: getAbsoluteUri('agent-host-session://copilotcli/session-id?chat=chat-id')?.toString(),
			file: getAbsoluteUri('file:///workspace/readme.md')?.toString(),
			windowsForwardSlash: getAbsoluteUri('C:/workspace/readme.md'),
			windowsBackslash: getAbsoluteUri('C:\\workspace\\readme.md'),
			relative: getAbsoluteUri('./readme.md'),
		}, {
			github: 'https://github.com/microsoft/vscode/issues/123',
			session: 'agent-host-session://copilotcli/session-id?chat%3Dchat-id',
			file: 'file:///workspace/readme.md',
			windowsForwardSlash: undefined,
			windowsBackslash: undefined,
			relative: undefined,
		});
	});

	test('converts resolved link positions and ranges to editor selections', () => {
		const toArray = (range: ReturnType<typeof getRangeFromPositionOrRange>) => range
			? [range.start.line, range.start.character, range.end.line, range.end.character]
			: undefined;
		assert.deepStrictEqual({
			position: toArray(getRangeFromPositionOrRange({ line: 3, character: 4 })),
			range: toArray(getRangeFromPositionOrRange({
				start: { line: 5, character: 6 },
				end: { line: 7, character: 8 },
			})),
			invalid: toArray(getRangeFromPositionOrRange({ line: -1, character: 0 })),
			missing: toArray(getRangeFromPositionOrRange(undefined)),
		}, {
			position: [3, 4, 3, 4],
			range: [5, 6, 7, 8],
			invalid: undefined,
			missing: undefined,
		});
	});

	test('resolves absolute external links without the language server', async () => {
		let resolveCalls = 0;
		const opener = new MdLinkOpener({
			resolveLinkTarget: async (): Promise<ResolvedDocumentLinkTarget | undefined> => {
				resolveCalls++;
				return undefined;
			},
		});

		const target = await opener.resolveDocumentLink('https://example.com/docs#section', vscode.Uri.file('/workspace/readme.md'));

		assert.deepStrictEqual({
			resolveCalls,
			target: target && { kind: target.kind, uri: vscode.Uri.from(target.uri).toString() },
		}, {
			resolveCalls: 0,
			target: { kind: 'external', uri: 'https://example.com/docs#section' },
		});
	});

	test('resolves absolute local paths instead of joining them to the document folder', () => {
		const resolve = (link: string) => getAbsoluteLocalFileUri(link)?.toString();
		assert.deepStrictEqual({
			forwardSlash: resolve('c:/notes/todo.md'),
			upperCase: resolve('C:/notes/todo.md'),
			backslash: resolve('C:\\notes\\todo.md'),
			encodedBackslash: resolve('C:%5Cnotes%5Ctodo.md'),
			leadingSlash: resolve('/c:/notes/todo.md'),
			encodedSpace: resolve('c:/my%20notes/todo.md'),
			lineFragment: resolve('c:/notes/todo.md#L10'),
			query: resolve('c:/notes/todo.md?plain=1#L10'),
			fileUri: resolve('file:///c:/notes/todo.md'),
			relative: resolve('./todo.md'),
			workspaceRoot: resolve('/notes/todo.md'),
			https: resolve('https://example.com/c:/x'),
		}, {
			forwardSlash: 'file:///c%3A/notes/todo.md',
			upperCase: 'file:///c%3A/notes/todo.md',
			backslash: 'file:///c%3A/notes/todo.md',
			encodedBackslash: 'file:///c%3A/notes/todo.md',
			leadingSlash: 'file:///c%3A/notes/todo.md',
			encodedSpace: 'file:///c%3A/my%20notes/todo.md',
			lineFragment: 'file:///c%3A/notes/todo.md#L10',
			query: 'file:///c%3A/notes/todo.md#L10',
			fileUri: 'file:///c%3A/notes/todo.md',
			relative: undefined,
			workspaceRoot: undefined,
			https: undefined,
		});
	});

	test('resolves absolute local paths without the language server', async () => {
		let resolveCalls = 0;
		const opener = new MdLinkOpener({
			resolveLinkTarget: async (): Promise<ResolvedDocumentLinkTarget | undefined> => {
				resolveCalls++;
				return undefined;
			},
		});
		const resolve = async (link: string) => {
			const target = await opener.resolveDocumentLink(link, vscode.Uri.file('/workspace/readme.md'));
			return target && { kind: target.kind, uri: vscode.Uri.from(target.uri).toString(), fragment: target.kind === 'file' ? target.fragment : undefined };
		};

		const targets = {
			drivePath: await resolve('c:/notes/todo.md#intro'),
			lineFragment: await resolve('c:/notes/todo.md#L10'),
			encodedBackslash: await resolve('C:%5Cnotes%5Ctodo.md'),
			fileUri: await resolve('file:///c:/notes/todo.md'),
		};

		assert.deepStrictEqual({ resolveCalls, targets }, {
			resolveCalls: 0,
			targets: {
				drivePath: { kind: 'file', uri: 'file:///c%3A/notes/todo.md', fragment: 'intro' },
				lineFragment: { kind: 'file', uri: 'file:///c%3A/notes/todo.md', fragment: undefined },
				encodedBackslash: { kind: 'file', uri: 'file:///c%3A/notes/todo.md', fragment: undefined },
				fileUri: { kind: 'file', uri: 'file:///c%3A/notes/todo.md', fragment: undefined },
			},
		});
	});
});
