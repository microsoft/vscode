/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AccountAuthenticateBeginRequest, AccountAuthenticateStep, CopilotClient, CopilotSession, EntraAuthOptions, EntraTokenProvider, EntraTokenProviderArgs, EntraTokenProviderResult } from '@microsoft/copilot-sdk';
import { raceCancellation, raceCancellationError, raceTimeout, Sequencer } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { createDecorator, IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import type { AuthenticateParams } from '../../common/agent.js';
import type { CopilotAccountContext, ICopilotServiceChoice } from '../../common/copilotAccountContext.js';
import { copilotEntraAuthorizationServer, copilotEntraDiscoveryResource, copilotEntraEmuAudience, copilotEntraM365Audience, copilotEntraResources, copilotServiceForResource } from '../../common/copilotEntraAuthentication.js';
import type { ProtectedResourceMetadata } from '../../common/state/protocol/state.js';
import { AhpErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { IAgentHostAuthenticationService } from '../agentHostAuthenticationService.js';
import { CopilotEntraAuthentication, copilotEntraDiscoveryMetadata, copilotEntraResourceForRequest } from './copilotEntraAuthentication.js';
import { AGENT_HOST_COPILOT_CLIENT_NAME } from './copilotManagedSettings.js';

type RuntimeAccount = Extract<AccountAuthenticateStep, { kind: 'completed' }>['account'];
type ReadyAccountContext = Extract<CopilotAccountContext, { kind: 'ready' }>;
type AccountClient = Pick<CopilotClient, 'createSession' | 'deleteSession'> & {
	readonly rpc: {
		readonly account: Pick<CopilotClient['rpc']['account'], 'authenticate' | 'list' | 'logout'>;
	};
};

type LoginOutcome = { readonly kind: 'ready'; readonly choice: ICopilotServiceChoice } | { readonly kind: 'choiceRequired'; readonly choices: readonly ICopilotServiceChoice[] };

const CREDENTIAL_WAIT_MS = 30_000;

interface ILoginAttempt {
	readonly client: Promise<AccountClient>;
	readonly cancellation: CancellationTokenSource;
	readonly entraAccountId: string;
	operation?: Promise<unknown>;
	baseAccountId?: string;
	choices?: readonly ICopilotServiceChoice[];
	session?: CopilotSession;
}

export const ICopilotAccountService = createDecorator<ICopilotAccountService>('copilotAccountService');

export interface ICopilotAccountService {
	readonly _serviceBrand: undefined;
	readonly authentication: CopilotEntraAuthentication | undefined;
	readonly authenticationOptions: EntraAuthOptions | undefined;
	readonly state: IObservable<CopilotAccountContext>;
	getProtectedResources(reader?: IReader): ProtectedResourceMetadata[];
	authenticate(client: Promise<AccountClient>, params: AuthenticateParams): Promise<void>;
	requireReady(): ReadyAccountContext;
	getSession(context: ReadyAccountContext, client: Promise<AccountClient>): Promise<CopilotSession>;
	/** Signs a newly created or reopened conversation in to the selected service account. */
	authenticateSession(session: CopilotSession, client: AccountClient, context: ReadyAccountContext, token: CancellationToken): Promise<void>;
	isAuthenticationSession(sessionId: string): boolean;
	reset(client?: () => Promise<AccountClient>): Promise<void>;
	releaseSession(): Promise<void>;
}

/** Adapts advertised resources to the runtime's account login flow. */
export class CopilotAccountService extends Disposable implements ICopilotAccountService {
	declare readonly _serviceBrand: undefined;
	readonly authentication: CopilotEntraAuthentication | undefined;
	readonly authenticationOptions: EntraAuthOptions | undefined;
	private readonly _state = observableValue<CopilotAccountContext>(this, { kind: 'legacy' });
	readonly state: IObservable<CopilotAccountContext> = this._state;
	private _attempt: ILoginAttempt | undefined;
	private _releasing: Promise<void> | undefined;
	private _accountClient: Promise<AccountClient> | undefined;
	private readonly _savedEntraBaseAccountIds = new Set<string>();
	private _selectedBaseAccountId: string | undefined;
	private readonly _sessionRestoration = new Sequencer();

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentConfigurationService configurationService: IAgentConfigurationService,
		@ICopilotHomeService private readonly _home: ICopilotHomeService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
	) {
		super();
		if (configurationService.copilotM365EnabledAtStartup) {
			this.authentication = this._register(instantiationService.createInstance(CopilotEntraAuthentication));
			this.authenticationOptions = { ...this.authentication.options, tokenProvider: (request, cancellation) => this.acquire(request, cancellation) };
		}
	}

	getProtectedResources(reader?: IReader): ProtectedResourceMetadata[] {
		const state = this.state.read(reader);
		const choices = state.kind === 'choiceRequired' ? state.choices : state.kind === 'ready' || state.kind === 'activating' ? [state.choice] : [];
		const resources = new Map<string, ProtectedResourceMetadata>([[copilotEntraDiscoveryResource, copilotEntraDiscoveryMetadata]]);
		for (const choice of choices) {
			resources.set(choice.resource, resourceForChoice(choice));
		}
		for (const resource of this.authentication?.getProtectedResources(reader) ?? []) {
			resources.set(resource.resource, { ...resources.get(resource.resource), ...resource });
		}
		return [...resources.values()];
	}

	async authenticate(client: Promise<AccountClient>, params: AuthenticateParams): Promise<void> {
		if (!this.authentication) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft account setup is unavailable.');
		}
		if (params.resource === copilotEntraDiscoveryResource) {
			const accountId = this.authentication.authorizeDiscovery(params);
			const state = this.state.get();
			if (state.kind === 'ready' || state.kind === 'choiceRequired') {
				return;
			}
			await this.reset(() => client);
			await this.discover(client, accountId);
			return;
		}
		const state = this.state.get();
		const choice = state.kind === 'choiceRequired' && state.choices.find(choice => choice.resource === params.resource);
		const attempt = this._attempt;
		if (!choice || !attempt?.baseAccountId) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Select one of the currently offered Copilot resources.');
		}
		this.authentication.validateSelection(params, resourceForChoice(choice));
		await this.select(attempt, choice);
	}

	private async select(attempt: ILoginAttempt, choice: ICopilotServiceChoice): Promise<void> {
		this.assertCurrent(attempt);
		this._state.set({ kind: 'activating', entraAccountId: attempt.entraAccountId, choice }, undefined);
		try {
			const session = attempt.session ?? await this.createSetupSession(attempt);
			await this.activate(session, choice);
			await this.removeUnselectedAccounts(attempt, choice.accountId);
			this._selectedBaseAccountId = attempt.baseAccountId;
			this._state.set({ kind: 'ready', entraAccountId: attempt.entraAccountId, choice }, undefined);
		} catch (error) {
			if (this._attempt === attempt) {
				this._state.set({ kind: 'error', entraAccountId: attempt.entraAccountId, stage: 'activation' }, undefined);
			}
			throw error;
		}
	}

	private async activate(session: CopilotSession, choice: ICopilotServiceChoice): Promise<void> {
		await session.rpc.account.setActive({ accountId: choice.accountId });
		await confirmAccount(session, choice);
	}

	private async createSetupSession(attempt: ILoginAttempt): Promise<CopilotSession> {
		const client = await raceCancellationError(attempt.client, attempt.cancellation.token);
		this.assertCurrent(attempt);
		const creating = client.createSession({
			clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
			configDirectory: this._home.home.fsPath,
			enableConfigDiscovery: false,
			state: {
				enableCrossSessionStore: false,
				infiniteSessions: { enabled: false },
				memory: { enabled: false },
			},
			github: {
				fetchManagedSettings: true,
				telemetryEnabled: false,
			},
			tools: {
				availableTools: [],
			},
			mcp: {
				disabledServers: ['github-mcp-server'],
			},
			extensions: {
				enabled: false,
			},
			canvases: {
				requestRenderer: false,
			},
			git: {
				enableHostGitOperations: false,
			},
		});
		let session: CopilotSession;
		try {
			session = await raceCancellationError(creating, attempt.cancellation.token);
		} catch (error) {
			if (isCancellationError(error)) {
				const lateSession = await creating.catch(cleanupError => {
					this._logService.error('[Copilot] Failed to create a Microsoft setup session after cancellation', cleanupError);
					return undefined;
				});
				if (lateSession) {
					try {
						await lateSession.disconnect();
					} finally {
						await client.deleteSession(lateSession.sessionId);
					}
				}
			}
			throw error;
		}
		try {
			this.assertCurrent(attempt);
		} catch (error) {
			await session.disconnect();
			await client.deleteSession(session.sessionId);
			throw error;
		}
		attempt.session = session;
		return session;
	}

	requireReady(): ReadyAccountContext {
		const state = this.state.get();
		if (state.kind !== 'ready') {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Authenticate an offered Copilot resource before continuing.', { resources: this.getProtectedResources() });
		}
		return state;
	}

	isAuthenticationSession(sessionId: string): boolean {
		return this._attempt?.session?.sessionId === sessionId;
	}

	getSession(context: ReadyAccountContext, client: Promise<AccountClient>): Promise<CopilotSession> {
		return this._sessionRestoration.queue(async () => {
			this.assertSelected(context);
			const session = this._attempt?.session ?? await this.restore(context, client);
			this.assertSelected(context);
			return session;
		});
	}

	private assertSelected(context: ReadyAccountContext): void {
		const state = this.state.get();
		if (state.kind !== 'ready') {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The selected Copilot account is no longer available.');
		}
		if (state !== context) {
			throw new CancellationError();
		}
	}

	/** Re-establishes the saved service account after the runtime connection is replaced. */
	private async restore(context: ReadyAccountContext, client: Promise<AccountClient>): Promise<CopilotSession> {
		const attempt: ILoginAttempt = { client, entraAccountId: context.entraAccountId, cancellation: new CancellationTokenSource() };
		this._attempt = attempt;
		this._accountClient = client;
		const operation = (async () => {
			await raceCancellationError(attempt.client, attempt.cancellation.token);
			this.assertCurrent(attempt);
			const base = await this.authenticateAccount(attempt, { kind: 'entra', interaction: 'silentOnly' });
			if (!base) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The selected Microsoft account is no longer available.');
			}
			attempt.baseAccountId = base.accountId;
			this._savedEntraBaseAccountIds.add(base.accountId);
			if (this._selectedBaseAccountId && this._selectedBaseAccountId !== base.accountId) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The selected Microsoft account changed while restoring the Copilot service.');
			}
			this._selectedBaseAccountId = base.accountId;
			const restored = await this.authenticateService(attempt, base.accountId, context.choice.service);
			if (!restored || !sameServiceAccount(toServiceChoice(restored), context.choice) || restored.accountId !== context.choice.accountId) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The selected Copilot service is no longer available.');
			}
			const session = await this.createSetupSession(attempt);
			await this.activate(session, context.choice);
			this.assertCurrent(attempt);
			return session;
		})();
		attempt.operation = operation;
		try {
			return await operation;
		} catch (error) {
			await this.abandon(attempt, error instanceof ProtocolError ? 'discovery' : undefined);
			throw error;
		} finally {
			attempt.operation = undefined;
		}
	}

	async authenticateSession(session: CopilotSession, client: AccountClient, context: ReadyAccountContext, token: CancellationToken): Promise<void> {
		await this.getSession(context, Promise.resolve(client));
		const attempt = this._attempt;
		if (!attempt || token.isCancellationRequested) {
			throw new CancellationError();
		}
		this.assertCurrent(attempt);
		const store = new DisposableStore();
		const cancellation = store.add(new CancellationTokenSource(token));
		store.add(attempt.cancellation.token.onCancellationRequested(() => cancellation.cancel()));
		try {
			await raceCancellationError(session.rpc.account.setActive({ accountId: context.choice.accountId }), cancellation.token);
			const active = await raceCancellationError(readActiveAccount(session), cancellation.token);
			if (!sameServiceAccount(toServiceChoice(active), context.choice) || active.accountId !== context.choice.accountId) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, localize('copilot.conversationLoginMismatch', "The runtime did not select the chosen Copilot account for this conversation."));
			}
			this.assertCurrent(attempt);
			if (cancellation.token.isCancellationRequested || this.state.get() !== context) {
				throw new CancellationError();
			}
		} finally {
			store.dispose();
		}
	}

	reset(client?: () => Promise<AccountClient>): Promise<void> {
		this._state.set({ kind: 'legacy' }, undefined);
		const attempt = this._attempt;
		this._attempt = undefined;
		attempt?.cancellation.dispose(true);
		const release = attempt ? this.release(attempt) : this._releasing ?? Promise.resolve();
		const resetting = (async () => {
			await attempt?.operation?.catch(() => undefined);
			await release;
			await this.logoutSavedAccounts(client);
			this._selectedBaseAccountId = undefined;
		})().finally(() => {
			if (this._releasing === resetting) {
				this._releasing = undefined;
			}
		});
		this._releasing = resetting;
		return resetting;
	}

	releaseSession(): Promise<void> {
		const attempt = this._attempt;
		this._attempt = undefined;
		attempt?.cancellation.dispose(true);
		if (!attempt) {
			return this._releasing ?? Promise.resolve();
		}
		const release = this.release(attempt);
		return Promise.all([release, attempt.operation?.catch(error => {
			if (!isCancellationError(error)) {
				this._logService.error('[Copilot] Failed to stop Microsoft account operation', error);
			}
		})]).then(() => undefined);
	}

	private release(attempt: ILoginAttempt): Promise<void> {
		if (!attempt.session) {
			return Promise.resolve();
		}
		const session = attempt.session;
		attempt.session = undefined;
		const releasing = (async () => {
			try {
				await session.disconnect();
			} finally {
				await (await attempt.client).deleteSession(session.sessionId);
			}
		})().finally(() => {
			if (this._releasing === releasing) {
				this._releasing = undefined;
			}
		});
		this._releasing = releasing;
		return releasing;
	}

	private async logoutSavedAccounts(clientFactory?: () => Promise<AccountClient>): Promise<void> {
		if (!this._savedEntraBaseAccountIds.size) {
			this._savedEntraBaseAccountIds.clear();
			return;
		}
		const clientPromise = clientFactory?.() ?? this._accountClient;
		if (!clientPromise) {
			this._savedEntraBaseAccountIds.clear();
			return;
		}
		this._accountClient = clientPromise;
		const client = await clientPromise;
		const accounts = await client.rpc.account.list();
		const baseAccountIds = new Set(this._savedEntraBaseAccountIds);
		const ownedAccounts = accounts.filter(account => baseAccountIds.has(account.accountId) || account.derivedFrom && baseAccountIds.has(account.derivedFrom))
			.sort((first, second) => Number(baseAccountIds.has(first.accountId)) - Number(baseAccountIds.has(second.accountId)));
		const errors: Error[] = [];
		for (const account of ownedAccounts) {
			try {
				await client.rpc.account.logout({ accountId: account.accountId });
			} catch (error) {
				errors.push(error instanceof Error ? error : new Error(String(error)));
			}
		}
		if (errors.length) {
			throw new AggregateError(errors, 'Failed to remove all saved Microsoft accounts.');
		}
		this._savedEntraBaseAccountIds.clear();
	}

	private async acquire(request: EntraTokenProviderArgs, cancellation: Parameters<EntraTokenProvider>[1]): Promise<EntraTokenProviderResult> {
		const resource = copilotEntraResourceForRequest(request);
		const attempt = this._attempt;
		const isCancelled = () => cancellation.isCancellationRequested || attempt?.cancellation.token.isCancellationRequested;
		if (isCancelled()) {
			return { kind: 'cancelled' };
		}
		// The runtime checks both services at every sign-in and cannot be told which one is wanted.
		// A Microsoft 365 Copilot session uses the GitHub token for nothing, so that check is declined.
		const selected = this.state.get();
		if (selected.kind === 'ready' && selected.choice.service === 'm365' && resource && copilotServiceForResource(resource.resource) === 'github') {
			return { kind: 'unavailable' };
		}
		if (!attempt || request.clientId !== this.authentication!.options.clientId || request.accountId && request.accountId !== attempt.entraAccountId) {
			return this.authentication!.options.tokenProvider!(request, cancellation);
		}
		const store = new DisposableStore();
		const changed = Event.toPromise(Event.filter(this._authenticationService.onDidAuthenticate ?? Event.None, event => event.resource === resource?.resource), store);
		try {
			const result = await this.authentication!.options.tokenProvider!(request, cancellation);
			if (isCancelled()) {
				return { kind: 'cancelled' };
			}
			const state = this.state.get();
			// A client supplies a new credential a moment after it is asked for one. A ready conversation waits for that for its
			// own service, as discovery and activation do, so that a request that meets an expired credential does not fail.
			const awaitsClient = state.kind === 'discovering' || state.kind === 'activating' || state.kind === 'ready' && resource?.resource === state.choice.resource;
			if (result.kind !== 'unavailable' || !resource || !awaitsClient) {
				return result;
			}
			await raceCancellation(raceCancellation(raceTimeout(changed, CREDENTIAL_WAIT_MS), cancellation), attempt.cancellation.token);
			return isCancelled() ? { kind: 'cancelled' } : this.authentication!.options.tokenProvider!(request, cancellation);
		} finally {
			store.dispose();
		}
	}

	private async discover(client: Promise<AccountClient>, entraAccountId: string): Promise<void> {
		const attempt: ILoginAttempt = { client, entraAccountId, cancellation: new CancellationTokenSource() };
		this._attempt = attempt;
		this._accountClient = client;
		this._state.set({ kind: 'discovering', entraAccountId }, undefined);
		const operation = (async () => {
			const outcome = await this.login(attempt);
			this.assertCurrent(attempt);
			if (outcome.kind === 'ready') {
				await this.select(attempt, outcome.choice);
			} else {
				attempt.choices = outcome.choices;
				this._state.set({ ...outcome, entraAccountId }, undefined);
			}
		})();
		attempt.operation = operation;
		try {
			await operation;
		} catch (error) {
			await this.abandon(attempt, 'discovery');
			throw error;
		} finally {
			attempt.operation = undefined;
		}
	}

	/** Saves the host Entra identity, then probes each supported inference service without selecting one. */
	private async login(attempt: ILoginAttempt): Promise<LoginOutcome> {
		const base = await this.authenticateAccount(attempt, { kind: 'entra', interaction: 'silentOnly' });
		if (!base) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The Microsoft account could not be authenticated.');
		}
		attempt.baseAccountId = base.accountId;
		this._savedEntraBaseAccountIds.add(base.accountId);
		this._selectedBaseAccountId = base.accountId;
		this.assertCurrent(attempt);
		const services: readonly ICopilotServiceChoice['service'][] = ['github', 'm365'];
		const accounts = await Promise.all(services.map(service => this.authenticateService(attempt, base.accountId, service)));
		const choices: ICopilotServiceChoice[] = [];
		for (const account of accounts) {
			this.assertCurrent(attempt);
			if (account) {
				choices.push(toServiceChoice(account));
			}
		}
		if (!choices.length) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'No Copilot service is available for this Microsoft account.');
		}
		attempt.choices = choices;
		return choices.length === 1 ? { kind: 'ready', choice: choices[0] } : { kind: 'choiceRequired', choices };
	}

	private async authenticateService(attempt: ILoginAttempt, baseAccountId: string, service: ICopilotServiceChoice['service']): Promise<RuntimeAccount | undefined> {
		const account = await this.authenticateAccount(attempt, service === 'github'
			? { kind: 'entraEmu', baseAccountId, interaction: 'silentOnly' }
			: { kind: 'microsoft365Copilot', baseAccountId });
		if (!account) {
			return undefined;
		}
		if (account.derivedFrom !== baseAccountId || account.kind !== (service === 'github' ? 'entraEmu' : 'microsoft365Copilot')) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The runtime returned a Copilot account for a different Microsoft identity or service.');
		}
		return account;
	}

	private async authenticateAccount(attempt: ILoginAttempt, request: AccountAuthenticateBeginRequest): Promise<RuntimeAccount | undefined> {
		const client = await raceCancellationError(attempt.client, attempt.cancellation.token);
		this.assertCurrent(attempt);
		const begin = client.rpc.account.authenticate.begin(request);
		let flowId: string;
		try {
			flowId = (await raceCancellationError(begin, attempt.cancellation.token)).flowId;
		} catch (error) {
			if (isCancellationError(error)) {
				const lateFlow = await begin.catch(() => undefined);
				if (lateFlow) {
					await this.cancelAuthenticationFlow(client, lateFlow.flowId);
				}
			}
			throw error;
		}

		let terminal = false;
		let cancelPromise: Promise<void> | undefined;
		const cancelFlow = () => cancelPromise ??= this.cancelAuthenticationFlow(client, flowId);
		try {
			for (; ;) {
				this.assertCurrent(attempt);
				const advancing = client.rpc.account.authenticate.advance({ flowId });
				let step: AccountAuthenticateStep;
				try {
					step = await raceCancellationError(advancing, attempt.cancellation.token);
				} catch (error) {
					if (isCancellationError(error)) {
						await cancelFlow();
						const lateStep = await advancing.catch(() => undefined);
						if (lateStep?.kind === 'completed') {
							await this.logoutAccount(client, lateStep.account.accountId);
						}
					}
					throw error;
				}
				if (step.kind === 'plaintext-consent-required') {
					const declined = await raceCancellationError(client.rpc.account.authenticate.advance({ flowId, allowPlaintext: false }), attempt.cancellation.token);
					terminal = true;
					if (declined.kind === 'completed') {
						await this.logoutAccount(client, declined.account.accountId);
					}
					throw new Error(declined.kind === 'failed' ? declined.message || 'The Microsoft credential could not be stored securely.' : 'The runtime did not honor the declined plaintext-storage request.');
				}
				if (step.kind === 'completed') {
					terminal = true;
					if (request.kind === 'entra') {
						this._savedEntraBaseAccountIds.add(step.account.accountId);
					}
					this.assertCurrent(attempt);
					return step.account;
				}
				if (step.kind === 'failed') {
					terminal = true;
					if (step.reason === 'unavailable' || step.reason === 'tenant-denied') {
						return undefined;
					}
					throw new Error(step.message || `Microsoft account authentication failed (${step.reason}).`);
				}
				if (step.kind === 'open-url' || step.kind === 'device-code') {
					throw new Error('The runtime requested an unsupported authentication interaction.');
				}
			}
		} finally {
			if (!terminal) {
				await cancelFlow();
			}
		}
	}

	private async cancelAuthenticationFlow(client: AccountClient, flowId: string): Promise<void> {
		try {
			await client.rpc.account.authenticate.cancel({ flowId });
		} catch (error) {
			this._logService.error('[Copilot] Failed to cancel Microsoft account authentication flow', error);
		}
	}

	private async logoutAccount(client: AccountClient, accountId: string): Promise<void> {
		await client.rpc.account.logout({ accountId });
	}

	private async removeUnselectedAccounts(attempt: ILoginAttempt, selectedAccountId: string): Promise<void> {
		const client = await raceCancellationError(attempt.client, attempt.cancellation.token);
		const unselected = [...(attempt.choices ?? [])].map(choice => choice.accountId).filter(accountId => accountId !== selectedAccountId);
		await Promise.all(unselected.map(accountId => this.logoutAccount(client, accountId)));
	}

	/** Releases a failed attempt; when it still owns the context, a given stage reports the failure. */
	private async abandon(attempt: ILoginAttempt, stage: 'discovery' | undefined): Promise<void> {
		if (this._attempt === attempt) {
			this._attempt = undefined;
			attempt.cancellation.dispose(true);
			if (stage) {
				this._state.set({ kind: 'error', entraAccountId: attempt.entraAccountId, stage }, undefined);
			}
		}
		await this.release(attempt).catch(cleanupError => this._logService.error('[Copilot] Failed to release rejected Microsoft login', cleanupError));
	}

	private assertCurrent(attempt: ILoginAttempt): void {
		if (this._attempt !== attempt || attempt.cancellation.token.isCancellationRequested || this._store.isDisposed) {
			throw new CancellationError();
		}
	}

	override dispose(): void {
		void this.reset().catch(error => this._logService.error('[Copilot] Failed to release Microsoft login', error));
		super.dispose();
	}
}

function toServiceChoice(account: RuntimeAccount): ICopilotServiceChoice {
	const service = account.kind === 'entraEmu' ? 'github' : account.kind === 'microsoft365Copilot' ? 'm365' : undefined;
	const resource = service && copilotEntraResources.get(service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience);
	if (!service || !resource || !account.accountId || !account.host || !account.login || !account.derivedFrom) {
		throw new Error('The runtime returned an unsupported Microsoft service choice.');
	}
	return { service, resource, accountId: account.accountId, host: account.host, accountName: account.login };
}

function resourceForChoice(choice: ICopilotServiceChoice): ProtectedResourceMetadata {
	const audience = choice.service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience;
	return { resource: choice.resource, resource_name: choice.service === 'github' ? localize('copilot.githubResource', "GitHub Copilot") : localize('copilot.microsoftResource', "Microsoft 365 Copilot"), authorization_servers: [copilotEntraAuthorizationServer], scopes_supported: [`${audience}/${choice.service === 'github' ? 'user_impersonation' : '.default'}`], required: false };
}

async function readActiveAccount(session: CopilotSession): Promise<RuntimeAccount> {
	const account = await session.rpc.account.getActive();
	if (!account?.derivedFrom) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The runtime did not confirm an active derived Copilot account.');
	}
	return account;
}

async function confirmAccount(session: CopilotSession, choice: ICopilotServiceChoice): Promise<void> {
	const active = toServiceChoice(await readActiveAccount(session));
	if (active.accountId !== choice.accountId || !sameServiceAccount(active, choice)) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The runtime did not confirm the intended Copilot account and service.');
	}
}

function sameServiceAccount(first: ICopilotServiceChoice, second: ICopilotServiceChoice): boolean {
	return sameService(first, second) && first.accountName === second.accountName;
}

function sameService(first: ICopilotServiceChoice, second: ICopilotServiceChoice): boolean {
	return first.resource === second.resource && first.host === second.host && first.service === second.service;
}
