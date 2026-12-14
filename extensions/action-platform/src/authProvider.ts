/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { CredentialSource, Credentials } from './api/client';
import { httpRequest } from './api/http';
import { Me } from './api/types';
import { getOrganization, getServerUrl, getTokenScopes, normalizeServerUrl, setServerUrl } from './config';
import { signInWithDeviceFlow } from './deviceFlow';

export const AUTH_PROVIDER_ID = 'actionplatform';
export const AUTH_PROVIDER_LABEL = 'Action Platform';

const SESSIONS_SECRET_KEY = 'actionPlatform.sessions';

export interface ActionPlatformSession extends vscode.AuthenticationSession {
	readonly server: string;
}

export class ActionPlatformAuthProvider implements vscode.AuthenticationProvider, CredentialSource, vscode.Disposable {

	private readonly onDidChangeSessionsEmitter = new vscode.EventEmitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
	readonly onDidChangeSessions = this.onDidChangeSessionsEmitter.event;

	private readonly disposables: vscode.Disposable[] = [];
	private sessionsPromise: Promise<ActionPlatformSession[]>;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.sessionsPromise = this.readSessions();
		this.disposables.push(
			this.onDidChangeSessionsEmitter,
			vscode.authentication.registerAuthenticationProvider(AUTH_PROVIDER_ID, AUTH_PROVIDER_LABEL, this, { supportsMultipleAccounts: false }),
			context.secrets.onDidChange(e => {
				if (e.key === SESSIONS_SECRET_KEY) {
					void this.reloadSessions();
				}
			})
		);
	}

	async getSessions(scopes: readonly string[] | undefined): Promise<ActionPlatformSession[]> {
		const sessions = await this.sessionsPromise;

		if (!scopes?.length) {
			return sessions;
		}

		return sessions.filter(session => scopes.every(scope => session.scopes.includes(scope)));
	}

	async current(): Promise<Credentials | undefined> {
		const [session] = await this.sessionsPromise;

		return session && { sessionId: session.id, server: session.server, accessToken: session.accessToken };
	}

	async unauthorized(sessionId: string): Promise<void> {
		await this.removeSession(sessionId);
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('Your Action Platform session expired or was revoked.'),
			vscode.l10n.t('Sign In')
		);

		if (choice) {
			await vscode.commands.executeCommand('actionPlatform.signIn');
		}
	}

	async createSession(_scopes: readonly string[]): Promise<ActionPlatformSession> {
		const server = await this.resolveServer();
		const issued = await signInWithDeviceFlow(server, getTokenScopes());
		const me = await httpRequest<Me>(server, '/api/v1/me', { accessToken: issued.token, organization: getOrganization() });
		const session: ActionPlatformSession = {
			id: issued.id,
			accessToken: issued.token,
			account: { id: me.user.id, label: me.user.email || me.user.name || me.user.id },
			scopes: issued.scope,
			server
		};
		const previous = await this.sessionsPromise;
		await this.storeSessions([session]);
		this.onDidChangeSessionsEmitter.fire({ added: [session], removed: previous, changed: [] });

		return session;
	}

	async removeSession(sessionId: string): Promise<void> {
		const sessions = await this.sessionsPromise;
		const removed = sessions.filter(session => session.id === sessionId);

		if (!removed.length) {
			return;
		}

		await this.storeSessions(sessions.filter(session => session.id !== sessionId));
		this.onDidChangeSessionsEmitter.fire({ added: [], removed, changed: [] });
	}

	async removeAllSessions(): Promise<void> {
		const sessions = await this.sessionsPromise;

		for (const session of sessions) {
			await this.removeSession(session.id);
		}
	}

	private async resolveServer(): Promise<string> {
		const configured = getServerUrl();

		if (configured) {
			return configured;
		}

		const value = await vscode.window.showInputBox({
			title: vscode.l10n.t('Action Platform server'),
			prompt: vscode.l10n.t('URL of the Action Platform server to sign in to'),
			placeHolder: 'https://platform.example.com',
			ignoreFocusOut: true,
			validateInput: input => normalizeServerUrl(input) ? undefined : vscode.l10n.t('Enter an http(s) URL.')
		});
		const server = value && normalizeServerUrl(value);

		if (!server) {
			throw new vscode.CancellationError();
		}

		await setServerUrl(server);

		return server;
	}

	private async reloadSessions(): Promise<void> {
		const previous = await this.sessionsPromise;
		this.sessionsPromise = this.readSessions();
		const current = await this.sessionsPromise;
		const added = current.filter(session => !previous.some(p => p.id === session.id));
		const removed = previous.filter(session => !current.some(c => c.id === session.id));

		if (added.length || removed.length) {
			this.onDidChangeSessionsEmitter.fire({ added, removed, changed: [] });
		}
	}

	private async readSessions(): Promise<ActionPlatformSession[]> {
		const raw = await this.context.secrets.get(SESSIONS_SECRET_KEY);

		if (!raw) {
			return [];
		}

		try {
			const parsed = JSON.parse(raw);

			return Array.isArray(parsed) ? parsed.filter(isSession) : [];
		} catch {
			return [];
		}
	}

	private async storeSessions(sessions: ActionPlatformSession[]): Promise<void> {
		this.sessionsPromise = Promise.resolve(sessions);

		if (sessions.length) {
			await this.context.secrets.store(SESSIONS_SECRET_KEY, JSON.stringify(sessions));
		} else {
			await this.context.secrets.delete(SESSIONS_SECRET_KEY);
		}
	}

	dispose(): void {
		vscode.Disposable.from(...this.disposables).dispose();
	}
}

function isSession(value: unknown): value is ActionPlatformSession {
	const candidate = value as Partial<ActionPlatformSession> | null;

	return !!candidate && typeof candidate.id === 'string' && typeof candidate.accessToken === 'string' && typeof candidate.server === 'string';
}
