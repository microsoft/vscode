/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import { workspace, extensions, Uri, commands, window, env, NotebookData, NotebookCellData, NotebookCellKind } from 'vscode';
import type { TelemetryReporter } from '@vscode/extension-telemetry';
import type { GitHubService } from '../auth.js';
import { findPullRequestTemplates, GithubPushErrorHandler, pickPullRequestTemplate } from '../pushErrorHandler.js';
import { getLink, getVscodeDevHost } from '../links.js';
import { copyVscodeDevLink } from '../commands.js';
import type { API, Repository } from '../typings/git.d.ts';
import { GitErrorCodes, RefType } from '../typings/git.constants.js';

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

	suite('getLink', function () {
		function createGitAPI(rootUri = Uri.file('/repo')): { gitAPI: API; statusCalls: Uri[] } {
			const statusCalls: Uri[] = [];
			const repository = {
				rootUri,
				state: {
					HEAD: { type: RefType.Head, name: 'main', commit: 'abc123', upstream: { remote: 'origin', name: 'main' } },
					remotes: [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git', isReadOnly: false }],
					workingTreeChanges: [],
					indexChanges: []
				},
				status: async () => { statusCalls.push(rootUri); }
			} as unknown as Repository;
			return { gitAPI: { repositories: [repository] } as unknown as API, statusCalls };
		}

		test('returns no link for resources that are not files in a repository', async () => {
			const { gitAPI, statusCalls } = createGitAPI();
			const links = [];
			for (const uri of [Uri.parse('agent-host-copilotcli:/untitled-1234'), Uri.parse('untitled:Untitled-1'), Uri.parse('vscode-userdata:/settings.json')]) {
				links.push(await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink', uri));
			}

			assert.deepStrictEqual({ links, statusCalls: statusCalls.length }, { links: [undefined, undefined, undefined], statusCalls: 0 });
		});

		test('returns a link for a file in a repository', async () => {
			const { gitAPI } = createGitAPI();

			const link = await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink', Uri.file('/repo/src/a.ts'));

			assert.strictEqual(link, 'https://vscode.dev/github/microsoft/vscode/blob/main/src/a.ts');
		});

		test('returns a link to the file of a git resource', async () => {
			const { gitAPI } = createGitAPI();
			const query = JSON.stringify({ path: '/repo/src/a.ts', ref: 'HEAD' });
			const links = [];
			// The HEAD side of a staged change, and the original of a quick diff, whose path ends in .git
			for (const uri of [Uri.from({ scheme: 'git', path: '/repo/src/a.ts', query }), Uri.from({ scheme: 'git', path: '/repo/src/a.ts.git', query })]) {
				links.push(await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink', uri));
			}

			assert.deepStrictEqual(links, ['https://vscode.dev/github/microsoft/vscode/blob/main/src/a.ts', 'https://vscode.dev/github/microsoft/vscode/blob/main/src/a.ts']);
		});

		test('returns no link without a resource when the active editor is not a file in a repository', async () => {
			const { gitAPI } = createGitAPI();
			const document = await workspace.openTextDocument({ content: 'untitled' });
			await window.showTextDocument(document);
			try {
				const link = await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink');
				const repositoryLink = await getLink(gitAPI, true, false, 'https://vscode.dev/github', 'headlink', undefined, undefined, true);

				assert.deepStrictEqual({ link, repositoryLink }, { link: undefined, repositoryLink: 'https://vscode.dev/github/microsoft/vscode/blob/main' });
			} finally {
				await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
			}
		});

		test('copies the repository link from File > Share when the active editor is not a file in a repository', async () => {
			const { gitAPI } = createGitAPI();
			const document = await workspace.openTextDocument({ content: 'untitled' });
			await window.showTextDocument(document);
			try {
				const copied = [];
				for (const useSelection of [false, true]) {
					await env.clipboard.writeText('unchanged');
					await copyVscodeDevLink(gitAPI, useSelection, undefined);
					copied.push(await env.clipboard.readText());
				}

				// File > Share copies the repository link; the editor's own Copy vscode.dev Link copies nothing
				assert.deepStrictEqual(copied, [`${getVscodeDevHost()}/microsoft/vscode/blob/main`, 'unchanged']);
			} finally {
				await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
			}
		});

		test('returns no link for an untitled notebook or its cells', async () => {
			const { gitAPI, statusCalls } = createGitAPI();
			const notebook = await workspace.openNotebookDocument('jupyter-notebook', new NotebookData([new NotebookCellData(NotebookCellKind.Code, '', 'python')]));
			await window.showNotebookDocument(notebook);
			try {
				const cellLink = await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink', notebook.cellAt(0).document.uri);
				const activeLink = await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink');
				const repositoryLink = await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink', undefined, undefined, true);

				assert.deepStrictEqual(
					{ cellLink, activeLink, repositoryLink, statusCalls: statusCalls.length },
					{ cellLink: undefined, activeLink: undefined, repositoryLink: 'https://vscode.dev/github/microsoft/vscode/blob/main', statusCalls: 0 }
				);
			} finally {
				await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
			}
		});

		test('returns a link for a cell of a notebook in a repository', async () => {
			const root = Uri.file(path.join(os.tmpdir(), `vscode-github-test-${Date.now()}`));
			const { gitAPI } = createGitAPI(root);
			const notebookUri = Uri.joinPath(root, 'a.ipynb');
			await workspace.fs.writeFile(notebookUri, new TextEncoder().encode(JSON.stringify({ cells: [{ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: [] }], metadata: {}, nbformat: 4, nbformat_minor: 5 })));
			try {
				const notebook = await workspace.openNotebookDocument(notebookUri);

				const link = await getLink(gitAPI, true, true, 'https://vscode.dev/github', 'headlink', notebook.cellAt(0).document.uri);

				assert.strictEqual(link, 'https://vscode.dev/github/microsoft/vscode/blob/main/a.ipynb');
			} finally {
				await workspace.fs.delete(root, { recursive: true });
			}
		});
	});
});

suite('github push error handler', function () {
	const commitRefs = 'remote: fatal error in commit_refs\n ! [remote rejected] main -> main (failure)\nerror: failed to push some refs to \'github.com:user/repo.git\'\n';
	const nonFastForward = ' ! [rejected] main -> main (fetch first)\nerror: failed to push some refs to \'github.com:user/repo.git\'\n';
	const pushProtection = 'remote: error: GH009: Secrets detected! This push failed.\nerror: failed to push some refs to \'github.com:user/repo.git\'\n';

	// Modal dialogs are refused in integration tests, so a routed error rejects with the dialog's message
	async function handlePushError(pushUrl: string, stderr: string): Promise<boolean> {
		const handler = new GithubPushErrorHandler({ sendTelemetryEvent() { } } as Partial<TelemetryReporter> as TelemetryReporter, {} as GitHubService);
		try {
			const error = Object.assign(new Error('push failed'), { stderr, gitErrorCode: GitErrorCodes.PushRejected as GitErrorCodes });
			return await handler.handlePushError({} as Repository, { name: 'origin', pushUrl, isReadOnly: false }, 'main:main', error);
		} finally {
			handler.dispose();
		}
	}

	teardown(async function () {
		await commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('commit_refs failure on a GitHub remote shows the commit_refs dialog', async function () {
		for (const pushUrl of ['git@github.com:user/repo.git', 'https://github.com/user/repo.git']) {
			await assert.rejects(handlePushError(pushUrl, commitRefs), /GitHub could not update the remote refs/);
		}
	});

	test('other rejections and non-GitHub remotes do not get the commit_refs dialog', async function () {
		assert.strictEqual(await handlePushError('git@github.com:user/repo.git', nonFastForward), false);
		assert.strictEqual(await handlePushError('git@gitlab.com:user/repo.git', commitRefs), false);
		await assert.rejects(handlePushError('git@github.com:user/repo.git', pushProtection), /push protection is enabled/);
	});
});
