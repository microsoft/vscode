/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { Event } from '../../../base/common/event.js';
import { isExpired } from '../../../base/common/date.js';
import { isObject } from '../../../base/common/types.js';
import { vArray, vObj, vOptionalProp, vString, vUnknown } from '../../../base/common/validation.js';
import type { AuthenticateParams, IAgentHostAuthTokenRequest } from './agent.js';
import type { ProtectedResourceMetadata } from './state/protocol/state.js';
import { AhpErrorCodes, ProtocolError } from './state/sessionProtocol.js';

export interface IAgentHostCredentialPrincipal {
	readonly apiOrigin: string;
	readonly userId: string;
}

/** A validated credential captured for one connection and protected resource. */
export interface IAgentHostScopedCredential {
	readonly resource: string;
	readonly token: string;
	readonly expiresAt: number | undefined;
	readonly revision: number;
	readonly scopes?: readonly string[];
	readonly isUsable?: () => boolean;
}

/** A host-owned credential source, never serialized through AHP. */
export interface IAgentHostCredentialSource {
	readonly principal?: IAgentHostCredentialPrincipal;
	getCredential(request: IAgentHostAuthTokenRequest): IAgentHostScopedCredential | undefined;
	/** Creates a chat-bound authority to re-sponsor unsent work after an authenticated reconnect. */
	createQueuedCredentialSource?(chat: string): IAgentHostQueuedCredentialSource;
}

export interface IAgentHostQueuedCredentialSource {
	readonly onDidChange: Event<void>;
	/** Returns a live, authorized sponsor for this pending message, never a disposed source. */
	resolve(): IAgentHostCredentialSource | undefined;
}

export interface IAgentHostAuthenticationScope extends IAgentHostCredentialSource, IDisposable {
	authenticate(params: AuthenticateParams, resources: readonly string[]): Promise<void>;
	validate(params: AuthenticateParams): Promise<AuthenticateParams>;
}

const capturedSourceKeys = new WeakMap<IAgentHostCredentialSource, string>();
const credentialIds = new WeakMap<IAgentHostScopedCredential, number>();
let nextCredentialId = 0;

/** A host-local deduplication key for captured grants, containing no tokens. */
export function getCapturedCredentialSourceKey(source: IAgentHostCredentialSource): string | undefined {
	return capturedSourceKeys.get(source);
}

export function normalizeAuthenticationScopes(scopes: readonly string[] | undefined): readonly string[] {
	return scopes ? [...new Set(scopes)].sort() : [];
}

export function parseCredentialPrincipal(serialized: string): IAgentHostCredentialPrincipal {
	const value: unknown = JSON.parse(serialized);
	if (!isRecord(value) || typeof value.apiOrigin !== 'string' || typeof value.userId !== 'string'
		|| !/^[1-9][0-9]*$/.test(value.userId) || new URL(value.apiOrigin).protocol !== 'https:') {
		throw new Error('Invalid persisted credential principal');
	}

	return { apiOrigin: value.apiOrigin, userId: value.userId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return isObject(value);
}

export function isScopedCredentialUsable(credential: IAgentHostScopedCredential): boolean {
	return (credential.expiresAt === undefined || Number.isFinite(credential.expiresAt))
		&& !isExpired(credential.expiresAt) && (credential.isUsable?.() ?? true);
}

export function isAuthRequiredError(error: unknown): error is ProtocolError {
	return error instanceof ProtocolError && error.code === AhpErrorCodes.AuthRequired;
}

const authRequiredErrorDataValidator = vObj({ resources: vArray(vUnknown()) });
const protectedResourceValidator = vObj({
	resource: vString(),
	authorization_servers: vOptionalProp(vArray(vString())),
	scopes_supported: vOptionalProp(vArray(vString())),
});

/** The protected resources an `AuthRequired` error names. VS Code hosts used to send them as a bare array. */
export function readAuthRequiredResources(data: unknown): ProtectedResourceMetadata[] {
	const resources = Array.isArray(data) ? data : authRequiredErrorDataValidator.validate(data).content?.resources ?? [];
	return resources.filter((resource): resource is ProtectedResourceMetadata => !protectedResourceValidator.validate(resource).error);
}

/** Captures an execution's credentials before awaiting work; later authentication cannot change them. */
export function captureCredentialSource(source: IAgentHostCredentialSource, resources: readonly ProtectedResourceMetadata[]): IAgentHostCredentialSource {
	const captured = new Map<string, IAgentHostScopedCredential>();
	for (const resource of resources) {
		const credential = source.getCredential({ resource: resource.resource });
		if (credential) {
			captured.set(resource.resource, credential);
		} else if (resource.required !== false) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The execution sponsor must authenticate', { resources: [resource] });
		}
	}
	const snapshot: IAgentHostCredentialSource = {
		principal: source.principal,
		getCredential: request => {
			const credential = captured.get(request.resource);
			if (!credential || !isScopedCredentialUsable(credential)) {
				return undefined;
			}
			return credential;
		},
	};
	capturedSourceKeys.set(snapshot, JSON.stringify([...captured].sort(([a], [b]) => a.localeCompare(b)).map(([resource, credential]) => {
		let id = credentialIds.get(credential);
		if (id === undefined) {
			id = ++nextCredentialId;
			credentialIds.set(credential, id);
		}
		return [resource, id, credential.revision, credential.expiresAt ?? null, normalizeAuthenticationScopes(credential.scopes)];
	})));
	return snapshot;
}
