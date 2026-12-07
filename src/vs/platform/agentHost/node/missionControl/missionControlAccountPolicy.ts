/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseCopilotTokenFields } from '../../../../base/common/defaultAccount.js';

/** Matches the desktop account-policy refresh interval. */
const accountPolicyMaxAge = 60 * 60 * 1000;
/** Bounds the requests, warnings and check-in delays of a refresh that keeps failing. */
const accountPolicyRetryDelay = 5 * 60 * 1000;
const accountPolicyRequestTimeout = 15_000;

interface ICachedAccountPolicy {
	/** `undefined` until a refresh has succeeded. */
	readonly previewFeaturesEnabled: boolean | undefined;
	readonly refreshAt: number;
	/** Orders overlapping requests, so an older outcome cannot replace a newer one. */
	readonly request: number;
}

/**
 * Reads the account's editor preview-features policy from its Copilot token. In a window, this
 * account policy disables the `ChatAgentHostGitHubEnvironments` policy setting; a standalone host
 * has no window to project it, so Mission Control registration reads it directly.
 *
 * Like desktop account policy, a failed refresh keeps the account's last fetched value, and an
 * account without a fetched value is not restricted. A failed refresh is retried after a delay.
 */
export class MissionControlAccountPolicy {
	private readonly _cache = new Map<string, ICachedAccountPolicy>();
	private _requests = 0;

	constructor(
		private readonly _fetch: typeof fetch,
		private readonly _onError: (error: unknown) => void,
		private readonly _now: () => number = Date.now,
	) { }

	async isGitHubEnvironmentDisabled(apiBase: string, accountId: string, credential: string): Promise<boolean> {
		const key = JSON.stringify([apiBase, accountId]);
		const cached = this._cache.get(key);
		if (cached && this._now() < cached.refreshAt) {
			return cached.previewFeaturesEnabled === false;
		}
		const request = ++this._requests;
		const update = (previewFeaturesEnabled: boolean | undefined, refreshAfter: number) => {
			const latest = this._cache.get(key);
			if (!latest || latest.request < request) {
				this._cache.set(key, { previewFeaturesEnabled, refreshAt: this._now() + refreshAfter, request });
			}
		};
		try {
			const previewFeaturesEnabled = await this._fetchPreviewFeaturesEnabled(apiBase, credential);
			update(previewFeaturesEnabled, accountPolicyMaxAge);
			return !previewFeaturesEnabled;
		} catch (error) {
			this._onError(error);
			update(this._cache.get(key)?.previewFeaturesEnabled, accountPolicyRetryDelay);
			return this._cache.get(key)?.previewFeaturesEnabled === false;
		}
	}

	private async _fetchPreviewFeaturesEnabled(apiBase: string, credential: string): Promise<boolean> {
		const response = await this._fetch(new URL('copilot_internal/v2/token', `${apiBase.replace(/\/$/, '')}/`), {
			headers: { Authorization: `Bearer ${credential}`, Accept: 'application/json' },
			redirect: 'error',
			signal: AbortSignal.timeout(accountPolicyRequestTimeout),
		});
		if (!response.ok) {
			throw new Error(`Copilot account policy request failed (${response.status})`);
		}
		const body: unknown = await response.json();
		const token = body && typeof body === 'object' ? (body as { token?: unknown }).token : undefined;
		if (typeof token !== 'string') {
			throw new Error('Copilot account policy response has no token');
		}
		// Matches desktop: preview features are disabled only when the flag is present and `0`.
		return parseCopilotTokenFields(token).get('editor_preview_features') !== '0';
	}
}
