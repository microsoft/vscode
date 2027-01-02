/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fetchAuthorizationServerMetadata } from '../../../../../../base/common/oauth.js';
import { compareBy, numberComparator } from '../../../../../../base/common/arrays.js';
import { findFirstMin } from '../../../../../../base/common/arraysFind.js';
import { SequencerByKey } from '../../../../../../base/common/async.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { match } from '../../../../../../base/common/glob.js';
import { StringSHA1 } from '../../../../../../base/common/hash.js';
import { StopWatch } from '../../../../../../base/common/stopwatch.js';
import { URI } from '../../../../../../base/common/uri.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { isObject } from '../../../../../../base/common/types.js';
import type { AuthenticateResult } from '../../../../../../platform/agentHost/common/agent.js';
import { readAgentModelByokIdentifier } from '../../../../../../platform/agentHost/common/agentModelByokMeta.js';
import { IAgentHostMcpOAuthMetadataService } from '../../../../../../platform/agentHost/common/agentHostMcpOAuthMetadataService.js';
import { copilotEntraDiscoveryResource, copilotEntraResources, copilotServiceForResource } from '../../../../../../platform/agentHost/common/copilotEntraAuthentication.js';
import { AgentHostAuthenticationPendingError } from '../../../../../../platform/agentHost/common/agentHostAdvertisedAuthentication.js';
import { agentEntitlementHintMeta, readAgentEntitlementHint, type IAgentEntitlementHint } from '../../../../../../platform/agentHost/common/meta/agentEntitlementHintMeta.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID, type IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { deriveGitHubEndpoints } from '../../../../../../platform/github/common/githubEndpoints.js';
import { gitHubCopilotResource } from '../../../../../../platform/agentHost/common/githubEndpoints.js';
import { MODEL_ROUTER_MODEL_SOURCE_FORMAT } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { type McpAuthRequirement, type McpOAuthClient, type ModelSelection, type ModelSource, type ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { getAuthenticateTargetIdentity, type AuthenticateTarget, type McpServerAuthenticateTarget } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { AuthRequiredReason } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { copilotConnectorsScope, copilotCredentialBaselineScopes } from '../../../../../../platform/github/common/connectors/connectors.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { type AgentInfo, type SessionModelInfo } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { localize } from '../../../../../../nls.js';
import { IAuthenticationMcpAccessService } from '../../../../../services/authentication/browser/authenticationMcpAccessService.js';
import { IAuthenticationMcpService } from '../../../../../services/authentication/browser/authenticationMcpService.js';
import { IAuthenticationMcpUsageService } from '../../../../../services/authentication/browser/authenticationMcpUsageService.js';
import { AuthenticationSession, getDynamicAuthenticationProviderId, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { IDynamicAuthenticationProviderStorageService } from '../../../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { agentHostMcpLoginHintsSection, type IAgentHostMcpLoginHints } from '../../../../mcp/common/mcpConfiguration.js';
import { CHAT_SETUP_ACTION_ID } from '../../actions/chatActions.js';
import { ChatSetupSource, IChatSetupCommandOptions, IChatSetupResult } from '../../chatSetup/chatSetup.js';
import { reportAgentHostAuthRecovery, reportAgentHostAuthSignInResult, type AgentHostAuthSignInData, type AgentHostAuthTrigger } from './agentHostAuthTelemetry.js';

/**
 * Stable identity for an agent-host MCP server, used as the key for
 * remembered authentication (allowed-server access, account preference and
 * usage). Agent-host customization ids are **not** stable across reloads —
 * bare/top-level ids embed the agent-host session id, and synced child ids
 * embed a per-sync nonce — so keying remembered auth on them orphans the
 * grant on every reload. Instead we key on the session's host `authority`
 * plus the server `name` and its resource `url`, all of which are stable
 * for a given server across sessions and reloads.
 */
export function agentHostMcpServerId(authority: string, serverName: string, resourceUrl: string): string {
	return `agent-host-mcp:${authority}/${encodeURIComponent(serverName)}/${encodeURIComponent(resourceUrl)}`;
}

/**
 * Whether creating a session with the selected model requires the agent's protected-resource authentication.
 * @param registered The host's registered model sources. Their models are called with the user's own credential,
 * except a model router's: it has no credential of its own, and both its routing decision and the models it routes to are the agent's.
 */
export function modelRequiresAgentAuthentication(agent: AgentInfo | undefined, model: ModelSelection | undefined, registered: readonly ModelSource[] = []): boolean {
	if (!agent?.protectedResources?.length) {
		return false;
	}
	const requiresAuthentication = agent.protectedResources.some(resource => resource.required !== false);
	// Only a registered source's models are the user's own: a registered source has a registration, and the agent's own sources don't.
	const isUserProvided = (candidate: SessionModelInfo) => readAgentModelByokIdentifier(candidate) !== undefined
		|| (candidate.modelSourceId !== undefined && registered.some(source => source.id === candidate.modelSourceId && source.provider === agent.provider
			&& source.registration !== undefined && source.registration.format !== MODEL_ROUTER_MODEL_SOURCE_FORMAT));
	if (!agent.models.some(isUserProvided)) {
		return requiresAuthentication;
	}
	if (!model) {
		return true;
	}
	const selectedModel = agent.models.find(candidate => candidate.id === model.id);
	return !selectedModel || !isUserProvided(selectedModel);
}

function assertAuthenticationAccepted(result: unknown): void {
	if (isObject(result) && (result as Partial<AuthenticateResult>).authenticated === false) {
		throw new Error(localize('agentHost.credentialRejected', "The agent host did not accept the authentication credential."));
	}
}

interface IForwardedAuthenticationIdentity {
	readonly sessionId: string;
	readonly accountId: string;
}

/**
 * Tracks the last bearer token pushed to a given agent host connection
 * for each protected resource, so that redundant `authenticate` RPCs can
 * be suppressed when neither the resource nor the token has changed.
 *
 * One instance per connection. Owned by the contribution that drives
 * authentication for that connection so the cache is dropped naturally
 * when the connection is disposed.
 */
export class AgentHostAuthTokenCache {
	private readonly _completedTokens = new Map<string, { readonly credentialKey?: string; readonly identity?: IForwardedAuthenticationIdentity }>();
	private readonly _pendingAuthentications = new Map<string, { readonly credentialKey: string; readonly promise: Promise<void>; readonly identity?: IForwardedAuthenticationIdentity }>();
	private readonly _keyGenerations = new Map<string, number>();
	private readonly _rejectedSessions = new Map<string, RejectedAuthenticationSession>();
	private _globalGeneration = 0;

	/**
	 * Forwards a token once per resource/scope/target combination. Same-token callers share
	 * and await an in-flight authentication.
	 */
	async authenticate(resource: string, scopes: readonly string[] | undefined, token: string, authenticate: () => Promise<unknown>, accountId?: string, entitlement?: IAgentEntitlementHint, target?: AuthenticateTarget, identity?: IForwardedAuthenticationIdentity, idToken?: string): Promise<boolean> {
		const credentialKey = JSON.stringify([token, accountId, entitlement?.trackingId, entitlement?.sku, idToken]);
		const key = this._key(resource, scopes, target);
		const globalGeneration = this._globalGeneration;
		const keyGeneration = this._keyGenerations.get(key) ?? 0;
		const pending = this._pendingAuthentications.get(key);
		if (pending) {
			if (pending.credentialKey === credentialKey) {
				await pending.promise;
				if (!this._isCurrentGeneration(key, globalGeneration, keyGeneration)) {
					throw new CancellationError();
				}
				this._completedTokens.set(key, { credentialKey, identity });
				return false;
			}

			try {
				await pending.promise;
			} catch {
				// The newer token gets its own attempt regardless of the previous result.
			}
			if (!this._isCurrentGeneration(key, globalGeneration, keyGeneration)) {
				throw new CancellationError();
			}
			return this.authenticate(resource, scopes, token, authenticate, accountId, entitlement, target, identity, idToken);
		}

		if (this._completedTokens.get(key)?.credentialKey === credentialKey) {
			this._completedTokens.set(key, { credentialKey, identity });
			return false;
		}

		const promise = (async () => {
			assertAuthenticationAccepted(await authenticate());
			if (!this._isCurrentGeneration(key, globalGeneration, keyGeneration)) {
				throw new CancellationError();
			}
			this._completedTokens.set(key, { credentialKey, identity });
		})();
		this._pendingAuthentications.set(key, { credentialKey, promise, identity });
		try {
			await promise;
			return true;
		} finally {
			if (this._pendingAuthentications.get(key)?.promise === promise) {
				this._pendingAuthentications.delete(key);
			}
		}
	}

	/**
	 * Clear the cached token for a specific resource/scope pair, a whole resource,
	 * or all resources if no argument is given. Call after a failed `authenticate`
	 * RPC or when the agent host process restarts.
	 */
	clear(resource?: string, scopes?: readonly string[]): void {
		if (resource !== undefined) {
			if (scopes !== undefined) {
				const key = this._key(resource, scopes);
				this._invalidateKey(key);
				this._completedTokens.delete(key);
				this._pendingAuthentications.delete(key);
				return;
			}
			const prefix = `${resource}\x00`;
			const keys = new Set([...this._completedTokens.keys(), ...this._pendingAuthentications.keys(), ...this._keyGenerations.keys()]);
			for (const key of keys) {
				if (key.startsWith(prefix)) {
					this._invalidateKey(key);
					this._completedTokens.delete(key);
					this._pendingAuthentications.delete(key);
				}
			}
		} else {
			this._globalGeneration++;
			this._completedTokens.clear();
			this._pendingAuthentications.clear();
			this._keyGenerations.clear();
			this._rejectedSessions.clear();
		}
	}

	getSessionId(resource: string, scopes: readonly string[] | undefined): string | undefined {
		const key = this._key(resource, scopes);
		return (this._pendingAuthentications.get(key)?.identity ?? this._completedTokens.get(key)?.identity)?.sessionId;
	}

	getAccountId(resource: string, scopes: readonly string[] | undefined): string | undefined {
		const key = this._key(resource, scopes);
		return (this._pendingAuthentications.get(key)?.identity ?? this._completedTokens.get(key)?.identity)?.accountId;
	}

	/** Allows a retry while retaining sign-out ownership. */
	invalidate(resource: string, scopes: readonly string[] | undefined): void {
		const key = this._key(resource, scopes);
		const previous = this._pendingAuthentications.get(key) ?? this._completedTokens.get(key);
		this.clear(resource, scopes ?? []);
		if (previous?.identity) {
			this._completedTokens.set(key, { identity: previous.identity });
		}
	}

	rejectSession(resource: string, scopes: readonly string[] | undefined, session: AuthenticationSession): void {
		const key = this._key(resource, scopes);
		const previous = this._rejectedSessions.get(key);
		const tokenHashes = new Set(previous?.accountId === session.account.id ? previous.tokenHashes : undefined);
		tokenHashes.add(authenticationTokenHash(session.accessToken));
		this._rejectedSessions.set(key, { id: session.id, accessToken: session.accessToken, accountId: session.account.id, tokenHashes });
	}

	getRejectedSession(resource: string, scopes: readonly string[] | undefined): RejectedAuthenticationSession | undefined {
		return this._rejectedSessions.get(this._key(resource, scopes));
	}

	clearRejectedSession(resource: string, scopes: readonly string[] | undefined): void {
		this._rejectedSessions.delete(this._key(resource, scopes));
	}

	private _invalidateKey(key: string): void {
		this._keyGenerations.set(key, (this._keyGenerations.get(key) ?? 0) + 1);
	}

	private _isCurrentGeneration(key: string, globalGeneration: number, keyGeneration: number): boolean {
		return this._globalGeneration === globalGeneration && (this._keyGenerations.get(key) ?? 0) === keyGeneration;
	}

	private _key(resource: string, scopes: readonly string[] | undefined, target?: AuthenticateTarget): string {
		return `${resource}\x00${JSON.stringify([[...new Set(scopes)].sort(), ...(target ? getAuthenticateTargetIdentity(target) : [])])}`;
	}
}

type AuthenticationSessionResolution =
	| { readonly kind: 'resolved'; readonly providerId: string; readonly session: AuthenticationSession; readonly match: 'exact' | 'superset'; readonly entitlement?: IAgentEntitlementHint }
	/** `accountMismatch` is set when the preferred account cannot satisfy the resource but other accounts are signed in. */
	| { readonly kind: 'signedOut'; readonly accountMismatch?: true }
	| { readonly kind: 'unavailable'; readonly reason: 'provider' | 'sessions' };

interface RejectedAuthenticationSession {
	readonly id: string;
	readonly accessToken: string;
	readonly accountId: string;
	readonly tokenHashes: ReadonlySet<string>;
}

function authenticationTokenHash(token: string): string {
	const hash = new StringSHA1();
	hash.update(token);
	return hash.digest();
}

function isAuthenticationSessionCandidate(session: AuthenticationSession, rejectedSession: RejectedAuthenticationSession | null): boolean {
	return rejectedSession === null || (session.account.id === rejectedSession.accountId && !rejectedSession.tokenHashes.has(authenticationTokenHash(session.accessToken)));
}

/**
 * The default account's entitlement hint when the session belongs to the default account. Matched by
 * account rather than session id, because a refreshed session replaces the default account's session.
 */
function defaultAccountEntitlement(defaultAccount: IDefaultAccount | null | undefined, providerId: string, session: AuthenticationSession): IAgentEntitlementHint | undefined {
	if (defaultAccount?.authenticationProvider.id !== providerId || session.account.label !== defaultAccount.accountName) {
		return undefined;
	}
	const data = defaultAccount.entitlementsData;
	return data?.analytics_tracking_id?.trim() && data.access_type_sku?.trim() ? { trackingId: data.analytics_tracking_id, sku: data.access_type_sku } : undefined;
}

function throwIfDefaultAccountChanged(service: IDefaultAccountService | undefined, account: IDefaultAccount | null | undefined): void {
	if (service && (service.currentDefaultAccount?.sessionId !== account?.sessionId
		|| service.currentDefaultAccount?.authenticationProvider.id !== account?.authenticationProvider.id)) {
		throw new CancellationError();
	}
}

export type AuthenticationSessionSelection =
	| { readonly kind: 'selected'; readonly session: AuthenticationSession; readonly match: 'exact' | 'superset' }
	| { readonly kind: 'none' }
	| { readonly kind: 'accountMismatch' };

export interface IAuthenticationAccountPreference {
	/** The preferred account, or `undefined` when it has no session among the candidates. */
	readonly accountId: string | undefined;
	/** Whether another account may be used when it is the only signed-in account. */
	readonly fallbackToSoleAccount: boolean;
}

/**
 * Selects the session that grants every requested scope with the fewest extra scopes. With a
 * preference, only the preferred account's sessions qualify. When that account cannot satisfy the
 * scopes, another account is chosen only if the preference allows falling back and it is the sole
 * signed-in account; otherwise using it would override the user's choice of account.
 */
export function selectAuthenticationSession(
	sessions: readonly AuthenticationSession[],
	requestedScopes: readonly string[],
	preference?: IAuthenticationAccountPreference,
): AuthenticationSessionSelection {
	const selected = selectNarrowestSession(preference ? sessions.filter(session => session.account.id === preference.accountId) : sessions, requestedScopes);
	if (selected || !preference?.fallbackToSoleAccount) {
		return selected ?? { kind: 'none' };
	}
	if (new Set(sessions.map(session => session.account.id)).size > 1) {
		return { kind: 'accountMismatch' };
	}
	return selectNarrowestSession(sessions, requestedScopes) ?? { kind: 'none' };
}

function selectNarrowestSession(sessions: readonly AuthenticationSession[], requestedScopes: readonly string[]): Extract<AuthenticationSessionSelection, { kind: 'selected' }> | undefined {
	const supersets = sessions
		.filter(session => requestedScopes.every(scope => session.scopes.includes(scope)))
		.map(session => ({ session, scopeCount: new Set(session.scopes).size }));
	const narrowest = findFirstMin(supersets, compareBy(candidate => candidate.scopeCount, numberComparator));
	return narrowest && {
		kind: 'selected',
		session: narrowest.session,
		match: narrowest.scopeCount === new Set(requestedScopes).size ? 'exact' : 'superset',
	};
}

/**
 * Returns a stable identity for an authentication challenge.
 */
function protectedResourceAuthenticationKey(resource: ProtectedResourceMetadata): string {
	return JSON.stringify([
		resource.resource,
		[...new Set(resource.scopes_supported ?? [])].sort(),
		resource.authorization_servers ?? [],
	]);
}

/**
 * Coordinates recovery from authentication challenges for one agent-host connection.
 */
export class AgentHostAuthenticationRecovery {
	private readonly _resentTokens = new Map<string, string>();
	/** The credential the last sign-in this recovery prompted for produced, per challenged resource. */
	private readonly _signedInTokens = new Map<string, string>();
	/**
	 * The credential whose sign-in prompt the user last closed. Challenges for it stay silent until a sign-in replaces
	 * it. Kept by {@link clear}, because closing the dialog is a decision about the credential, not the connection.
	 */
	private _dismissedToken: string | undefined;
	private readonly _pendingRecoveries = new Map<string, Promise<void>>();

	constructor(
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) { }

	clear(): void {
		this._resentTokens.clear();
		this._signedInTokens.clear();
		this._pendingRecoveries.clear();
	}

	/**
	 * @param reason Why the host challenged the resource, when it said.
	 */
	recover(accessor: ServicesAccessor, resource: ProtectedResourceMetadata, options: IAgentHostAuthenticationOptions, reason?: AuthRequiredReason): Promise<void> {
		const key = protectedResourceAuthenticationKey(resource);
		const pendingRecovery = this._pendingRecoveries.get(key);
		if (pendingRecovery) {
			return pendingRecovery;
		}

		const recovery = this._recover(accessor, key, resource, resolveAuthenticationOptions(accessor, options), reason)
			.finally(() => {
				if (this._pendingRecoveries.get(key) === recovery) {
					this._pendingRecoveries.delete(key);
				}
			});
		this._pendingRecoveries.set(key, recovery);
		return recovery;
	}

	private async _recover(accessor: ServicesAccessor, key: string, resource: ProtectedResourceMetadata, options: IResolvedAgentHostAuthenticationOptions, reason: AuthRequiredReason | undefined): Promise<void> {
		throwIfAuthenticationStale(options);
		const logService = accessor.get(ILogService);
		const authenticationService = accessor.get(IAuthenticationService);
		const defaultAccountService = accessor.get(IDefaultAccountService);
		const commandService = accessor.get(ICommandService);
		// Copilot's optional Microsoft requirements are answered only by a window whose account is Microsoft; other windows leave the choice to the one that is.
		// This holds whatever chat.agentHost.copilot.m365.enabled says: a window with the setting off has no way to take a host off a Microsoft account again, so it must not put it there.
		if (resource.required === false && (resource.resource === copilotEntraDiscoveryResource || isCopilotEntraServiceResource(resource))
			&& defaultAccountService.currentDefaultAccount?.authenticationProvider.id !== MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID) {
			return;
		}
		if (await options.renewAuthentication?.(resource)) {
			throwIfAuthenticationStale(options);
			logService.info(`${options.logPrefix} Renewed authentication for resource: ${resource.resource}`);
			return;
		}
		throwIfAuthenticationStale(options);
		const scopes = resource.scopes_supported ?? [];
		const quarantinePresent = options.authTokenCache?.getRejectedSession(resource.resource, scopes) !== undefined;
		const resolution = await resolveSessionForProtectedResource(authenticationService, defaultAccountService, logService, resource, options, null);
		throwIfAuthenticationStale(options);
		if (resolution.kind === 'signedOut') {
			this._resentTokens.delete(key);
			this._signedInTokens.delete(key);
		}
		if (resolution.kind !== 'resolved') {
			logAuthenticationSessionResolution(logService, options.logPrefix, resource.resource, resolution);
			reportAgentHostAuthRecovery(this._telemetryService, {
				trigger: 'hostChallenge',
				action: resolution.kind === 'signedOut' ? 'noSession' : 'defer',
				initialSessionMatch: resolution.kind === 'signedOut' ? 'none' : 'unavailable',
				quarantinePresent,
			});
			return;
		}
		const currentSession = resolution.session;
		const previousToken = this._resentTokens.get(key);
		const rejectedSession = options.authTokenCache?.getRejectedSession(resource.resource, scopes);
		const isQuarantined = rejectedSession?.tokenHashes.has(authenticationTokenHash(currentSession.accessToken)) === true;
		let candidateResolution: AuthenticationSessionResolution = resolution;
		if (isQuarantined || previousToken === currentSession.accessToken) {
			candidateResolution = await resolveSessionForProtectedResource(
				authenticationService,
				defaultAccountService,
				logService,
				resource,
				options,
				isQuarantined ? rejectedSession : { id: currentSession.id, accessToken: currentSession.accessToken, accountId: currentSession.account.id, tokenHashes: new Set([authenticationTokenHash(currentSession.accessToken)]) },
			);
			throwIfAuthenticationStale(options);
		}
		if (isQuarantined && candidateResolution.kind === 'unavailable') {
			logAuthenticationSessionResolution(logService, options.logPrefix, resource.resource, candidateResolution);
			reportAgentHostAuthRecovery(this._telemetryService, {
				trigger: 'hostChallenge',
				action: 'defer',
				initialSessionMatch: resolution.match,
				quarantinePresent,
			});
			return;
		}

		if (candidateResolution.kind === 'resolved' && (!isQuarantined || candidateResolution.session.accessToken !== previousToken)) {
			const session = candidateResolution.session;
			const isNewAlternative = session !== currentSession && !isQuarantined;
			if (isNewAlternative) {
				options.authTokenCache?.rejectSession(resource.resource, scopes, currentSession);
			}
			options.authTokenCache?.invalidate(resource.resource, scopes);
			if (await forwardAuthenticationToken(options, resource.resource, scopes, session, candidateResolution.providerId, candidateResolution.entitlement)) {
				this._resentTokens.set(key, session.accessToken);
				logService.info(`${options.logPrefix} Authenticating for resource: ${resource.resource}`);
				reportAgentHostAuthRecovery(this._telemetryService, {
					trigger: 'hostChallenge',
					action: session === currentSession ? 'forwardCurrent' : 'forwardAlternative',
					initialSessionMatch: resolution.match,
					quarantinePresent,
				});
			}
			return;
		}

		// Sign-in can only replace a credential of the provider it signs in, so other providers stay silent.
		if (resolution.providerId !== defaultAccountService.getDefaultAccountAuthenticationProvider().id) {
			reportAgentHostAuthRecovery(this._telemetryService, {
				trigger: 'hostChallenge',
				action: 'defer',
				initialSessionMatch: resolution.match,
				quarantinePresent,
			});
			return;
		}

		const challengedToken = candidateResolution.kind === 'resolved' ? candidateResolution.session.accessToken : currentSession.accessToken;
		const deferPrompt = (why: string) => {
			logService.info(`${options.logPrefix} Not prompting to sign in for ${resource.resource}: ${why}`);
			reportAgentHostAuthRecovery(this._telemetryService, {
				trigger: 'hostChallenge',
				action: 'defer',
				initialSessionMatch: resolution.match,
				quarantinePresent,
			});
		};
		// A challenge is never something the user started. A resource the host only needs on demand is signed in to
		// where it is used, such as the Sign In of a pull request artifact, rather than in a dialog.
		if (resource.required === false) {
			deferPrompt('the host only needs it on demand');
			return;
		}
		// Only the prompted credential: the current session may be an exact-scope one the host already rejected,
		// which stays resolvable after a sign-in replaces the broader fallback that was prompted for.
		if (this._dismissedToken === challengedToken) {
			deferPrompt('its sign-in was dismissed and no sign-in has replaced the credential since');
			return;
		}
		// Every credential the client could send was refused, including the one its last sign-in produced. A host that
		// is not asking for renewal then needs something signing in cannot grant, such as an organization's approval,
		// so prompting again would only repeat the dialog; the host's `expired` challenges still prompt.
		const signedInToken = this._signedInTokens.get(key);
		if (reason === AuthRequiredReason.Required && signedInToken !== undefined && (signedInToken === challengedToken || signedInToken === currentSession.accessToken)) {
			deferPrompt('the host still requires authentication after sign-in provided its credential');
			return;
		}

		options.authTokenCache?.invalidate(resource.resource, scopes);
		reportAgentHostAuthRecovery(this._telemetryService, {
			trigger: 'hostChallenge',
			action: 'prompt',
			initialSessionMatch: resolution.match,
			quarantinePresent,
		});
		const result = await forceAuthenticationInteractively(authenticationService, defaultAccountService, commandService, logService, this._telemetryService, resource, options, 'hostChallenge', challengedToken);
		throwIfAuthenticationStale(options);
		if (result.kind === 'dismissed') {
			this._dismissedToken = challengedToken;
			logService.info(`${options.logPrefix} Sign-in for ${resource.resource} was dismissed; challenges for its credential stay silent until a sign-in replaces it`);
			return;
		}
		if (result.kind !== 'signedIn') {
			return;
		}
		const interactiveSession = result.session;
		this._resentTokens.set(key, interactiveSession.accessToken);
		this._signedInTokens.set(key, interactiveSession.accessToken);
		if (interactiveSession.accessToken === challengedToken) {
			logService.info(`${options.logPrefix} Interactive authentication completed without a new token for ${resource.resource}`);
		}
	}
}

/**
 * Resolves an authentication session for a protected resource by trying each
 * authorization server in order. First attempts an exact scope match,
 * then falls back to finding the session whose scopes are the narrowest
 * superset of the requested scopes.
 */
export async function resolveSessionForResource(
	resourceServer: URI,
	authorizationServers: readonly string[],
	scopes: readonly string[],
	authenticationService: IAuthenticationService,
	logService: ILogService,
	logPrefix: string,
): Promise<AuthenticationSession | undefined> {
	const resolution = await resolveAuthenticationSessionForResource(
		resourceServer,
		authorizationServers,
		scopes,
		authenticationService,
		logService,
		logPrefix,
	);
	return resolution.kind === 'resolved' ? resolution.session : undefined;
}

/** Selects a session from the advertised authorization servers and scopes only; keep provider- and resource-specific rules out of here. */
async function resolveAuthenticationSessionForResource(
	resourceServer: URI,
	authorizationServers: readonly string[],
	scopes: readonly string[],
	authenticationService: IAuthenticationService,
	logService: ILogService,
	logPrefix: string,
	rejectedSession: RejectedAuthenticationSession | null = null,
	preferredSessionId?: string,
	defaultAccountService?: IDefaultAccountService,
): Promise<AuthenticationSessionResolution> {
	const defaultAccount = defaultAccountService?.currentDefaultAccount;
	let hasUnavailableProvider = false;
	let hasLoadingProvider = false;
	let accountMismatch = false;
	let scopedAcquisitionFailure: { readonly error: unknown } | undefined;
	const requestedSet = new Set(scopes);
	for (const server of authorizationServers) {
		const serverUri = URI.parse(server);
		let providerId: string | undefined;
		try {
			providerId = await authenticationService.getOrActivateProviderIdForServer(serverUri, resourceServer);
		} catch (error) {
			hasUnavailableProvider = true;
			hasLoadingProvider = true;
			logService.trace(`${logPrefix} Authentication provider is not ready for server: ${server}`, error);
			continue;
		}
		throwIfDefaultAccountChanged(defaultAccountService, defaultAccount);
		if (!providerId) {
			const declaredProvider = authenticationService.declaredProviders.find(provider =>
				!authenticationService.isAuthenticationProviderRegistered(provider.id)
				&& provider.authorizationServerGlobs?.some(glob => match(glob, serverUri.toString(true), { ignoreCase: true }))
			);
			if (declaredProvider) {
				hasUnavailableProvider = true;
				hasLoadingProvider = true;
				logService.trace(`${logPrefix} Authentication provider '${declaredProvider.id}' is not ready for server: ${server}`);
			} else {
				logService.trace(`${logPrefix} No authentication provider resolved for server: ${server}`);
			}
			continue;
		}
		logService.trace(`${logPrefix} Resolved auth provider '${providerId}' for server: ${server}`);

		// The default account (chosen via account preferences) decides which of the provider's accounts
		// to use. It is matched by account rather than session, because providers replace a session with
		// a new id on refresh before the default account catches up. An explicit preferred session takes precedence.
		const usesDefaultAccount = !preferredSessionId && defaultAccount?.authenticationProvider.id === providerId;
		if (!usesDefaultAccount) {
			let sessions: readonly AuthenticationSession[];
			try {
				// Try exact scope match first
				sessions = await authenticationService.getSessions(providerId, [...scopes], { authorizationServer: serverUri }, true);
			} catch (error) {
				hasUnavailableProvider = true;
				hasLoadingProvider ||= !authenticationService.isAuthenticationProviderRegistered(providerId);
				logService.trace(`${logPrefix} Authentication provider '${providerId}' is not ready to resolve sessions for server: ${server}`, error);
				continue;
			}
			throwIfDefaultAccountChanged(defaultAccountService, defaultAccount);
			const exactSession = sessions.find(session => scopes.every(scope => session.scopes.includes(scope))
				&& (!session.authorizationServer || isEqual(session.authorizationServer, serverUri))
				&& isAuthenticationSessionCandidate(session, rejectedSession) &&
				(!preferredSessionId || session.id === preferredSessionId));
			if (exactSession) {
				const entitlement = defaultAccountEntitlement(defaultAccount, providerId, exactSession);
				return {
					kind: 'resolved',
					providerId,
					session: exactSession,
					match: exactSession.scopes.every(scope => requestedSet.has(scope)) ? 'exact' : 'superset',
					...(entitlement ? { entitlement } : {}),
				};
			}
		}

		let allSessions: readonly AuthenticationSession[];
		try {
			// Fall back: get all sessions and find the narrowest superset of requested scopes
			allSessions = await authenticationService.getSessions(providerId, undefined, { authorizationServer: serverUri }, true);
		} catch (error) {
			hasUnavailableProvider = true;
			hasLoadingProvider ||= !authenticationService.isAuthenticationProviderRegistered(providerId);
			logService.trace(`${logPrefix} Authentication provider '${providerId}' is not ready to resolve sessions for server: ${server}`, error);
			continue;
		}
		throwIfDefaultAccountChanged(defaultAccountService, defaultAccount);
		const preferredIdentity = preferredSessionId || usesDefaultAccount
			? allSessions.find(session => session.id === (preferredSessionId ?? defaultAccount?.sessionId))
			: undefined;
		const preferredAccount = preferredIdentity?.account
			?? (usesDefaultAccount ? allSessions.find(session => session.account.label === defaultAccount.accountName)?.account : undefined);
		const preferredAccountId = preferredAccount?.id;
		if (preferredSessionId && !preferredAccountId) {
			logService.trace(`${logPrefix} Preferred authentication session '${preferredSessionId}' is unavailable for server: ${server}`);
			continue;
		}
		const selection = selectAuthenticationSession(
			// With a default account, its preference picks the account, so a rejected session only excludes itself.
			// When no scopes are requested, a session without scopes is an account placeholder rather than a credential.
			allSessions.filter(session => (scopes.length > 0 || session.scopes.length > 0) && (!session.authorizationServer || isEqual(session.authorizationServer, serverUri))
				&& (usesDefaultAccount
					? rejectedSession === null || !rejectedSession.tokenHashes.has(authenticationTokenHash(session.accessToken))
					: isAuthenticationSessionCandidate(session, rejectedSession))),
			scopes,
			preferredSessionId || usesDefaultAccount ? { accountId: preferredAccountId, fallbackToSoleAccount: usesDefaultAccount } : undefined,
		);
		if (selection.kind === 'selected') {
			const entitlement = defaultAccountEntitlement(defaultAccount, providerId, selection.session);
			return {
				kind: 'resolved', providerId, session: selection.session, match: selection.match,
				...(entitlement ? { entitlement } : {}),
			};
		}
		if (preferredIdentity) {
			// Without scopes a provider may list accounts with no usable token, so request this account's scoped token.
			const account = preferredIdentity.account;
			let sessions: readonly AuthenticationSession[];
			try {
				sessions = await authenticationService.getSessions(providerId, [...scopes], {
					account, authorizationServer: serverUri, silent: true,
				}, true);
			} catch (error) {
				// Another authorization server may still satisfy the resource; the first failure is rethrown if none does.
				scopedAcquisitionFailure ??= { error };
				logService.trace(`${logPrefix} Scoped session acquisition from provider '${providerId}' failed for server: ${server}`, error);
				continue;
			}
			throwIfDefaultAccountChanged(defaultAccountService, defaultAccount);
			const acquired = selectAuthenticationSession(sessions.filter(session => session.account.id === account.id
				&& (!session.authorizationServer || isEqual(session.authorizationServer, serverUri))
				&& (rejectedSession === null || !rejectedSession.tokenHashes.has(authenticationTokenHash(session.accessToken)))), scopes);
			if (acquired.kind === 'selected') {
				const entitlement = defaultAccountEntitlement(defaultAccount, providerId, acquired.session);
				return { kind: 'resolved', providerId, session: acquired.session, match: acquired.match, ...(entitlement ? { entitlement } : {}) };
			}
		}
		if (selection.kind === 'accountMismatch' && allSessions.some(session => scopes.every(scope => session.scopes.includes(scope)))) {
			accountMismatch = true;
			logService.trace(`${logPrefix} Default account cannot satisfy ${resourceServer.toString(true)} and other accounts are signed in for server: ${server}`);
		}
	}
	if (scopedAcquisitionFailure) {
		throw scopedAcquisitionFailure.error;
	}
	if (hasUnavailableProvider) {
		return { kind: 'unavailable', reason: hasLoadingProvider ? 'provider' : 'sessions' };
	}
	return accountMismatch ? { kind: 'signedOut', accountMismatch: true } : { kind: 'signedOut' };
}

export interface IAgentHostAuthenticateRequest {
	readonly target?: AuthenticateTarget;
	readonly resource: string;
	readonly scopes?: readonly string[];
	/** An empty token revokes the credential previously forwarded for this resource and scope set. */
	readonly token: string;
	/** The access token's remaining lifetime in seconds, when known. */
	readonly expiresIn?: number;
	readonly accountId?: string;
	/** The ID Token the provider issued with the access token, forwarded unchanged. */
	readonly idToken?: string;
	readonly _meta?: Record<string, unknown>;
}

export interface IAgentHostAuthenticationOptions {
	readonly authTokenCache?: AgentHostAuthTokenCache;
	readonly logPrefix: string;
	/** Prefer this signed-in session's account when several accounts can satisfy the resource. */
	readonly preferredSessionId?: string;
	readonly isCurrent?: () => boolean;
	/** Returns true after renewing a connection-owned credential, or false to use normal provider recovery. */
	readonly renewAuthentication?: (resource: ProtectedResourceMetadata) => Promise<boolean>;
	readonly authenticate: (request: IAgentHostAuthenticateRequest) => Promise<unknown>;
}

interface IResolvedAgentHostAuthenticationOptions extends IAgentHostAuthenticationOptions {
	readonly preferConnectorScopedSession: boolean;
}

interface IAgentHostAuthenticationForwardingOptions extends Pick<IAgentHostAuthenticationOptions, 'authTokenCache' | 'authenticate' | 'isCurrent'> {
	readonly target?: AuthenticateTarget;
}

interface IForwardedAuthenticationSession {
	readonly accessToken: string;
	readonly expiresAfter?: number;
	readonly id?: string;
	readonly account?: AuthenticationSession['account'];
	readonly authorizationServer?: URI;
	readonly idToken?: string;
}

function resolveAuthenticationOptions(accessor: ServicesAccessor, options: IAgentHostAuthenticationOptions): IResolvedAgentHostAuthenticationOptions {
	return {
		...options,
		preferConnectorScopedSession: accessor.get(IConfigurationService).getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) === true,
	};
}

export interface IAgentHostMcpAuthenticationOptionsBase {
	/** Echoes the host-advertised session URI and MCP customization id that issued the challenge, when known. */
	readonly target: McpServerAuthenticateTarget | undefined;
	readonly allowInteraction: boolean;
	readonly authTokenCache?: AgentHostAuthTokenCache;
	readonly logPrefix: string;
	readonly mcpServerId: string;
	readonly mcpServerName: string;
	/** The config entry's name, which may differ from its display label. */
	readonly configuredServerName?: string;
	/** User-configured account hints; these never bypass MCP access approval. */
	readonly loginHints?: IAgentHostMcpLoginHints;
	readonly mcpServerUrl: string;
	readonly oauthClient?: McpOAuthClient;
	readonly scopes: readonly string[];
	readonly authorizationServerMetadataFetcher?: typeof fetchAuthorizationServerMetadata;
	/**
	 * Identifies the agent host backing this MCP server so remembered-auth
	 * entries can be surfaced in their own section of the "Manage Trusted MCP
	 * Servers" picker. When set, the resolved host label (via
	 * {@link ILabelService.getHostLabel}) is recorded on the allowed-server
	 * entry. Omit for non-agent-host callers.
	 */
	readonly agentHost?: { readonly scheme: string; readonly authority: string };
	readonly authenticate: (request: IAgentHostAuthenticateRequest) => Promise<unknown>;
}

async function forwardAuthenticationToken(
	options: IAgentHostAuthenticationForwardingOptions,
	resource: string,
	scopes: readonly string[] | undefined,
	session: IForwardedAuthenticationSession | undefined,
	providerId?: string,
	entitlement?: IAgentEntitlementHint,
): Promise<boolean> {
	throwIfAuthenticationStale(options);
	const token = session?.accessToken ?? '';
	const rejectedSession = options.target ? undefined : options.authTokenCache?.getRejectedSession(resource, scopes);
	// The lookup may have started before this session was quarantined.
	if (rejectedSession?.tokenHashes.has(authenticationTokenHash(token))) {
		throw new CancellationError();
	}
	const request = {
		...toAuthenticateRequest(resource, scopes, session, providerId, entitlement),
		...(options.target ? { target: options.target } : {}),
	};
	if (options.authTokenCache) {
		const identity = session?.id && session.account ? { sessionId: session.id, accountId: session.account.id } : undefined;
		return options.authTokenCache.authenticate(resource, scopes ?? [], token, () => options.authenticate(request), request.accountId, readAgentEntitlementHint(request), options.target, identity, request.idToken);
	}
	assertAuthenticationAccepted(await options.authenticate(request));
	return true;
}

export function toAuthenticateRequest(
	resource: string,
	scopes: readonly string[] | undefined,
	session: IForwardedAuthenticationSession | undefined,
	providerId?: string,
	entitlement?: IAgentEntitlementHint,
): IAgentHostAuthenticateRequest {
	const expiresAfter = session?.expiresAfter;
	const accountId = providerId && session?.account?.id
		? JSON.stringify([providerId, session.account.id, session.authorizationServer?.toString()])
		: undefined;
	return {
		resource,
		scopes,
		token: session?.accessToken ?? '',
		...(expiresAfter !== undefined && Number.isInteger(expiresAfter) && expiresAfter > 0 ? { expiresIn: Math.ceil(expiresAfter / 1000) } : {}),
		...(accountId !== undefined ? { accountId } : {}),
		...(session?.idToken ? { idToken: session.idToken } : {}),
		...(entitlement ? { _meta: agentEntitlementHintMeta(entitlement) } : {}),
	};
}

/** Resolves initial authentication without mistaking an unavailable provider for a signed-out account. */
export async function resolveProtectedResourceAuthentication(
	accessor: ServicesAccessor,
	resource: ProtectedResourceMetadata,
	logPrefix: string,
): Promise<IAgentHostAuthenticateRequest | undefined> {
	const logService = accessor.get(ILogService);
	const resolution = await resolveExistingProtectedResourceSession(accessor, resource, logPrefix);
	if (resolution.kind === 'unavailable') {
		if (resolution.reason === 'provider') {
			throw new AgentHostAuthenticationPendingError(resource.resource);
		}
		logService.warn(`${logPrefix} Unable to resolve existing authentication sessions for ${resource.resource}; continuing without a credential`);
		return undefined;
	}
	if (resolution.kind === 'signedOut') {
		logAuthenticationSessionResolution(logService, logPrefix, resource.resource, resolution);
		return undefined;
	}
	return toAuthenticateRequest(resource.resource, resource.scopes_supported ?? [], resolution.session, resolution.providerId, resolution.entitlement);
}

/** Resolves existing authentication state without treating unavailable providers or session lookups as signed out. */
export async function resolveProtectedResourceAuthenticationState(accessor: ServicesAccessor, resource: ProtectedResourceMetadata, logPrefix: string): Promise<AuthenticationSessionResolution['kind']> {
	return (await resolveExistingProtectedResourceSession(accessor, resource, logPrefix)).kind;
}

function resolveExistingProtectedResourceSession(accessor: ServicesAccessor, resource: ProtectedResourceMetadata, logPrefix: string): Promise<AuthenticationSessionResolution> {
	return resolveSessionForProtectedResource(accessor.get(IAuthenticationService), accessor.get(IDefaultAccountService), accessor.get(ILogService), resource, {
		logPrefix,
		preferConnectorScopedSession: accessor.get(IConfigurationService).getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) === true,
	});
}

function throwIfAuthenticationStale(options: Pick<IAgentHostAuthenticationOptions, 'isCurrent'>): void {
	if (options.isCurrent?.() === false) {
		throw new CancellationError();
	}
}

/**
 * Resolves and forwards bearer tokens for the protected resources declared by
 * the agents currently published from an agent host.
 */
export async function authenticateProtectedResources(
	accessor: ServicesAccessor,
	agents: readonly AgentInfo[],
	options: IAgentHostAuthenticationOptions,
): Promise<void> {
	const authenticationService = accessor.get(IAuthenticationService);
	const defaultAccountService = accessor.get(IDefaultAccountService);
	const logService = accessor.get(ILogService);
	const resolvedOptions = resolveAuthenticationOptions(accessor, options);
	// Read once: a service remembered while this pass looks up a credential must not make it forward a second service.
	const rememberedService = defaultAccountService.currentDefaultAccount?.copilotService;
	for (const agent of agents) {
		const resources = agent.protectedResources ?? [];
		// With several named optional Microsoft service resources offered, the window forwards only the service remembered for the default account.
		const isOptionalService = (r: ProtectedResourceMetadata) => r.required === false && isCopilotEntraServiceResource(r);
		const choosesBetweenServices = resources.filter(r => isOptionalService(r) && !!r.resource_name).length > 1;
		for (const resource of resources) {
			if (choosesBetweenServices && isOptionalService(resource)) {
				if (!rememberedService || copilotServiceForResource(resource.resource) !== rememberedService) {
					continue;
				}
				// An earlier challenge answer may have sent this credential already; the host takes it as the choice only now, so it is sent again.
				resolvedOptions.authTokenCache?.invalidate(resource.resource, resource.scopes_supported);
			}
			await authenticateProtectedResourceWithServices(authenticationService, defaultAccountService, logService, resource, resolvedOptions);
		}
	}
}

function isCopilotEntraServiceResource(resource: ProtectedResourceMetadata): boolean {
	return [...copilotEntraResources.values()].includes(resource.resource);
}

export async function authenticateAgentProtectedResourcesWithToken(
	agents: readonly AgentInfo[],
	token: string,
	options: Pick<IAgentHostAuthenticationOptions, 'authTokenCache' | 'authenticate' | 'isCurrent'>,
): Promise<void> {
	for (const agent of agents) {
		await authenticateProtectedResourcesWithToken(agent.protectedResources ?? [], token, options);
	}
}

export async function authenticateProtectedResourcesWithToken(
	protectedResources: readonly ProtectedResourceMetadata[],
	token: string,
	options: Pick<IAgentHostAuthenticationOptions, 'authTokenCache' | 'authenticate' | 'isCurrent'>,
): Promise<void> {
	for (const resource of protectedResources) {
		await forwardAuthenticationToken(options, resource.resource, resource.scopes_supported, { accessToken: token });
	}
}

/**
 * Reconciles resources backed by an authentication session that was explicitly
 * removed.
 *
 * A removal event proves the provider is live and managing its sessions, which
 * is what makes an empty resolution trustworthy here -- unlike the polling path,
 * where "no token" cannot be distinguished from "not loaded yet". It does not,
 * however, prove the credential is gone: a provider may host several accounts,
 * and signing out of one leaves the others usable. Re-resolving keeps a partial
 * sign-out from revoking a credential the host still needs, which would restart
 * provider clients and move the Claude proxy port for no reason.
 *
 * Only resources the removed sessions could have satisfied are reconciled. One
 * provider commonly serves several resources with different scope sets (GitHub
 * serves both the Copilot and repository challenges), and a resource the removed
 * session never covered must not be re-evaluated against this client's view of
 * the world -- another client may be the one supplying its credential.
 */
export async function revokeAuthenticationForRemovedSessions(
	accessor: ServicesAccessor,
	agents: readonly AgentInfo[],
	providerId: string,
	removedSessions: readonly Pick<AuthenticationSession, 'id' | 'scopes'>[],
	options: IAgentHostAuthenticationOptions,
): Promise<void> {
	const authenticationService = accessor.get(IAuthenticationService);
	const defaultAccountService = accessor.get(IDefaultAccountService);
	const logService = accessor.get(ILogService);
	const resolvedOptions = resolveAuthenticationOptions(accessor, options);
	const reconciledResources = new Set<string>();
	for (const agent of agents) {
		for (const resource of agent.protectedResources ?? []) {
			const scopes = resource.scopes_supported ?? [];
			const key = protectedResourceAuthenticationKey(resource);
			if (reconciledResources.has(key)) {
				continue;
			}
			const forwardedSession = options.authTokenCache?.getSessionId(resource.resource, scopes);
			if (forwardedSession && removedSessions.some(session => session.id === forwardedSession && session.scopes.length === 0)
				&& await resourceMatchesAuthenticationProvider(authenticationService, resource, providerId, logService, options.logPrefix)) {
				throwIfAuthenticationStale(options);
				options.authTokenCache?.clear(resource.resource, scopes);
				options.authTokenCache?.clearRejectedSession(resource.resource, scopes);
				await forwardAuthenticationToken(options, resource.resource, scopes, undefined);
				reconciledResources.add(key);
				continue;
			}
			if (!removedSessionsCouldSatisfyResource(removedSessions, scopes)) {
				continue;
			}
			if (!await resourceMatchesAuthenticationProvider(authenticationService, resource, providerId, logService, options.logPrefix)) {
				continue;
			}
			throwIfAuthenticationStale(options);
			reconciledResources.add(key);

			const rejectedSession = options.authTokenCache?.getRejectedSession(resource.resource, scopes);
			if (rejectedSession && removedSessions.some(session => session.id === rejectedSession.id)) {
				options.authTokenCache?.clearRejectedSession(resource.resource, scopes);
			}
			const resolution = await resolveSessionForProtectedResource(authenticationService, defaultAccountService, logService, resource, resolvedOptions);
			throwIfAuthenticationStale(options);
			if (resolution.kind === 'unavailable') {
				logAuthenticationSessionResolution(logService, options.logPrefix, resource.resource, resolution);
				continue;
			}
			if (resolution.kind === 'resolved') {
				// Another account still covers this resource; forward it so the host
				// swaps credentials instead of losing them. Unchanged tokens are
				// deduped by the cache.
				if (await forwardAuthenticationToken(resolvedOptions, resource.resource, scopes, resolution.session, resolution.providerId, resolution.entitlement)) {
					logService.info(`${options.logPrefix} Authenticating for resource after session removal: ${resource.resource}`);
				}
				continue;
			}

			options.authTokenCache?.clear(resource.resource, scopes);
			if (await forwardAuthenticationToken(options, resource.resource, scopes, undefined)) {
				logService.info(`${options.logPrefix} Clearing authentication for resource after session removal: ${resource.resource}`);
			}
		}
	}
}

/**
 * Whether any removed session granted every scope a resource requires, and so
 * could have been the credential backing it.
 */
function removedSessionsCouldSatisfyResource(removedSessions: readonly Pick<AuthenticationSession, 'id' | 'scopes'>[], scopes: readonly string[]): boolean {
	return removedSessions.some(session => {
		const granted = new Set(session.scopes);
		return scopes.every(scope => granted.has(scope));
	});
}

async function resourceMatchesAuthenticationProvider(
	authenticationService: IAuthenticationService,
	resource: ProtectedResourceMetadata,
	providerId: string,
	logService: ILogService,
	logPrefix: string,
): Promise<boolean> {
	for (const authorizationServer of resource.authorization_servers ?? []) {
		try {
			if (await authenticationService.getOrActivateProviderIdForServer(URI.parse(authorizationServer), URI.parse(resource.resource)) === providerId) {
				return true;
			}
		} catch (error) {
			logService.trace(`${logPrefix} Unable to resolve authentication provider for session removal: ${authorizationServer}`, error);
		}
	}
	return false;
}

/**
 * Resolves and forwards a bearer token for a single protected resource.
 */
export async function authenticateProtectedResource(
	accessor: ServicesAccessor,
	resource: ProtectedResourceMetadata,
	options: IAgentHostAuthenticationOptions,
): Promise<boolean> {
	return authenticateProtectedResourceWithServices(accessor.get(IAuthenticationService), accessor.get(IDefaultAccountService), accessor.get(ILogService), resource, resolveAuthenticationOptions(accessor, options));
}

async function authenticateProtectedResourceWithServices(
	authenticationService: IAuthenticationService,
	defaultAccountService: IDefaultAccountService,
	logService: ILogService,
	resource: ProtectedResourceMetadata,
	options: IResolvedAgentHostAuthenticationOptions,
): Promise<boolean> {
	throwIfAuthenticationStale(options);
	const resolution = await resolveSessionForProtectedResource(authenticationService, defaultAccountService, logService, resource, options);
	throwIfAuthenticationStale(options);
	if (resolution.kind === 'signedOut' && resolution.accountMismatch) {
		if (options.authTokenCache && options.authTokenCache.getSessionId(resource.resource, resource.scopes_supported) === undefined) {
			return false;
		}
		// A credential forwarded for another account must not outlive the user's switch away from it.
		if (await forwardAuthenticationToken(options, resource.resource, resource.scopes_supported ?? [], undefined)) {
			logService.info(`${options.logPrefix} Clearing authentication for resource the default account cannot satisfy: ${resource.resource}`);
		}
		return false;
	}
	if (resolution.kind !== 'resolved') {
		logAuthenticationSessionResolution(logService, options.logPrefix, resource.resource, resolution);
		return false;
	}
	if (resource.required === false && !await isGrantedByDefaultSignIn(authenticationService, defaultAccountService, logService, resource, resolution, options)) {
		return false;
	}

	const authenticated = await forwardAuthenticationToken(options, resource.resource, resource.scopes_supported ?? [], resolution.session, resolution.providerId, resolution.entitlement);
	if (!authenticated) {
		logService.trace(`${options.logPrefix} Authentication state for ${resource.resource} unchanged; skipping authenticate RPC`);
		return false;
	}
	logService.info(`${options.logPrefix} Authenticating for resource: ${resource.resource}`);
	return true;
}

/** Whether the default account's primary sign-in already grants an optional resource, so forwarding it needs no new consent. */
async function isGrantedByDefaultSignIn(
	authenticationService: IAuthenticationService,
	defaultAccountService: IDefaultAccountService,
	logService: ILogService,
	resource: ProtectedResourceMetadata,
	resolution: Extract<AuthenticationSessionResolution, { readonly kind: 'resolved' }>,
	options: IResolvedAgentHostAuthenticationOptions,
): Promise<boolean> {
	const account = defaultAccountService.currentDefaultAccount;
	if (!account || account.authenticationProvider.id !== resolution.providerId) {
		logService.trace(`${options.logPrefix} Deferring optional authentication outside the default account: ${resource.resource}`);
		return false;
	}
	const server = resource.authorization_servers?.[0];
	const sessionOptions = {
		account: resolution.session.account, silent: true,
		authorizationServer: resolution.session.authorizationServer ?? (server ? URI.parse(server) : undefined),
	};
	const isGranted = (sessions: readonly AuthenticationSession[]) => sessions.some(session => session.id === account.sessionId && resource.scopes_supported?.every(scope => session.scopes.includes(scope)) !== false);
	// A scoped query may only match exactly and an unscoped one may omit grants, so the primary sign-in is checked both ways.
	const granted = isGranted(await authenticationService.getSessions(resolution.providerId, resource.scopes_supported ?? [], sessionOptions, true))
		|| isGranted(await authenticationService.getSessions(resolution.providerId, undefined, sessionOptions, true));
	throwIfAuthenticationStale(options);
	throwIfDefaultAccountChanged(defaultAccountService, account);
	if (!granted) {
		logService.trace(`${options.logPrefix} Deferring optional permissions not supplied by the default sign-in: ${resource.resource}`);
	}
	return granted;
}

/**
 * Defaults to the cached rejection; pass null for an unfiltered lookup.
 */
async function resolveSessionForProtectedResource(
	authenticationService: IAuthenticationService,
	defaultAccountService: IDefaultAccountService,
	logService: ILogService,
	resource: ProtectedResourceMetadata,
	options: Pick<IResolvedAgentHostAuthenticationOptions, 'logPrefix' | 'authTokenCache' | 'preferredSessionId' | 'preferConnectorScopedSession'>,
	rejectedSession: RejectedAuthenticationSession | null = options.authTokenCache?.getRejectedSession(resource.resource, resource.scopes_supported) ?? null,
): Promise<AuthenticationSessionResolution> {
	const defaultAccount = defaultAccountService.currentDefaultAccount;
	const resolution = await resolveAuthenticationSessionForResource(
		URI.parse(resource.resource),
		resource.authorization_servers ?? [],
		resource.scopes_supported ?? [],
		authenticationService,
		logService,
		options.logPrefix,
		rejectedSession,
		options.preferredSessionId,
		defaultAccountService,
	);
	throwIfDefaultAccountChanged(defaultAccountService, defaultAccount);
	if (resource.resource !== deriveGitHubEndpoints(undefined).apiBaseUri || resolution.kind !== 'resolved' ||
		!options.preferConnectorScopedSession && !resolution.session.scopes.includes(copilotConnectorsScope)) {
		return resolution;
	}

	let sessions: readonly AuthenticationSession[];
	try {
		sessions = await authenticationService.getSessions(resolution.providerId, undefined, { account: resolution.session.account, silent: true }, true);
	} catch (error) {
		logService.trace(`${options.logPrefix} Unable to resolve an already-authorized connector session; retaining Copilot authentication`, error);
		return resolution;
	}
	throwIfDefaultAccountChanged(defaultAccountService, defaultAccount);
	const requiredScopes = resource.scopes_supported ?? [];
	const candidates = sessions.filter(session => session.account.id === resolution.session.account.id &&
		isAuthenticationSessionCandidate(session, rejectedSession) &&
		requiredScopes.every(scope => session.scopes.includes(scope)));
	// The forwarded credential is also used for GitHub requests beyond Copilot (for example, the GitHub MCP server),
	// so a Connector-scoped session must never replace it with fewer scopes. The baseline is the credential the
	// account would use without Connector authorization; Connector authorization keeps the same baseline's scopes.
	const isConnectorScoped = (session: AuthenticationSession) => session.scopes.includes(copilotConnectorsScope);
	const baselineScopes = copilotCredentialBaselineScopes(candidates, requiredScopes) ?? resolution.session.scopes;
	const fallback = isConnectorScoped(resolution.session)
		? selectFewestScopes(candidates.filter(session => !isConnectorScoped(session))) ?? resolution.session
		: resolution.session;
	const retainsBaseline = (session: AuthenticationSession) => baselineScopes.every(scope => session.scopes.includes(scope));
	const preferred = isConnectorScoped(resolution.session) && retainsBaseline(resolution.session)
		? resolution.session
		: options.preferConnectorScopedSession
			? selectFewestScopes(candidates.filter(session => isConnectorScoped(session) && retainsBaseline(session))) ?? fallback
			: fallback;
	if (preferred === fallback && fallback !== resolution.session) {
		logService.info(`${options.logPrefix} Forwarding the account's GitHub credential instead of a Copilot Connector session that lacks some of its scopes`);
	}
	return preferred === resolution.session ? resolution : {
		kind: 'resolved', providerId: resolution.providerId, session: preferred, match: 'superset',
		...(isEqual(preferred.authorizationServer, resolution.session.authorizationServer) && resolution.entitlement ? { entitlement: resolution.entitlement } : {}),
	};
}

function selectFewestScopes(sessions: readonly AuthenticationSession[]): AuthenticationSession | undefined {
	return findFirstMin(sessions, compareBy(session => new Set(session.scopes).size, numberComparator));
}

function logAuthenticationSessionResolution(
	logService: ILogService,
	logPrefix: string,
	resource: string,
	resolution: Exclude<AuthenticationSessionResolution, { readonly kind: 'resolved' }>,
): void {
	if (resolution.kind === 'unavailable') {
		logService.info(`${logPrefix} Authentication provider is not ready for resource: ${resource}; deferring authentication`);
	} else {
		logService.info(`${logPrefix} No signed-in session resolved for resource: ${resource}`);
	}
}

/**
 * Prompts the user to authenticate one of the provided protected resources and
 * forwards the resulting token to the agent host connection.
 */
export class AgentHostInteractiveAuthentication {
	constructor(
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
	) { }

	/** Signs in for `resource` and forwards its credential, and reports how the sign-in ended. */
	async request(resource: ProtectedResourceMetadata, options: IAgentHostAuthenticationOptions): Promise<InteractiveAuthenticationResult['kind']> {
		const result = await forceAuthenticationInteractively(this.authenticationService, this.defaultAccountService, this.commandService, this.logService, this.telemetryService, resource, {
			...options,
			preferConnectorScopedSession: this.configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) === true,
		}, 'hostChallenge');
		return result.kind;
	}
}

export async function resolveAuthenticationInteractively(
	accessor: ServicesAccessor,
	protectedResources: readonly ProtectedResourceMetadata[],
	options: IAgentHostAuthenticationOptions,
): Promise<boolean> {
	const authenticationService = accessor.get(IAuthenticationService);
	const defaultAccountService = accessor.get(IDefaultAccountService);
	const commandService = accessor.get(ICommandService);
	const logService = accessor.get(ILogService);
	const telemetryService = accessor.get(ITelemetryService);
	const resolvedOptions = resolveAuthenticationOptions(accessor, options);
	for (const resource of protectedResources) {
		throwIfAuthenticationStale(options);
		const scopes = resource.scopes_supported ?? [];
		const rejectedSession = options.authTokenCache?.getRejectedSession(resource.resource, scopes);
		const existingSessionResolution = await resolveSessionForProtectedResource(authenticationService, defaultAccountService, logService, resource, resolvedOptions);
		throwIfAuthenticationStale(options);
		if (existingSessionResolution.kind === 'resolved') {
			const existingSession = existingSessionResolution.session;
			if (await forwardAuthenticationToken(resolvedOptions, resource.resource, scopes, existingSession, existingSessionResolution.providerId, existingSessionResolution.entitlement)) {
				reportAgentHostAuthRecovery(telemetryService, {
					trigger: 'sessionCreation',
					action: 'forwardCurrent',
					initialSessionMatch: existingSessionResolution.match,
					quarantinePresent: rejectedSession !== undefined,
				});
			}
			logService.info(`${options.logPrefix} Interactive authentication succeeded for ${resource.resource}`);
			return true;
		}

		reportAgentHostAuthRecovery(telemetryService, {
			trigger: 'sessionCreation',
			action: 'prompt',
			initialSessionMatch: existingSessionResolution.kind === 'signedOut' ? 'none' : 'unavailable',
			quarantinePresent: rejectedSession !== undefined,
		});
		return (await forceAuthenticationInteractively(authenticationService, defaultAccountService, commandService, logService, telemetryService, resource, resolvedOptions, 'sessionCreation', rejectedSession?.accessToken)).kind === 'signedIn';
	}

	return false;
}

/**
 * Builds the shared setup options for granting an agent host's required GitHub Copilot scopes.
 * The dialog these options force also offers the Microsoft sign-in, although this caller asks for
 * more GitHub permissions for an account that is already signed in.
 */
export function getAgentHostSignInOptions(scopes: readonly string[]): IChatSetupCommandOptions {
	return {
		telemetrySource: ChatSetupSource.AgentHost,
		forceSignInDialog: true,
		additionalScopes: scopes,
		// Someone signed in without the default scopes, for example through Settings Sync, is asked only for what the Agent Host needs.
		keepMinimalSignIn: true,
		dialogTitle: localize('agentHost.signInDialogTitle', "Sign in to use GitHub Copilot"),
		disableChatViewReveal: true,
	};
}

/** How an interactive sign-in ended. */
export type InteractiveAuthenticationResult =
	| { readonly kind: 'signedIn'; readonly session: AuthenticationSession }
	/** The user closed the sign-in dialog. */
	| { readonly kind: 'dismissed' }
	/** Sign-in completed without forwarding a new credential. */
	| { readonly kind: 'noCredential' };

async function forceAuthenticationInteractively(
	authenticationService: IAuthenticationService,
	defaultAccountService: IDefaultAccountService,
	commandService: ICommandService,
	logService: ILogService,
	telemetryService: ITelemetryService,
	resource: ProtectedResourceMetadata,
	options: IResolvedAgentHostAuthenticationOptions,
	trigger: AgentHostAuthTrigger,
	challengedToken?: string,
): Promise<InteractiveAuthenticationResult> {
	throwIfAuthenticationStale(options);
	const defaultAccount = defaultAccountService.currentDefaultAccount;
	const watch = StopWatch.create();
	const data: AgentHostAuthSignInData = { trigger, result: 'failed', credentialChanged: undefined, sessionMatch: undefined };
	try {
		const scopes = resource.scopes_supported ?? [];
		const setupResult = await commandService.executeCommand<IChatSetupResult>(CHAT_SETUP_ACTION_ID, undefined, { ...getAgentHostSignInOptions(scopes), returnResult: true });
		throwIfAuthenticationStale(options);
		// Signing in replaces the default session, so only a sign-out or provider change is stale here.
		if (defaultAccount && defaultAccountService.currentDefaultAccount?.authenticationProvider.id !== defaultAccount.authenticationProvider.id) {
			throw new CancellationError();
		}
		if (setupResult?.success === undefined) {
			data.result = 'cancelled';
			return { kind: 'dismissed' };
		}
		if (!setupResult.success) {
			throw setupResult.error ?? new Error(localize('agentHost.signInFailed', "Failed to sign in to use GitHub Copilot."));
		}
		let sessionResolution = await resolveSessionForProtectedResource(authenticationService, defaultAccountService, logService, resource, options);
		if (sessionResolution.kind === 'signedOut' && options.authTokenCache?.getRejectedSession(resource.resource, scopes)) {
			sessionResolution = await resolveSessionForProtectedResource(authenticationService, defaultAccountService, logService, resource, options, null);
		}
		throwIfAuthenticationStale(options);
		if (sessionResolution.kind !== 'resolved') {
			data.sessionMatch = sessionResolution.kind === 'signedOut' ? 'none' : 'unavailable';
			data.result = 'noSessionResolved';
			logService.info(`${options.logPrefix} Interactive authentication did not provide a token for ${resource.resource}`);
			return { kind: 'noCredential' };
		}
		const session = sessionResolution.session;
		data.sessionMatch = sessionResolution.match;
		data.credentialChanged = challengedToken === undefined ? undefined : session.accessToken !== challengedToken;
		options.authTokenCache?.clear(resource.resource, scopes);
		if (!await forwardAuthenticationToken(options, resource.resource, scopes, session, sessionResolution.providerId, sessionResolution.entitlement)) {
			data.result = 'deduplicated';
			return { kind: 'noCredential' };
		}
		data.result = 'tokenForwarded';
		logService.info(`${options.logPrefix} Interactive authentication completed for ${resource.resource}`);
		return { kind: 'signedIn', session };
	} catch (error) {
		data.result = isCancellationError(error) ? 'superseded' : 'failed';
		throw error;
	} finally {
		reportAgentHostAuthSignInResult(telemetryService, data, watch.elapsed());
	}
}

/**
 * Forwards the GitHub Copilot credential of the account that authorized Copilot Connectors, without prompting and
 * preferring that account's session that also grants the Connector scope. Connector-owned servers use this
 * credential, so this is how an authorization of the account reaches them. Never falls back to another account.
 */
export function authenticateCopilotConnectorCredential(
	accessor: ServicesAccessor,
	authorizedSessionId: string,
	authenticate: (request: IAgentHostAuthenticateRequest) => Promise<unknown>,
): Promise<boolean> {
	return authenticateProtectedResource(accessor, gitHubCopilotResource(deriveGitHubEndpoints(undefined)), {
		logPrefix: '[AgentHost]',
		preferredSessionId: authorizedSessionId,
		authenticate,
	});
}

/** Supplies a previously authorized MCP token without creating sessions or prompting for access. */
export function autoAuthenticateMcpServer(
	accessor: ServicesAccessor,
	connection: Pick<IAgentConnection, 'authenticate'>,
	agentHost: { readonly scheme: string; readonly authority: string },
	serverName: string,
	auth: Pick<McpAuthRequirement, 'resource' | 'oauthClient' | 'requiredScopes'>,
	target: McpServerAuthenticateTarget | undefined,
): Promise<boolean> {
	return resolveMcpServerAuthentication(accessor, auth.resource, {
		target,
		allowInteraction: false,
		logPrefix: '[AgentHost]',
		mcpServerId: agentHostMcpServerId(agentHost.authority, serverName, auth.resource.resource),
		mcpServerName: serverName,
		loginHints: accessor.get(IConfigurationService).getValue<IAgentHostMcpLoginHints>(agentHostMcpLoginHintsSection),
		mcpServerUrl: auth.resource.resource,
		oauthClient: auth.oauthClient,
		scopes: auth.requiredScopes ?? [],
		agentHost,
		authenticate: request => connection.authenticate(request),
	});
}

/** Resolves an MCP credential, propagating discovery and provider failures for interactive requests. */
export async function resolveMcpServerAuthentication(
	accessor: ServicesAccessor,
	protectedResource: ProtectedResourceMetadata,
	options: IAgentHostMcpAuthenticationOptionsBase,
): Promise<boolean> {
	const authenticationService = accessor.get(IAuthenticationService);
	const authenticationMcpAccessService = accessor.get(IAuthenticationMcpAccessService);
	const authenticationMcpService = accessor.get(IAuthenticationMcpService);
	const authenticationMcpUsageService = accessor.get(IAuthenticationMcpUsageService);
	const dynamicAuthenticationProviderStorageService = accessor.get(IDynamicAuthenticationProviderStorageService);
	const logService = accessor.get(ILogService);
	let authorizationServerMetadataFetcher = options.authorizationServerMetadataFetcher;
	if (!authorizationServerMetadataFetcher) {
		const metadataService = accessor.get(IAgentHostMcpOAuthMetadataService);
		authorizationServerMetadataFetcher = async authorizationServer => {
			const result = await metadataService.fetch(authorizationServer);
			return { ...result, errors: [] };
		};
	}
	const agentHostMeta = options.agentHost
		? { authority: options.agentHost.authority, label: accessor.get(ILabelService).getHostLabel(options.agentHost.scheme, options.agentHost.authority) }
		: undefined;
	if (!protectedResource.authorization_servers?.length) {
		try {
			const metadata = await accessor.get(IAgentHostMcpOAuthMetadataService).resolveResource(protectedResource.resource);
			protectedResource = { ...protectedResource, ...metadata };
		} catch (error) {
			logService.warn(`${options.logPrefix} Failed to discover MCP authentication for ${options.mcpServerName}`, error);
			if (options.allowInteraction) {
				throw error;
			}
			return false;
		}
	}
	// GitHub MCP supports demand-driven step-up auth, while other servers may reject authorization requests with no scopes.
	const scopes = options.scopes.length > 0 || isGitHubMcpResource(protectedResource)
		? options.scopes
		: protectedResource.scopes_supported ?? [];
	const authenticationOperations = getMcpAuthenticationOperations(authenticationService);
	let providerError: unknown;
	for (const authorizationServer of protectedResource.authorization_servers ?? []) {
		const authorizationServerUri = URI.parse(authorizationServer);
		const providerOperationId = await getMcpAuthenticationProviderId(authorizationServerUri, protectedResource, options.oauthClient, dynamicAuthenticationProviderStorageService);
		const authenticated = await authenticationOperations.queue(providerOperationId, async () => {
			let providerId: string | undefined;
			try {
				providerId = await getOrCreateProviderForMcpResource(
					authorizationServerUri,
					protectedResource,
					options.oauthClient,
					providerOperationId,
					authenticationService,
					dynamicAuthenticationProviderStorageService,
					logService,
					options.logPrefix,
					options.allowInteraction,
					authorizationServerMetadataFetcher,
				);
			} catch (error) {
				if (!options.allowInteraction || isCancellationError(error)) {
					throw error;
				}
				providerError = error;
				return false;
			}
			if (!providerId) {
				return false;
			}

			const oauthClientOptions = options.oauthClient
				? { clientId: options.oauthClient.clientId, clientSecret: options.oauthClient.clientSecret }
				: {};
			const providerOptions = {
				authorizationServer: authorizationServerUri,
				resource: protectedResource.resource,
				...oauthClientOptions,
			};
			const sessions = await authenticationService.getSessions(providerId, [...scopes], {
				...providerOptions,
				silent: !options.allowInteraction,
			}, true);
			const allowedSession = getAllowedMcpSession(providerId, sessions, authenticationMcpAccessService, authenticationMcpService, options, authorizationServerUri);
			if (allowedSession) {
				await authenticateMcpSession(providerId, allowedSession, scopes, authenticationMcpAccessService, authenticationMcpService, authenticationMcpUsageService, logService, options, false, agentHostMeta);
				return true;
			}

			if (!options.allowInteraction) {
				return false;
			}

			const provider = authenticationService.getProvider(providerId);
			const session = sessions.length
				? provider.supportsMultipleAccounts
					? await authenticationMcpService.selectSession(providerId, options.mcpServerId, options.mcpServerName, [...scopes], sessions, providerOptions)
					: sessions[0]
				: await authenticationService.createSession(providerId, [...scopes], {
					...providerOptions,
					activateImmediate: true,
				});
			await authenticateMcpSession(providerId, session, scopes, authenticationMcpAccessService, authenticationMcpService, authenticationMcpUsageService, logService, options, true, agentHostMeta);
			return true;
		}).catch(error => {
			if (error === 'Cancelled' || (error instanceof Error && error.message === 'Cancelled')) {
				throw new CancellationError();
			}
			throw error;
		});
		if (authenticated) {
			return true;
		}
	}
	if (providerError !== undefined) {
		throw providerError;
	}
	return false;
}

const mcpAuthenticationOperations = new WeakMap<IAuthenticationService, SequencerByKey<string>>();

function getMcpAuthenticationOperations(authenticationService: IAuthenticationService): SequencerByKey<string> {
	let operations = mcpAuthenticationOperations.get(authenticationService);
	if (!operations) {
		operations = new SequencerByKey();
		mcpAuthenticationOperations.set(authenticationService, operations);
	}
	return operations;
}

function isGitHubMcpResource(resource: ProtectedResourceMetadata): boolean {
	return resource.resource_name === 'GitHub MCP Server';
}

/** Reuses matching legacy sign-ins; other static clients get independent registrations and tokens. */
async function getMcpAuthenticationProviderId(
	authorizationServer: URI,
	protectedResource: ProtectedResourceMetadata,
	oauthClient: McpOAuthClient | undefined,
	dynamicAuthenticationProviderStorageService: IDynamicAuthenticationProviderStorageService,
): Promise<string> {
	const legacyProviderId = getDynamicAuthenticationProviderId(authorizationServer, protectedResource);
	if (!oauthClient) {
		return legacyProviderId;
	}
	const registeredClient = await dynamicAuthenticationProviderStorageService.getClientRegistration(legacyProviderId);
	if (registeredClient?.clientId === oauthClient.clientId && registeredClient.clientSecret === oauthClient.clientSecret) {
		return legacyProviderId;
	}
	return `${legacyProviderId} client:${encodeURIComponent(oauthClient.clientId)}`;
}

async function getOrCreateProviderForMcpResource(
	authorizationServer: URI,
	protectedResource: ProtectedResourceMetadata,
	oauthClient: McpOAuthClient | undefined,
	dynamicProviderId: string,
	authenticationService: IAuthenticationService,
	dynamicAuthenticationProviderStorageService: IDynamicAuthenticationProviderStorageService,
	logService: ILogService,
	logPrefix: string,
	allowCreation: boolean,
	authorizationServerMetadataFetcher: typeof fetchAuthorizationServerMetadata,
): Promise<string | undefined> {
	const resourceUri = URI.parse(protectedResource.resource);
	let clientId = oauthClient?.clientId;
	let clientSecret = oauthClient?.clientSecret;
	if (oauthClient) {
		const isProviderActive = authenticationService.isDynamicAuthenticationProvider(dynamicProviderId);
		const registeredClient = await dynamicAuthenticationProviderStorageService.getClientRegistration(dynamicProviderId);
		const clientMatches = registeredClient?.clientId === oauthClient.clientId && registeredClient.clientSecret === oauthClient.clientSecret;
		if (clientMatches) {
			if (isProviderActive) {
				return dynamicProviderId;
			}
		} else {
			if (!allowCreation) {
				return undefined;
			}
			if (registeredClient?.clientId === oauthClient.clientId) {
				if (isProviderActive) {
					authenticationService.unregisterAuthenticationProvider(dynamicProviderId);
				}
				await dynamicAuthenticationProviderStorageService.removeDynamicProvider(dynamicProviderId);
			}
		}
	} else {
		const existing = await authenticationService.getOrActivateProviderIdForServer(authorizationServer, resourceUri);
		if (existing) {
			return existing;
		}
		const registeredClient = await dynamicAuthenticationProviderStorageService.getClientRegistration(dynamicProviderId);
		if (!registeredClient?.clientId && !allowCreation) {
			return undefined;
		}
		clientId = registeredClient?.clientId;
		clientSecret = registeredClient?.clientSecret;
	}

	try {
		const { metadata } = await authorizationServerMetadataFetcher(authorizationServer.toString(true));
		const provider = await authenticationService.createDynamicAuthenticationProvider(authorizationServer, metadata, protectedResource, clientId, clientSecret, oauthClient ? dynamicProviderId : undefined);
		return provider?.id;
	} catch (err) {
		logService.warn(`${logPrefix} Failed to create MCP auth provider for ${authorizationServer.toString(true)}`, err);
		if (allowCreation) {
			throw err;
		}
		return undefined;
	}
}

/** Configured hints may be matched case-insensitively; remembered account labels must match exactly. */
export interface IResolvedMcpLoginHint {
	readonly label: string;
	readonly allowCaseInsensitiveMatch: boolean;
}

/** Resolve configured and remembered hints without changing the authentication provider's sign-in flow. */
export function resolveMcpLoginHint(
	configuration: IAgentHostMcpLoginHints | undefined,
	serverName: string,
	providerId: string,
	rememberedAccount: string | undefined,
	authorizationServer?: URI,
): IResolvedMcpLoginHint | undefined {
	const serverHint = configuration?.servers?.[serverName];
	if (typeof serverHint === 'string' && serverHint.trim()) {
		return { label: serverHint.trim(), allowCaseInsensitiveMatch: true };
	}
	if (rememberedAccount) {
		return { label: rememberedAccount, allowCaseInsensitiveMatch: false };
	}
	// MCP can create an independent dynamic provider even for an Entra authorization server.
	const issuerOrigin = authorizationServer && `${authorizationServer.scheme}://${authorizationServer.authority}`;
	const microsoftProvider = authorizationServer?.authority.toLowerCase() === 'login.microsoftonline.com' ? 'microsoft' : undefined;
	const providerHint = [
		configuration?.defaults?.[providerId],
		issuerOrigin && configuration?.defaults?.[issuerOrigin],
		microsoftProvider && configuration?.defaults?.[microsoftProvider],
	].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
	return providerHint ? { label: providerHint.trim(), allowCaseInsensitiveMatch: true } : undefined;
}

function getAllowedMcpSession(
	providerId: string,
	sessions: readonly AuthenticationSession[],
	authenticationMcpAccessService: IAuthenticationMcpAccessService,
	authenticationMcpService: IAuthenticationMcpService,
	options: IAgentHostMcpAuthenticationOptionsBase,
	authorizationServer: URI,
): AuthenticationSession | undefined {
	const accountNamePreference = resolveMcpLoginHint(
		options.loginHints,
		options.configuredServerName ?? options.mcpServerName,
		providerId,
		authenticationMcpService.getAccountPreference(options.mcpServerId, providerId),
		authorizationServer,
	);
	if (accountNamePreference) {
		// Remembered account preferences retain their exact-match behavior. Configured
		// hints can match case-insensitively, but must resolve to only one account.
		const exact = sessions.filter(session => session.account.label === accountNamePreference.label);
		const candidates = exact.length || !accountNamePreference.allowCaseInsensitiveMatch
			? exact
			: sessions.filter(session => session.account.label.toLowerCase() === accountNamePreference.label.toLowerCase());
		const preferred = accountNamePreference.allowCaseInsensitiveMatch && new Set(candidates.map(session => session.account.id)).size !== 1
			? undefined
			: candidates[0];
		if (preferred && authenticationMcpAccessService.isAccessAllowedForUrl(providerId, preferred.account.label, options.mcpServerId, options.mcpServerUrl)) {
			return preferred;
		}
	}

	if (sessions.length === 1 && authenticationMcpAccessService.isAccessAllowedForUrl(providerId, sessions[0].account.label, options.mcpServerId, options.mcpServerUrl)) {
		return sessions[0];
	}

	return undefined;
}

async function authenticateMcpSession(
	providerId: string,
	session: AuthenticationSession,
	scopes: readonly string[],
	authenticationMcpAccessService: IAuthenticationMcpAccessService,
	authenticationMcpService: IAuthenticationMcpService,
	authenticationMcpUsageService: IAuthenticationMcpUsageService,
	logService: ILogService,
	options: IAgentHostMcpAuthenticationOptionsBase,
	updateAccess: boolean,
	agentHost: { readonly authority: string; readonly label: string } | undefined,
): Promise<void> {
	await forwardAuthenticationToken(options, options.mcpServerUrl, scopes, session);
	if (updateAccess) {
		authenticationMcpAccessService.updateAllowedMcpServers(providerId, session.account.label, [{ id: options.mcpServerId, name: options.mcpServerName, allowed: true, url: options.mcpServerUrl, agentHost }]);
		authenticationMcpService.updateAccountPreference(options.mcpServerId, providerId, session.account);
	}
	authenticationMcpUsageService.addAccountUsage(providerId, session.account.label, scopes, options.mcpServerId, options.mcpServerName);
	logService.info(`${options.logPrefix} MCP authentication token forwarded for ${options.mcpServerName}; awaiting the server's reconnection`);
}
