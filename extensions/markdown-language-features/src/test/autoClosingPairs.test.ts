/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as vscode from 'vscode';

suite('Markdown source editor auto-closing pairs', () => {
	test('angle brackets in inline and display math are comparisons', async () => {
		const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, `math-comparison-${Date.now()}.md`);
		const lines = [
			'$x | y$', '',
			'$$', 'x | y', '$$', '',
			'$x$|', '',
			// This checks current host pairing, not how fenced LaTeX should pair in the future.
			'```latex', 'x | y', '```', '',
			'$HOME is your home directory.', '', 'Type | here',
		];
		await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(lines.join('\n').replaceAll('|', '')));
		try {
			const document = await vscode.workspace.openTextDocument(file);
			const editor = await vscode.window.showTextDocument(document);
			await vscode.commands.executeCommand('_workbench.colorizeTextMateTokens', file);

			const results: string[] = [];
			for (const [lineNumber, line] of lines.entries()) {
				const offset = line.indexOf('|');
				if (offset === -1) {
					continue;
				}
				const position = new vscode.Position(lineNumber, offset);
				editor.selection = new vscode.Selection(position, position);
				await vscode.commands.executeCommand('type', { text: '<' });
				results.push(document.lineAt(lineNumber).text);
			}

			assert.deepStrictEqual(results, ['$x < y$', 'x < y', '$x$<>', 'x <> y', 'Type <> here']);
		} finally {
			await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
			await vscode.workspace.fs.delete(file);
		}
	});
});
