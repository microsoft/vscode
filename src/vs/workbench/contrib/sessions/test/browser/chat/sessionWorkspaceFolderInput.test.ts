/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { getSessionWorkspaceFolderSuggestions, getSiblingRepositoryParents, parseSessionWorkspaceFolderInput, toWorkspaceFolderCandidate } from '../../../browser/chat/sessionWorkspaceFolderInput.js';

suite('SessionWorkspaceFolderInput', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('what the user types is a repository to clone, by its URL or its owner and name on GitHub, else the path of a folder', () => {
		const parse = (value: string) => {
			const input = parseSessionWorkspaceFolderInput(value);
			return input?.kind === 'repository' ? `clone ${input.url} as ${input.name}` : input?.path;
		};

		assert.deepStrictEqual(['  ', ' ~/code/shop/ ', '"C:\\work\\shop\\"', '/', 'C:\\', './docs', 'docs/..', 'shop/src/app', 'microsoft/vscode', 'microsoft/vscode.git', 'https://github.com/microsoft/vscode/', 'git@github.com:microsoft/vscode.git', 'ssh://git@example.com/team/shop.git'].map(parse), [
			undefined,
			// As a shell completes a path and as Windows copies one: the same folder without the separator and the quotes
			'~/code/shop',
			'C:\\work\\shop',
			'/',
			'C:\\',
			'./docs',
			'docs/..',
			'shop/src/app',
			'clone https://github.com/microsoft/vscode.git as vscode',
			'clone https://github.com/microsoft/vscode.git as vscode',
			'clone https://github.com/microsoft/vscode as vscode',
			'clone git@github.com:microsoft/vscode.git as vscode',
			'clone ssh://git@example.com/team/shop.git as shop',
		]);
	});

	test('a workspace is offered folders once, in the order of their sources, of its own host, and none it has', () => {
		const folder = (path: string) => toWorkspaceFolderCandidate(URI.file(path));
		const remote = toWorkspaceFolderCandidate(URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/work/api' }));
		const offered = (folders: readonly URI[]) => getSessionWorkspaceFolderSuggestions(folders, [[folder('/work/web'), remote], [folder('/work/api'), folder('/work/web')], [folder('/work/docs')]], extUri).map(candidate => candidate.folder.authority ? `${candidate.folder.authority}:${candidate.label}` : candidate.label);

		assert.deepStrictEqual({
			// Before it has a folder, only folders on this computer
			none: offered([]),
			local: offered([URI.file('/work/api')]),
			remote: offered([URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/work/web' })]),
		}, {
			none: ['web', 'api', 'docs'],
			local: ['web', 'docs'],
			remote: ['ssh-remote+box:api'],
		});
	});

	test('the repositories next to a workspace\'s folders are those of the folders they are in, each once, the first ones only', () => {
		const parents = (folders: string[], limit: number) => getSiblingRepositoryParents(folders.map(folder => URI.file(folder)), extUri, limit).map(parent => parent.path);

		assert.deepStrictEqual({
			each: parents(['/work/shop/web', '/work/shop/api', '/code/docs', '/'], 3),
			first: parents(['/work/shop/web', '/code/docs'], 1),
		}, {
			each: ['/work/shop', '/code'],
			first: ['/work/shop'],
		});
	});
});
