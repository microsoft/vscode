/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as vscode from 'vscode';

suite('Markdown source editor auto-closing pairs', () => {
	test('angle brackets in inline and display math are comparisons', async () => {
		const lines = [
			'$x | y$', '',
			'$$', 'x | y', '$$', '',
			'$x$|', '',
			// This checks current host pairing, not how fenced LaTeX should pair in the future.
			'```latex', 'x | y', '```', '',
			'Let $$x | y$$ here', '',
			'The shell expands $$ to its PID; type | here', '',
			'a $$', '    x', '    $$|', '',
			'$HOME is your home directory.', '', 'Type | here',
		];
		await assertAngleBrackets(lines, [
			'$x < y$', 'x < y', '$x$<>', 'x <> y',
			'Let $$x < y$$ here', 'The shell expands $$ to its PID; type <> here', '    $$<>',
			'Type <> here',
		]);
	});

	test('angle brackets pair between escaped shell prompts', () => assertAngleBrackets(
		[String.raw`Run \$ npm install | then \$ npm test`],
		[String.raw`Run \$ npm install <> then \$ npm test`],
	));

	async function assertAngleBrackets(lines: readonly string[], expected: readonly string[]) {
		const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, `math-comparison-${Date.now()}.md`);
		await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(lines.join('\n').replaceAll('|', '')));
		try {
			const { document } = await vscode.window.showTextDocument(file, { preview: false });
			// Wait for the Markdown grammar, then populate the editor model's line states before typing from the bottom.
			await vscode.commands.executeCommand('_workbench.colorizeTextMateTokens', file);
			await vscode.commands.executeCommand('editor.action.forceRetokenize');

			// A typed character can change how a delimiter tokenizes the following lines.
			for (let lineNumber = lines.length - 1; lineNumber >= 0; lineNumber--) {
				const offset = lines[lineNumber].indexOf('|');
				if (offset === -1) {
					continue;
				}
				const position = new vscode.Position(lineNumber, offset);
				await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position), preview: false, preserveFocus: false });
				await vscode.commands.executeCommand('type', { text: '<' });
			}

			// Read the saved file rather than racing the remote extension host's document-change notifications.
			assert.ok(await document.save());
			const savedLines = new TextDecoder().decode(await vscode.workspace.fs.readFile(file)).split(/\r?\n/);
			const results = savedLines.filter((_, i) => lines[i]?.includes('|'));
			assert.deepStrictEqual(results, expected);
		} finally {
			const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs)
				.filter(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === file.toString());
			const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === file.toString());
			if (document?.isDirty) {
				await document.save();
			}
			await vscode.window.tabGroups.close(tabs);
			await vscode.workspace.fs.delete(file);
		}
	}
});
