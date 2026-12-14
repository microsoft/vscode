/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { ActionPlatformClient } from './api/client';
import { AUTH_PROVIDER_ID, ActionPlatformAuthProvider } from './authProvider';

export class ActionPlatformStatusBar implements vscode.Disposable {

	private readonly item: vscode.StatusBarItem;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(
		private readonly provider: ActionPlatformAuthProvider,
		private readonly client: ActionPlatformClient
	) {
		this.item = vscode.window.createStatusBarItem('actionPlatform.status', vscode.StatusBarAlignment.Left);
		this.item.name = 'Action Platform';
		this.item.command = 'actionPlatform.toggleSession';
		this.disposables.push(
			this.item,
			vscode.authentication.onDidChangeSessions(e => {
				if (e.provider.id === AUTH_PROVIDER_ID) {
					void this.update();
				}
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('actionPlatform.organization')) {
					void this.update();
				}
			})
		);
		void this.update();
		this.item.show();
	}

	async update(): Promise<void> {
		const [session] = await this.provider.getSessions(undefined);
		await vscode.commands.executeCommand('setContext', 'actionPlatform.signedIn', !!session);

		if (!session) {
			this.item.text = vscode.l10n.t('$(account) Action Platform: signed out');
			this.item.tooltip = vscode.l10n.t('Click to sign in to Action Platform');

			return;
		}

		const host = new URL(session.server).host;
		let organization: string | undefined;

		try {
			const me = await this.client.me();
			organization = me.organization?.name ?? me.organization?.slug;
		} catch {
			organization = undefined;
		}

		const parts = [session.account.label, organization, host].filter(Boolean);
		this.item.text = `$(account) ${parts.join(' · ')}`;
		this.item.tooltip = vscode.l10n.t('Action Platform: click to sign out');
	}

	dispose(): void {
		vscode.Disposable.from(...this.disposables).dispose();
	}
}
