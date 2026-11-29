/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import { workspace, extensions, Uri, commands, Range } from 'vscode';
import { findPullRequestTemplates, pickPullRequestTemplate } from '../pushErrorHandler.js';
import { notebookCellRangeString, rangeString } from '../links.js';

suite('github smoke test', function () {
	const cwd = workspace.workspaceFolders![0].uri;

	suiteSetup(async function () {
		const ext = extensions.getExtension('vscode.github');
		await ext?.activate();
	});

	test('should find all templates', async function () {
		const expectedValuesSorted = [
			'PULL_REQUEST_TEMPLATE/a.md',
			'PULL_REQUEST_TEMPLATE/b.md',
			'docs/PULL_REQUEST_TEMPLATE.md',
			'docs/PULL_REQUEST_TEMPLATE/a.md',
			'docs/PULL_REQUEST_TEMPLATE/b.md',
			'.github/PULL_REQUEST_TEMPLATE.md',
			'.github/PULL_REQUEST_TEMPLATE/a.md',
			'.github/PULL_REQUEST_TEMPLATE/b.md',
			'PULL_REQUEST_TEMPLATE.md'
		];
		expectedValuesSorted.sort();

		const uris = await findPullRequestTemplates(cwd);

		const urisSorted = uris.map(x => x.path.slice(cwd.path.length));
		urisSorted.sort();

		assert.deepStrictEqual(urisSorted, expectedValuesSorted);
	});

	test('should find lowercase template in .github folder', async function () {
		// Created at runtime since a lowercase and an uppercase template can't live side by side on case-insensitive file systems
		const root = Uri.file(path.join(os.tmpdir(), `vscode-github-test-${Date.now()}`));
		await workspace.fs.writeFile(Uri.joinPath(root, '.github', 'pull_request_template.md'), new TextEncoder().encode('# Template'));

		try {
			const uris = await findPullRequestTemplates(root);
			assert.deepStrictEqual(uris.map(x => path.posix.relative(root.path, x.path)), ['.github/pull_request_template.md']);
		} finally {
			await workspace.fs.delete(root, { recursive: true });
		}
	});

	test('selecting non-default quick-pick item should correspond to a template', async () => {
		const template0 = Uri.file('some-imaginary-template-0');
		const template1 = Uri.file('some-imaginary-template-1');
		const templates = [template0, template1];

		const pick = pickPullRequestTemplate(Uri.file('/'), templates);

		await commands.executeCommand('workbench.action.quickOpenSelectNext');
		await commands.executeCommand('workbench.action.quickOpenSelectNext');
		await commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');

		assert.ok(await pick === template0);
	});

	test('selecting first quick-pick item should return undefined', async () => {
		const templates = [Uri.file('some-imaginary-file')];

		const pick = pickPullRequestTemplate(Uri.file('/'), templates);

		await commands.executeCommand('workbench.action.quickOpenSelectNext');
		await commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');

		assert.ok(await pick === undefined);
	});

	test('link line ranges end at the last selected line', () => {
		const selections = [
			new Range(9, 0, 9, 5),
			new Range(9, 0, 10, 0), // triple-clicked line
			new Range(9, 2, 12, 0), // ends at the start of the next line
			new Range(9, 0, 12, 3),
		];

		assert.deepStrictEqual(selections.map(range => [rangeString(range), notebookCellRangeString(0, range)]), [
			['#L10', '#C1:L10'],
			['#L10', '#C1:L10'],
			['#L10-L12', '#C1:L10-L12'],
			['#L10-L13', '#C1:L10-L13'],
		]);
	});
});
