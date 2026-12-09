/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { EntraAuthOptions, EntraTokenProviderArgs, EntraTokenProviderResult } from '@microsoft/copilot-sdk';
import { equals } from '../../../../base/common/arrays.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isExpired } from '../../../../base/common/date.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { getClaimsFromJWT } from '../../../../base/common/oauth.js';
import { derived, observableValue, transaction, type IReader } from '../../../../base/common/observable.js';
import type { AuthenticateParams } from '../../common/agent.js';
import { copilotEntraAuthorizationServer, copilotEntraClientId, copilotEntraDiscoveryResource, copilotEntraResources } from '../../common/copilotEntraAuthentication.js';
import { AuthRequiredReason, type AuthRequiredParams } from '../../common/state/sessionActions.js';
import { AhpErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import type { ProtectedResourceMetadata } from '../../common/state/protocol/state.js';
import { IAgentHostAuthenticationService, type IAgentHostAuthCredential } from '../agentHostAuthenticationService.js';

interface IEntraAuthority {
	/**
	 * The `authenticate.accountId` of the first accepted discovery credential. Unlike the per-client GitHub
	 * comparison, it is compared as given across clients and Microsoft resources, because one Microsoft account
	 * serves every unscoped client of the host. That needs each client to send the same value for the same
	 * account, as VS Code's provider/account/authorization-server tuple does. It keeps the host on one account
	 * and is not a boundary between clients, which share these credentials and can replace them.
	 */
	readonly accountId: string;
	/** The unverified `tid` claim of the first ID Token a client sent for the account. */
	readonly tenantId: string | undefined;
}

interface IEntraTokenChallenge {
	readonly rejectedToken: string | undefined;
	pending: boolean;
}

export const copilotEntraDiscoveryMetadata: ProtectedResourceMetadata = {
	resource: copilotEntraDiscoveryResource,
	authorization_servers: [copilotEntraAuthorizationServer],
	scopes_supported: ['User.Read'],
	required: false,
};

/** Reads credentials supplied through AHP without waiting for a client to acquire them. */
export class CopilotEntraAuthentication extends Disposable {
	private readonly _onDidRevoke = this._register(new Emitter<void>());
	readonly onDidRevoke = this._onDidRevoke.event;
	private readonly _authority = observableValue<IEntraAuthority | undefined>(this, undefined);
	private readonly _requirements = observableValue<readonly Omit<AuthRequiredParams, 'channel'>[]>(this, []);
	private readonly _tokenChallenges = new Map<string, IEntraTokenChallenge>();
	readonly authenticationRequired = derived<Omit<AuthRequiredParams, 'channel'> | undefined>(this, reader => {
		return this._requirements.read(reader).at(-1);
	});

	readonly options: EntraAuthOptions = {
		clientId: copilotEntraClientId,
		tokenProvider: (request, cancellation) => this.acquire(request, cancellation),
	};

	constructor(
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
	) {
		super();
		this._register(toDisposable(() => {
			this.clearAuthority();
		}));
		if (this._authenticationService.onDidAuthenticate) {
			this._register(this._authenticationService.onDidAuthenticate(request => {
				if (request.resource === copilotEntraDiscoveryResource) {
					const credential = this._authenticationService.getAuthCredential(request);
					if (credential && copilotEntraDiscoveryMetadata.scopes_supported?.every(scope => credential.scopes.includes(scope))) {
						this._authority.set(acceptEntraDiscoveryCredential(this._authority.get(), credential), undefined);
					}
				}
				if (this.getCredential(request.resource, request.scopes ?? [])) {
					this._requirements.set(this._requirements.get().filter(requirement => requirement.resource.resource !== request.resource), undefined);
				}
			}));
		}
	}

	getProtectedResources(reader?: IReader): ProtectedResourceMetadata[] {
		const authority = this._authority.read(reader);
		const requirements = this._requirements.read(reader);
		return [
			...(authority ? [copilotEntraDiscoveryMetadata] : []),
			...requirements.map(requirement => requirement.resource).filter(resource => !authority || resource.resource !== copilotEntraDiscoveryResource),
		];
	}

	/**
	 * @param advertiseOnRevoke Whether an empty token makes the missing Microsoft credential an advertised requirement.
	 */
	async authenticate(params: AuthenticateParams, resource?: ProtectedResourceMetadata, advertiseOnRevoke = true): Promise<boolean> {
		if (params.target || !isEntraCredentialResource(params.resource)) {
			return false;
		}
		this.validateAuthentication(params, resource);
		if (!params.token) {
			// An empty token that names the host's account says the client has no credential for this resource. For a Copilot service
			// that the host is still asking for, that is not a sign-out: the account stays signed in and goes on without that service.
			if (params.accountId !== undefined && params.resource !== copilotEntraDiscoveryResource && this._requirements.get().some(requirement => requirement.resource.resource === params.resource)) {
				return true;
			}
			// Any other empty token signs the account out.
			this.revoke(advertiseOnRevoke);
			return true;
		}
		return true;
	}

	validateAuthentication(params: AuthenticateParams, resource?: ProtectedResourceMetadata): void {
		if (params.target || !isEntraCredentialResource(params.resource)) {
			return;
		}
		if (this._store.isDisposed) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential authority is unavailable.');
		}
		if (params.token) {
			this.validateCredential(params, resource);
		} else if (params.accountId !== undefined && params.resource !== copilotEntraDiscoveryResource) {
			// Like a credential, an empty token for a service that names an account is taken only from the host's account.
			validateEntraAccount(params.accountId, this._authority.get()?.accountId);
		}
	}

	/** Accepts an explicit identity handoff before starting the runtime login flow. */
	authorizeDiscovery(params: AuthenticateParams): string {
		if (!params.token || params.target || this._store.isDisposed) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential authority is unavailable.');
		}
		const accountId = validateEntraCredential(params, copilotEntraDiscoveryMetadata);
		validateEntraAccount(accountId, this._authority.get()?.accountId);
		if (this.getCredential(params.resource, params.scopes ?? [])?.token !== params.token) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential authority is unavailable.');
		}
		return accountId;
	}

	validateSelection(params: AuthenticateParams, resource: ProtectedResourceMetadata): void {
		const authority = this._authority.get();
		const credential = this.getCredential(params.resource, params.scopes ?? []);
		if (!params.token || params.target || !authority || credential?.token !== params.token) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential authority is unavailable.');
		}
		validateEntraAccount(validateEntraCredential(params, { ...resource, scopes_supported: [...credential.scopes] }), authority.accountId);
	}

	private validateCredential(params: AuthenticateParams, advertisedResource?: ProtectedResourceMetadata): void {
		const authority = this._authority.get();
		const isDiscovery = params.resource === copilotEntraDiscoveryResource;
		const resource = advertisedResource ?? this.getProtectedResources().find(resource => resource.resource === params.resource);
		const accountId = validateEntraCredential(params, resource);
		validateEntraAccount(accountId, authority?.accountId);
		if (this._tokenChallenges.get(params.resource)?.rejectedToken === params.token) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft authentication requires a replacement credential.');
		}
		if (!isDiscovery && !authority) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential authority is unavailable.');
		}
	}

	/** Advertises the missing Microsoft credential, unless a Microsoft authority is set. */
	advertiseMissingCredential(): void {
		if (!this._authority.get()) {
			// Like a cleared GitHub token, advertise the loss so a client that still holds the credential can re-supply it.
			this.requireCredential(copilotEntraDiscoveryMetadata, AuthRequiredReason.Expired);
		}
	}

	private revoke(advertise: boolean): void {
		if (!this._authority.get()) {
			return;
		}
		this.clearAuthority();
		if (advertise) {
			this.advertiseMissingCredential();
		}
		this._onDidRevoke.fire();
	}

	private clearAuthority(): void {
		this._tokenChallenges.clear();
		for (const resource of [copilotEntraDiscoveryResource, ...copilotEntraResources.values()]) {
			this._authenticationService.invalidateAuthTokens(resource);
		}
		transaction(tx => {
			this._requirements.set([], tx);
			this._authority.set(undefined, tx);
		});
	}

	private acquire(request: EntraTokenProviderArgs, cancellation: CancellationToken): EntraTokenProviderResult {
		if (this._store.isDisposed || cancellation.isCancellationRequested) {
			return { kind: 'cancelled' };
		}
		if (request.clientId !== copilotEntraClientId) {
			return { kind: 'unavailable' };
		}
		const resource = copilotEntraResourceForRequest(request);
		if (!resource) {
			return { kind: 'unavailable' };
		}
		const authority = this._authority.get();
		if (request.accountId !== undefined && request.accountId !== authority?.accountId) {
			return { kind: 'unavailable' };
		}
		if (request.kind === 'identity') {
			const result = resolveEntraIdentity(request, authority);
			if (result) {
				return result;
			}
		} else {
			const result = this.acquireToken(request, resource);
			if (result) {
				return result;
			}
		}
		this.requireCredential(resource, this.getRequiredReason(request, resource));
		return { kind: 'unavailable' };
	}

	private getRequiredReason(request: EntraTokenProviderArgs, resource: ProtectedResourceMetadata): AuthRequiredReason {
		if (request.kind === 'identity') {
			return AuthRequiredReason.Required;
		}
		const previous = this._authenticationService.getAuthCredential({ resource: resource.resource, scopes: request.scopes }, true);
		return request.skipCachedAccessToken || this._tokenChallenges.get(resource.resource)?.pending || previous && isExpired(previous.expiresAt) ? AuthRequiredReason.Expired : AuthRequiredReason.Required;
	}

	private acquireToken(request: Extract<EntraTokenProviderArgs, { kind: 'token' }>, resource: ProtectedResourceMetadata): EntraTokenProviderResult | undefined {
		const previous = this._authenticationService.getAuthCredential({ resource: resource.resource, scopes: request.scopes }, true);
		let challenge = this._tokenChallenges.get(resource.resource);
		if (request.skipCachedAccessToken && !challenge?.pending || previous && isExpired(previous.expiresAt)) {
			challenge = { rejectedToken: previous?.token, pending: true };
			this._tokenChallenges.set(resource.resource, challenge);
			this._authenticationService.invalidateAuthTokens(resource.resource);
			return undefined;
		}
		const credential = this.getCredential(resource.resource, request.scopes);
		if (credential && challenge) {
			challenge.pending = false;
		}
		return credential ? { kind: 'token', accountId: request.accountId, accessToken: credential.token } : undefined;
	}

	private getCredential(resource: string, scopes: readonly string[]): IAgentHostAuthCredential | undefined {
		const authority = this._authority.get();
		const credential = this._authenticationService.getAuthCredential({ resource, scopes });
		return authority && credential?.accountId === authority.accountId
			&& credential.token !== this._tokenChallenges.get(resource)?.rejectedToken ? credential : undefined;
	}

	private requireCredential(resource: ProtectedResourceMetadata, reason: AuthRequiredReason): void {
		const requirements = this._requirements.get();
		if (requirements.some(requirement => requirement.resource.resource === resource.resource && requirement.reason === AuthRequiredReason.Expired)) {
			reason = AuthRequiredReason.Expired;
		}
		if (requirements.some(requirement => requirement.resource.resource === resource.resource && requirement.reason === reason
			&& equals(requirement.resource.scopes_supported, resource.scopes_supported))) {
			return;
		}
		this._requirements.set([...requirements.filter(requirement => requirement.resource.resource !== resource.resource), { resource, reason }], undefined);
	}
}

function isEntraCredentialResource(resource: string): boolean {
	return resource === copilotEntraDiscoveryResource || [...copilotEntraResources.values()].includes(resource);
}

function validateEntraCredential(params: AuthenticateParams, resource: ProtectedResourceMetadata | undefined): string {
	if (!resource || resource.resource !== params.resource) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential does not satisfy the advertised requirement.');
	}
	if (typeof params.accountId !== 'string' || params.accountId.length === 0) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential requires an account identifier.');
	}
	if (!resource.scopes_supported?.every(scope => params.scopes?.includes(scope))) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential does not satisfy the advertised requirement.');
	}
	validateEntraCredentialExpiry(params.expiresIn);
	return params.accountId;
}

function validateEntraCredentialExpiry(expiresIn: number | undefined): void {
	if (expiresIn !== undefined && (!Number.isInteger(expiresIn) || expiresIn <= 0)) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft credential has an invalid expiry.');
	}
}

function validateEntraAccount(accountId: string, expectedAccount: string | undefined): void {
	if (expectedAccount !== undefined && accountId !== expectedAccount) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Microsoft authentication requires the original account.');
	}
}

function resolveEntraIdentity(request: Extract<EntraTokenProviderArgs, { kind: 'identity' }>, authority: IEntraAuthority | undefined): EntraTokenProviderResult | undefined {
	if (!authority) {
		return request.reason === 'renewal' ? { kind: 'unavailable' } : undefined;
	}
	if (request.reason === 'forceInteractive') {
		return undefined;
	}
	// The runtime routes by tenant, so an account whose tenant is not yet known waits for a credential that carries it.
	return authority.tenantId ? { kind: 'identity', accountId: authority.accountId, tenantId: authority.tenantId } : undefined;
}

/** The host's Microsoft account after a discovery credential is accepted: the first account is kept, and its tenant is learned once. */
export function acceptEntraDiscoveryCredential(authority: IEntraAuthority | undefined, credential: Pick<IAgentHostAuthCredential, 'accountId' | 'idToken'> | undefined): IEntraAuthority | undefined {
	if (!credential?.accountId) {
		return authority;
	}
	if (!authority) {
		return { accountId: credential.accountId, tenantId: readTenantId(credential.idToken) };
	}
	if (authority.tenantId || authority.accountId !== credential.accountId) {
		return authority;
	}
	const tenantId = readTenantId(credential.idToken);
	return tenantId ? { ...authority, tenantId } : authority;
}

function readTenantId(idToken: string | undefined): string | undefined {
	if (!idToken) {
		return undefined;
	}
	try {
		const { tid } = getClaimsFromJWT(idToken);
		return typeof tid === 'string' && tid.trim() ? tid : undefined;
	} catch {
		return undefined;
	}
}

export function copilotEntraResourceForRequest(request: EntraTokenProviderArgs): ProtectedResourceMetadata | undefined {
	if (request.kind === 'identity') {
		return copilotEntraDiscoveryMetadata;
	}
	if (request.tenant !== undefined && request.tenant !== 'organizations') {
		return undefined;
	}
	const audience = request.audience ?? request.scopes[0]?.split('/')[0];
	const resource = audience && copilotEntraResources.get(audience);
	if (!resource || request.scopes.length === 0 || !request.scopes.every(scope => scope === `${audience}/.default` || scope === `${audience}/user_impersonation`)) {
		return undefined;
	}
	return {
		resource,
		authorization_servers: [copilotEntraAuthorizationServer],
		scopes_supported: [...request.scopes],
		required: false,
	};
}
