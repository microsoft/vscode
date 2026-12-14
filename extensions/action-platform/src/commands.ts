/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { AUTH_PROVIDER_ID, ActionPlatformAuthProvider } from './authProvider';

async function signIn(): Promise<void> {
	try {
		await vscode.authentication.getSession(AUTH_PROVIDER_ID, [], { createIfNone: true });
	} catch (err) {
		if (err instanceof vscode.CancellationError) {
			return;
		}

		vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
	}
}

export function registerCommands(provider: ActionPlatformAuthProvider): vscode.Disposable {
	const signOut = () => provider.removeAllSessions();

	return vscode.Disposable.from(
		vscode.commands.registerCommand('actionPlatform.signIn', signIn),
		vscode.commands.registerCommand('actionPlatform.signOut', signOut),
		vscode.commands.registerCommand('actionPlatform.switchAccount', async () => {
			await signOut();
			await signIn();
		}),
		vscode.commands.registerCommand('actionPlatform.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:vscode.action-platform')),
		vscode.commands.registerCommand('actionPlatform.toggleSession', async () => {
			const sessions = await provider.getSessions(undefined);

			if (sessions.length) {
				await signOut();
			} else {
				await signIn();
			}
		})
	);
}
