/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as vscode from 'vscode';

suite('merge-conflict commands', () => {

	suiteSetup(async () => {
		await vscode.extensions.getExtension('vscode.merge-conflict')!.activate();
	});

	teardown(async () => {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('Accept a conflict from a CodeLens computed before another conflict was accepted', async () => {
		const document = await vscode.workspace.openTextDocument({
			content: [
				'<<<<<<< HEAD', 'current 1', '=======', 'incoming 1', '>>>>>>> branch',
				'<<<<<<< HEAD', 'current 2', '=======', 'incoming 2', '>>>>>>> branch',
				'end'
			].join('\n')
		});
		await vscode.window.showTextDocument(document);

		// The CodeLenses keep their commands until they are updated after an edit
		const codeLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri);
		const acceptIncoming = codeLenses.map(lens => lens.command!).filter(command => command.command === 'merge-conflict.accept.incoming');

		await executeAndWaitForChange(document, acceptIncoming[0]);
		await executeAndWaitForChange(document, acceptIncoming[1]);

		assert.strictEqual(document.getText(), 'incoming 1\nincoming 2\nend');
	});
});

async function executeAndWaitForChange(document: vscode.TextDocument, command: vscode.Command): Promise<void> {
	const changed = new Promise<void>(resolve => {
		const listener = vscode.workspace.onDidChangeTextDocument(e => {
			if (e.document === document) {
				listener.dispose();
				resolve();
			}
		});
	});
	await vscode.commands.executeCommand(command.command, ...command.arguments!);
	await changed;
}
