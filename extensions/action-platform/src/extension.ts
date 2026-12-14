/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { ActionPlatformClient } from './api/client';
import { ActionPlatformAuthProvider } from './authProvider';
import { registerCommands } from './commands';
import { ActionPlatformStatusBar } from './statusBar';

export function activate(context: vscode.ExtensionContext): void {
	const provider = new ActionPlatformAuthProvider(context);
	const client = new ActionPlatformClient(provider);

	context.subscriptions.push(
		provider,
		registerCommands(provider),
		new ActionPlatformStatusBar(provider, client)
	);
}

export function deactivate(): void { }
