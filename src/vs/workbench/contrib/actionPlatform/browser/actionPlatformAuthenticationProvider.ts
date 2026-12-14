/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../base/common/errors.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isWeb } from '../../../../base/common/platform.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ACTION_PLATFORM_REQUEST_CHANNEL, ActionPlatformKeyringResult } from '../../../../platform/actionPlatformRequest/common/actionPlatformRequest.js';
import { IActionPlatformCliCredentials, looksLikeApiToken } from '../../../../platform/actionPlatformRequest/common/actionPlatformCli.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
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
import { IRequestService } from '../../../../platform/request/common/request.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { AuthenticationSession, AuthenticationSessionsChangeEvent, IAuthenticationProvider } from '../../../services/authentication/common/authentication.js';
import {
	ACTION_PLATFORM_AUTH_PROVIDER_ID,
	ACTION_PLATFORM_AUTH_PROVIDER_LABEL,
	ACTION_PLATFORM_CLIENT_ID,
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
import { ChannelActionPlatformTransport, hostOf, IActionPlatformRequestInit, IActionPlatformTransport, RequestServiceActionPlatformTransport, sendActionPlatformRequest } from '../common/actionPlatformHttp.js';

const SESSIONS_SECRET_KEY = 'actionPlatform.sessions';

export interface IActionPlatformSession extends AuthenticationSession {
	readonly server: string;
}

export interface IActionPlatformSignInResult {
	readonly session: IActionPlatformSession;
	readonly me: IActionPlatformMe;
}

export class ActionPlatformAuthenticationProvider extends Disposable implements IAuthenticationProvider {

	readonly id = ACTION_PLATFORM_AUTH_PROVIDER_ID;
	readonly label = ACTION_PLATFORM_AUTH_PROVIDER_LABEL;
	readonly supportsMultipleAccounts = false;

	private readonly _onDidChangeSessions = this._register(new Emitter<AuthenticationSessionsChangeEvent>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private sessionsPromise: Promise<IActionPlatformSession[]>;
	private readonly transport: IActionPlatformTransport;

	constructor(
		@IRequestService requestService: IRequestService,
		@IInstantiationService instantiationService: IInstantiationService,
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
		this.transport = createActionPlatformTransport(instantiationService, requestService);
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
		const cts = new CancellationTokenSource();
		const done = new DeferredPromise<void>();

		try {
			const { session } = await this.signInWithDeviceFlow(server, async (userCode, verificationUri) => {
				await this.clipboardService.writeText(userCode);
				await this.openerService.open(URI.parse(verificationUri), { openExternal: true });
				this.progressService.withProgress({
					location: ProgressLocation.Notification,
					title: localize('actionPlatform.confirmCode', "Confirm code {0} in the browser (copied to clipboard)", userCode),
					cancellable: true
				}, () => done.p, () => cts.cancel());
			}, cts.token);

			return session;
		} finally {
			done.complete();
			cts.dispose();
		}
	}

	async signInWithDeviceFlow(server: string, onCode: (userCode: string, verificationUri: string) => Promise<void>, token: CancellationToken): Promise<IActionPlatformSignInResult> {
		const scopes = tokenScopesFor(this.configurationService.getValue<string>(ActionPlatformSettings.TokenScope));
		const start = await this.request<IActionPlatformDeviceCode>(server, '/api/auth/device/code', {
			method: 'POST',
			body: { client_id: ACTION_PLATFORM_CLIENT_ID, scope: scopes.join(' ') }
		}, token);

		await onCode(start.user_code, resolveVerificationUri(server, start));

		const access = await pollDeviceToken(start, t => this.request<IActionPlatformDeviceToken>(server, '/api/auth/device/token', {
			method: 'POST',
			body: { grant_type: DEVICE_CODE_GRANT_TYPE, device_code: start.device_code, client_id: ACTION_PLATFORM_CLIENT_ID }
		}, t), token);
		const issued = await this.request<IActionPlatformIssuedToken>(server, '/api/auth/tokens', {
			method: 'POST',
			accessToken: access.access_token,
			body: { name: await this.deviceName(), scope: (access.scope || scopes.join(' ')).replace(/,/g, ' ') }
		}, token);

		return this.completeSignIn(server, issued.id, issued.token, issued.scope, token);
	}

	async signInWithToken(server: string, accessToken: string, token: CancellationToken): Promise<IActionPlatformSignInResult> {
		const trimmed = accessToken.trim();

		if (!looksLikeApiToken(trimmed)) {
			throw new Error(localize('actionPlatform.notAToken', "That is not an API token. Copy the whole token the web app shows."));
		}

		try {
			return await this.completeSignIn(server, `token-${generateUuid()}`, trimmed, undefined, token);
		} catch (err) {
			if (err instanceof ActionPlatformApiError && err.status === 401) {
				throw new Error(localize('actionPlatform.tokenRefused', "{0} refused the token: it is invalid, expired or revoked.", hostOf(server)));
			}

			throw err;
		}
	}

	cliCredentials(): Promise<IActionPlatformCliCredentials | undefined> {
		return this.transport.cliCredentials();
	}

	cliKeyringToken(): Promise<ActionPlatformKeyringResult> {
		return this.transport.cliKeyringToken();
	}

	fetchMeWithToken(server: string, accessToken: string, token: CancellationToken): Promise<IActionPlatformMe> {
		return this.request<IActionPlatformMe>(server, '/api/v1/me', { accessToken, organization: this.organization }, token);
	}

	private async completeSignIn(server: string, id: string, accessToken: string, scopes: string[] | undefined, token: CancellationToken): Promise<IActionPlatformSignInResult> {
		const me = await this.fetchMeWithToken(server, accessToken, token);
		const session: IActionPlatformSession = {
			id,
			accessToken,
			account: { id: me.user.id, label: me.user.email || me.user.name || me.user.id },
			scopes: scopes ?? me.scope ?? [],
			server
		};
		const previous = await this.sessionsPromise;

		await this.storeSessions([session]);
		this._onDidChangeSessions.fire({ added: [session], removed: previous, changed: [] });

		return { session, me };
	}

	private async deviceName(): Promise<string> {
		const host = await this.transport.deviceName().catch(() => undefined);

		return host ? localize('actionPlatform.deviceName', "{0} on {1}", this.productService.nameLong, host) : this.productService.nameLong;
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

	async api<T>(session: IActionPlatformSession, path: string, init: Omit<IActionPlatformRequestInit, 'accessToken'>, token: CancellationToken): Promise<T> {
		try {
			return await this.request<T>(session.server, path, { ...init, accessToken: session.accessToken, organization: init.organization ?? this.organization }, token);
		} catch (err) {
			if (err instanceof ActionPlatformApiError && err.status === 401) {
				await this.unauthorized(session.id);
			}

			throw err;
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

	private request<T>(server: string, path: string, init: IActionPlatformRequestInit, token: CancellationToken): Promise<T> {
		return sendActionPlatformRequest<T>(this.transport, server, path, init, token);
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

		const parsed = parseJson(raw);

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

export function createActionPlatformTransport(instantiationService: IInstantiationService, requestService: IRequestService): IActionPlatformTransport {
	if (!isWeb) {
		try {
			const channel = instantiationService.invokeFunction(accessor => accessor.get(IMainProcessService)).getChannel(ACTION_PLATFORM_REQUEST_CHANNEL);

			return new ChannelActionPlatformTransport(channel);
		} catch {
			return new RequestServiceActionPlatformTransport(requestService);
		}
	}

	return new RequestServiceActionPlatformTransport(requestService);
}

function isSession(value: unknown): value is IActionPlatformSession {
	const candidate = value as Partial<IActionPlatformSession> | null;

	return !!candidate && typeof candidate.id === 'string' && typeof candidate.accessToken === 'string' && typeof candidate.server === 'string' && !!candidate.account;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
