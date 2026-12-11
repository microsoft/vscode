/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { RootState } from './state/sessionState.js';

/**
 * Root transient config key carrying the local Agent Host's evaluated GitHub Environments
 * remote-control policy ({@link IGitHubEnvironmentsHostPolicyV1}). Absent when the host has
 * not resolved the policy yet or does not advertise it. Withdrawn with `null`.
 */
export const GITHUB_ENVIRONMENTS_POLICY_KEY = 'vscode.githubEnvironments.policy';

export const gitHubEnvironmentsHostPolicyStates = ['allowed', 'disabled', 'requireSSOUnsatisfied'] as const;
export type GitHubEnvironmentsHostPolicyState = typeof gitHubEnvironmentsHostPolicyStates[number];

export interface IGitHubEnvironmentsHostPolicyV1 {
	readonly schemaVersion: 1;
	readonly state: GitHubEnvironmentsHostPolicyState;
}

/** Whether a host-advertised policy state prohibits GitHub Environments. */
export function isGitHubEnvironmentsHostPolicyDenied(state: GitHubEnvironmentsHostPolicyState | undefined): boolean {
	return state === 'disabled' || state === 'requireSSOUnsatisfied';
}

/** Validating reader for {@link GITHUB_ENVIRONMENTS_POLICY_KEY}. Never casts untrusted wire values. */
export function readGitHubEnvironmentsHostPolicy(value: unknown): GitHubEnvironmentsHostPolicyState | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const record = value as Readonly<Record<string, unknown>>;
	if (record.schemaVersion !== 1) {
		return undefined;
	}
	const state = record.state;
	return typeof state === 'string' && (gitHubEnvironmentsHostPolicyStates as readonly string[]).includes(state)
		? state as GitHubEnvironmentsHostPolicyState
		: undefined;
}

/** Reads {@link GITHUB_ENVIRONMENTS_POLICY_KEY} from a host's {@link RootState}, or `undefined` when absent or malformed. */
export function readGitHubEnvironmentsHostPolicyFromRootState(rootState: RootState | Error | undefined): GitHubEnvironmentsHostPolicyState | undefined {
	if (!rootState || rootState instanceof Error) {
		return undefined;
	}
	return readGitHubEnvironmentsHostPolicy(rootState.config?.values?.[GITHUB_ENVIRONMENTS_POLICY_KEY]);
}

/**
 * Auth context used to approximate `remoteControl.mode === 'requireSSO'` on the host:
 * - `organizations`: GitHub.com organization logins from `/copilot_internal/user` (`organization_login_list`).
 * - `enterpriseHost`: configured GHE.com host (e.g. `octocorp.ghe.com`), or `undefined` for github.com.
 */
export interface IRemoteControlAuthContext {
	readonly organizations?: readonly string[];
	readonly enterpriseHost?: string;
}

/**
 * Normalizes a GitHub Enterprise Cloud with data residency identifier to its lowercase tenant slug.
 * Accepts a full URL (`https://octocorp.ghe.com` or `https://api.octocorp.ghe.com`), a bare host
 * (`octocorp.ghe.com` or `api.octocorp.ghe.com`), or a bare tenant slug (`octocorp`).
 */
export function tenantSlugFromGheComHost(host: string): string | undefined {
	const normalized = host.trim().replace(/\/+$/, '').toLowerCase();
	if (!normalized) {
		return undefined;
	}
	let hostname: string;
	try {
		const parsed = new URL(normalized.includes('://') ? normalized : `https://${normalized}`);
		hostname = parsed.hostname;
	} catch {
		return undefined;
	}
	let tenant: string;
	if (hostname.endsWith('.ghe.com')) {
		tenant = hostname.slice(0, -'.ghe.com'.length);
		if (tenant.startsWith('api.')) {
			tenant = tenant.slice('api.'.length);
		}
	} else if (hostname === normalized) {
		tenant = hostname;
	} else {
		return undefined;
	}
	if (!tenant || tenant.includes('.')) {
		return undefined;
	}
	return tenant;
}

function readStringList(value: unknown): readonly string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
}

/**
 * Evaluates a `remoteControl` managed-settings object against the current account's
 * organization membership and GHE.com host (the client-side approximation of `requireSSO`;
 * Mission Control remains authoritative for token-level SAML SSO enforcement).
 */
export function evaluateRemoteControlPolicy(
	remoteControl: Readonly<Record<string, unknown>> | undefined,
	auth: IRemoteControlAuthContext | undefined,
): GitHubEnvironmentsHostPolicyState {
	if (remoteControl === undefined) {
		return 'allowed';
	}
	const mode = remoteControl.mode;
	if (mode === 'enabled') {
		return 'allowed';
	}
	if (mode === 'disabled') {
		return 'disabled';
	}
	if (mode === 'requireSSO') {
		const allowedOrgs = readStringList(remoteControl.githubDotComOrganizations);
		const allowedDomains = readStringList(remoteControl.githubEnterpriseCloudDomains);
		if (allowedOrgs.length === 0 && allowedDomains.length === 0) {
			return 'requireSSOUnsatisfied';
		}

		const userOrgs = auth?.organizations ?? [];
		const orgMatched = allowedOrgs.some(required =>
			userOrgs.some(org => org.toLowerCase() === required.toLowerCase())
		);
		if (orgMatched) {
			return 'allowed';
		}

		const authSlug = auth?.enterpriseHost ? tenantSlugFromGheComHost(auth.enterpriseHost) : undefined;
		if (authSlug) {
			const domainMatched = allowedDomains.some(domain => tenantSlugFromGheComHost(domain) === authSlug);
			if (domainMatched) {
				return 'allowed';
			}
		}

		return 'requireSSOUnsatisfied';
	}
	// Other or future modes are forwarded to Mission Control to enforce.
	return 'allowed';
}
