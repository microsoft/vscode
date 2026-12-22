/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as vscode from 'vscode';
import { validateWorkspaceLinks } from '../languageFeatures/workspaceLinkValidation';
import { createNewMarkdownEngine } from './engine';

suite('Workspace Markdown link validation', () => {
	const progress = { report() { } };
	let folder: vscode.Uri;

	setup(async () => {
		const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
		assert.ok(workspaceFolder);
		folder = vscode.Uri.joinPath(workspaceFolder.uri, `markdown-link-scan-${Date.now()}`);
		await vscode.workspace.fs.createDirectory(folder);
	});

	teardown(async () => {
		await vscode.workspace.fs.delete(folder, { recursive: true });
	});

	async function writeFile(path: string, contents: string) {
		const uri = vscode.Uri.joinPath(folder, path);
		await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(contents));
		return uri;
	}

	test('Checks unopened files, resolves headings across files, and limits a folder scan to that folder', async () => {
		const child = vscode.Uri.joinPath(folder, 'section');
		await vscode.workspace.fs.createDirectory(child);
		const source = await writeFile('section/source.md', '[valid](../target.md#existing)\n\n[bad heading](../target.md#missing)\n\n[bad file](absent.md)\n');
		const target = await writeFile('target.md', '# Existing\n\n[broken](#missing)\n');
		assert.ok(!vscode.workspace.textDocuments.some(doc => doc.uri.toString() === source.toString()));
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const scoped = await validateWorkspaceLinks(createNewMarkdownEngine(), child, progress, cancellation.token);
			assert.strictEqual(scoped?.fileCount, 1);
			assert.deepStrictEqual(scoped.problems.map(problem => [problem.uri.toString(), problem.range.start.line]), [
				[source.toString(), 2],
				[source.toString(), 4],
			]);
			assert.ok(!vscode.workspace.textDocuments.some(doc => doc.uri.toString() === source.toString()));

			const workspace = await validateWorkspaceLinks(createNewMarkdownEngine(), undefined, progress, cancellation.token);
			assert.ok(workspace?.problems.some(problem => problem.uri.toString() === target.toString() && problem.range.start.line === 2));
		} finally {
			cancellation.dispose();
		}
	});

	test('Drops partial results when the scan is cancelled', async () => {
		await writeFile('unopened.md', '[bad file](absent.md)\n');
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const result = await validateWorkspaceLinks(createNewMarkdownEngine(), folder, { report: () => cancellation.cancel() }, cancellation.token);
			assert.strictEqual(result, undefined);
		} finally {
			cancellation.dispose();
		}
	});

	test('Discovers Markdown files with uppercase and mixed-case extensions', async () => {
		await writeFile('README.MD', '# Heading\n\n[missing file](absent.md)\n');
		await writeFile('notes.Markdown', '[missing heading](#absent)\n');
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const result = await validateWorkspaceLinks(createNewMarkdownEngine(), folder, progress, cancellation.token);
			assert.strictEqual(result?.fileCount, 2);
			assert.deepStrictEqual(
				result?.problems.map(problem => `${problem.uri.path.split('/').pop()}:${problem.range.start.line}`).sort(),
				['README.MD:2', 'notes.Markdown:0'],
			);
		} finally {
			cancellation.dispose();
		}
	});

	test('Re-tokenizes unopened files when rescanning after disk changes', async () => {
		const file = await writeFile('changing.md', '# Heading\n\n[valid](#heading)\n');
		const parser = createNewMarkdownEngine();
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const first = await validateWorkspaceLinks(parser, folder, progress, cancellation.token);
			assert.deepStrictEqual(first?.problems, []);

			await vscode.workspace.fs.writeFile(file, new TextEncoder().encode('# Heading\n\n[missing](#absent)\n'));

			const second = await validateWorkspaceLinks(parser, folder, progress, cancellation.token);
			assert.deepStrictEqual(second?.problems.map(problem => problem.range.start.line), [2]);
		} finally {
			cancellation.dispose();
		}
	});

	test('Uses the fragment validation setting for inherited cross-file fragment checks', async () => {
		const source = await writeFile('source.md', '[bad heading](target.md#missing)\n\n[bad file](absent.md)\n');
		await writeFile('target.md', '# Existing\n');
		const setting = 'fragmentLinks.enabled';
		const config = vscode.workspace.getConfiguration('markdown.validate', source);
		const previous = config.inspect<string>(setting)?.workspaceValue;
		const cancellation = new vscode.CancellationTokenSource();
		try {
			await config.update(setting, 'ignore', vscode.ConfigurationTarget.Workspace);
			const result = await validateWorkspaceLinks(createNewMarkdownEngine(), folder, progress, cancellation.token);
			assert.deepStrictEqual(result?.problems.map(problem => problem.range.start.line), [2]);
		} finally {
			cancellation.dispose();
			await config.update(setting, previous, vscode.ConfigurationTarget.Workspace);
		}
	});
});
