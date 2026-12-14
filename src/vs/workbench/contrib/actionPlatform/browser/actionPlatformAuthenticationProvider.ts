/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../base/common/errors.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { asText, IRequestService } from '../../../../platform/request/common/request.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { AuthenticationSession, AuthenticationSessionsChangeEvent, IAuthenticationProvider } from '../../../services/authentication/common/authentication.js';
import {
	ACTION_PLATFORM_AUTH_PROVIDER_ID,
	ACTION_PLATFORM_AUTH_PROVIDER_LABEL,
	ACTION_PLATFORM_CLIENT_ID,
	ACTION_PLATFORM_CLIENT_NAME,
	ActionPlatformApiError,
	ActionPlatformCommands,
	ActionPlatformSettings,
	DEVICE_CODE_GRANT_TYPE,
	IActionPlatformDeviceCode,
	IActionPlatformDeviceToken,
	IActionPlatformIssuedToken,
	IActionPlatformMe,
	normalizeServerUrl,
	pollDeviceToken,
	resolveVerificationUri,
	tokenScopesFor,
} from '../common/actionPlatform.js';

const SESSIONS_SECRET_KEY = 'actionPlatform.sessions';

export interface IActionPlatformSession extends AuthenticationSession {
	readonly server: string;
}

interface IRequestInit {
	readonly method?: string;
	readonly body?: unknown;
	readonly accessToken?: string;
	readonly organization?: string;
}

export class ActionPlatformAuthenticationProvider extends Disposable implements IAuthenticationProvider {

	readonly id = ACTION_PLATFORM_AUTH_PROVIDER_ID;
	readonly label = ACTION_PLATFORM_AUTH_PROVIDER_LABEL;
	readonly supportsMultipleAccounts = false;

	private readonly _onDidChangeSessions = this._register(new Emitter<AuthenticationSessionsChangeEvent>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private sessionsPromise: Promise<IActionPlatformSession[]>;

	constructor(
		@IRequestService private readonly requestService: IRequestService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IProgressService private readonly progressService: IProgressService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@IProductService private readonly productService: IProductService,
	) {
		super();
		this.sessionsPromise = this.readSessions();
		this._register(this.secretStorageService.onDidChangeSecret(key => {
			if (key === SESSIONS_SECRET_KEY) {
				this.reloadSessions();
			}
		}));
	}

	async getSessions(scopes: string[] | undefined): Promise<readonly IActionPlatformSession[]> {
		const sessions = await this.sessionsPromise;

		if (!scopes?.length) {
			return sessions;
		}

		return sessions.filter(session => scopes.every(scope => session.scopes.includes(scope)));
	}

	async createSession(): Promise<IActionPlatformSession> {
		const server = await this.resolveServer();
		const scopes = tokenScopesFor(this.configurationService.getValue<string>(ActionPlatformSettings.TokenScope));
		const start = await this.request<IActionPlatformDeviceCode>(server, '/api/auth/device/code', {
			method: 'POST',
			body: { client_id: ACTION_PLATFORM_CLIENT_ID, scope: scopes.join(' ') }
		}, CancellationToken.None);

		await this.clipboardService.writeText(start.user_code);
		await this.openerService.open(URI.parse(resolveVerificationUri(server, start)), { openExternal: true });

		const cts = new CancellationTokenSource();

		try {
			const issued = await this.progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('actionPlatform.confirmCode', "Confirm code {0} in the browser (copied to clipboard)", start.user_code),
				cancellable: true
			}, async () => {
				const access = await pollDeviceToken(start, token => this.request<IActionPlatformDeviceToken>(server, '/api/auth/device/token', {
					method: 'POST',
					body: { grant_type: DEVICE_CODE_GRANT_TYPE, device_code: start.device_code, client_id: ACTION_PLATFORM_CLIENT_ID }
				}, token), cts.token);

				return this.request<IActionPlatformIssuedToken>(server, '/api/auth/tokens', {
					method: 'POST',
					accessToken: access.access_token,
					body: { name: this.productService.nameLong, scope: (access.scope || scopes.join(' ')).replace(/,/g, ' ') }
				}, cts.token);
			}, () => cts.cancel());
			const me = await this.request<IActionPlatformMe>(server, '/api/v1/me', { accessToken: issued.token, organization: this.organization }, cts.token);
			const session: IActionPlatformSession = {
				id: issued.id,
				accessToken: issued.token,
				account: { id: me.user.id, label: me.user.email || me.user.name || me.user.id },
				scopes: issued.scope,
				server
			};
			const previous = await this.sessionsPromise;

			await this.storeSessions([session]);
			this._onDidChangeSessions.fire({ added: [session], removed: previous, changed: [] });

			return session;
		} finally {
			cts.dispose();
		}
	}

	async removeSession(sessionId: string): Promise<void> {
		const sessions = await this.sessionsPromise;
		const removed = sessions.filter(session => session.id === sessionId);

		if (!removed.length) {
			return;
		}

		await this.storeSessions(sessions.filter(session => session.id !== sessionId));
		this._onDidChangeSessions.fire({ added: [], removed, changed: [] });
	}

	async removeAllSessions(): Promise<void> {
		const sessions = await this.sessionsPromise;

		for (const session of sessions) {
			await this.removeSession(session.id);
		}
	}

	async fetchMe(session: IActionPlatformSession, token: CancellationToken): Promise<IActionPlatformMe | undefined> {
		try {
			return await this.request<IActionPlatformMe>(session.server, '/api/v1/me', { accessToken: session.accessToken, organization: this.organization }, token);
		} catch (err) {
			if (err instanceof ActionPlatformApiError && err.status === 401) {
				await this.unauthorized(session.id);
			}

			return undefined;
		}
	}

	private get organization(): string | undefined {
		return this.configurationService.getValue<string>(ActionPlatformSettings.Organization)?.trim() || undefined;
	}

	private async unauthorized(sessionId: string): Promise<void> {
		await this.removeSession(sessionId);
		this.notificationService.prompt(
			Severity.Warning,
			localize('actionPlatform.sessionExpired', "Your Action Platform session expired or was revoked."),
			[{ label: localize('actionPlatform.signInAgain', "Sign In"), run: () => this.commandService.executeCommand(ActionPlatformCommands.SignIn) }]
		);
	}

	private async resolveServer(): Promise<string> {
		const configured = normalizeServerUrl(this.configurationService.getValue<string>(ActionPlatformSettings.ServerUrl));

		if (configured) {
			return configured;
		}

		const value = await this.quickInputService.input({
			title: localize('actionPlatform.serverTitle', "Action Platform server"),
			prompt: localize('actionPlatform.serverPrompt', "URL of the Action Platform server to sign in to"),
			placeHolder: 'https://platform.example.com',
			ignoreFocusLost: true,
			validateInput: async input => normalizeServerUrl(input) ? undefined : localize('actionPlatform.serverInvalid', "Enter an http(s) URL.")
		});
		const server = normalizeServerUrl(value);

		if (!server) {
			throw new CancellationError();
		}

		await this.configurationService.updateValue(ActionPlatformSettings.ServerUrl, server, ConfigurationTarget.USER);

		return server;
	}

	private async request<T>(server: string, path: string, init: IRequestInit, token: CancellationToken): Promise<T> {
		const headers: Record<string, string> = {
			'Accept': 'application/json',
			'x-action-platform-client': ACTION_PLATFORM_CLIENT_NAME
		};

		if (init.accessToken) {
			headers.Authorization = `Bearer ${init.accessToken}`;
		}

		if (init.organization) {
			headers['X-Organization'] = init.organization;
		}

		if (init.body !== undefined) {
			headers['Content-Type'] = 'application/json';
		}

		const context = await this.requestService.request({
			type: init.method ?? 'GET',
			url: `${server}/${path.replace(/^\/+/, '')}`,
			headers,
			data: init.body === undefined ? undefined : JSON.stringify(init.body),
			callSite: 'actionPlatform.authentication'
		}, token);
		const text = await asText(context);
		const data = text ? safeParse(text) : undefined;
		const status = context.res.statusCode ?? 0;

		if (status < 200 || status >= 300) {
			throw ActionPlatformApiError.from(status, data);
		}

		return data as T;
	}

	private async reloadSessions(): Promise<void> {
		const previous = await this.sessionsPromise;

		this.sessionsPromise = this.readSessions();

		const current = await this.sessionsPromise;
		const added = current.filter(session => !previous.some(p => p.id === session.id));
		const removed = previous.filter(session => !current.some(c => c.id === session.id));

		if (added.length || removed.length) {
			this._onDidChangeSessions.fire({ added, removed, changed: [] });
		}
	}

	private async readSessions(): Promise<IActionPlatformSession[]> {
		const raw = await this.secretStorageService.get(SESSIONS_SECRET_KEY);

		if (!raw) {
			return [];
		}

		const parsed = safeParse(raw);

		return Array.isArray(parsed) ? parsed.filter(isSession) : [];
	}

	private async storeSessions(sessions: IActionPlatformSession[]): Promise<void> {
		this.sessionsPromise = Promise.resolve(sessions);

		if (sessions.length) {
			await this.secretStorageService.set(SESSIONS_SECRET_KEY, JSON.stringify(sessions));
		} else {
			await this.secretStorageService.delete(SESSIONS_SECRET_KEY);
		}
	}
}

function safeParse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function isSession(value: unknown): value is IActionPlatformSession {
	const candidate = value as Partial<IActionPlatformSession> | null;

	return !!candidate && typeof candidate.id === 'string' && typeof candidate.accessToken === 'string' && typeof candidate.server === 'string' && !!candidate.account;
}
