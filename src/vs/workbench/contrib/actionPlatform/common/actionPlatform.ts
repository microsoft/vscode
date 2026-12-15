/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { ACTION_PLATFORM_DEFAULT_SCOPE, parseTokenScope } from '../../../../platform/actionPlatformRequest/common/actionPlatformCli.js';

export const ACTION_PLATFORM_AUTH_PROVIDER_ID = 'actionplatform';
export const ACTION_PLATFORM_AUTH_PROVIDER_LABEL = 'Action Platform';
export const ACTION_PLATFORM_CLIENT_ID = 'action-platform-cli';
export const ACTION_PLATFORM_CLIENT_NAME = 'action-studio';
export const DEVICE_CODE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';

export const enum ActionPlatformSettings {
	ServerUrl = 'actionPlatform.serverUrl',
	Organization = 'actionPlatform.organization',
	TokenScope = 'actionPlatform.tokenScope',
}

export const enum ActionPlatformCommands {
	SignIn = 'actionPlatform.signIn',
	SignOut = 'actionPlatform.signOut',
	SwitchAccount = 'actionPlatform.switchAccount',
	SwitchServer = 'actionPlatform.switchServer',
	ToggleSession = 'actionPlatform.toggleSession',
	OpenSettings = 'actionPlatform.openSettings',
	SignInWithToken = 'actionPlatform.signInWithToken',
	ShowWelcome = 'actionPlatform.showWelcome',
	UseLocally = 'actionPlatform.useLocally',
	AddLocalFolder = 'actionPlatform.addLocalFolder',
	RemoveLocalApp = 'actionPlatform.removeLocalApp',
}

export type ActionPlatformTokenScope = 'read' | 'write' | 'release' | 'admin';

export const ACTION_PLATFORM_TOKEN_SCOPES: readonly ActionPlatformTokenScope[] = ['read', 'write', 'release', 'admin'];

export interface IActionPlatformDeviceCode {
	readonly device_code: string;
	readonly user_code: string;
	readonly verification_uri?: string;
	readonly verification_uri_complete?: string;
	readonly expires_in?: number;
	readonly interval?: number;
}

export interface IActionPlatformDeviceToken {
	readonly access_token: string;
	readonly scope?: string;
}

export interface IActionPlatformIssuedToken {
	readonly id: string;
	readonly token: string;
	readonly scope: string[];
}

export interface IActionPlatformOrganization {
	readonly id: string;
	readonly name: string;
	readonly slug: string;
}

export interface IActionPlatformMe {
	readonly user: { readonly id: string; readonly name?: string | null; readonly email?: string | null };
	readonly organization: IActionPlatformOrganization | null;
	readonly scope?: string[];
}

export class ActionPlatformApiError extends Error {

	constructor(
		readonly status: number,
		message: string,
		readonly code?: string,
	) {
		super(message);
		this.name = 'ActionPlatformApiError';
	}

	static from(status: number, body: unknown): ActionPlatformApiError {
		const payload = isRecord(body) ? body : {};
		const detail = payload.detail;
		let code = typeof payload.error === 'string' ? payload.error : undefined;
		let message: string | undefined;

		if (!code && isRecord(detail) && typeof detail.code === 'string') {
			code = detail.code;
		}

		if (typeof detail === 'string') {
			message = detail;
		} else if (isRecord(detail) && typeof detail.detail === 'string') {
			message = detail.detail;
		} else if (typeof payload.error_description === 'string') {
			message = payload.error_description;
		}

		return new ActionPlatformApiError(status, message ?? code ?? `HTTP ${status}`, code);
	}
}

export function normalizeServerUrl(value: string | undefined): string | undefined {
	const trimmed = (value ?? '').trim().replace(/\/+$/, '');

	if (!trimmed) {
		return undefined;
	}

	try {
		const url = new URL(trimmed);

		return url.protocol === 'https:' || url.protocol === 'http:' ? trimmed : undefined;
	} catch {
		return undefined;
	}
}

export function tokenScopesFor(value: string | undefined): ActionPlatformTokenScope[] {
	return parseTokenScope(value?.trim() ? value : ACTION_PLATFORM_DEFAULT_SCOPE) as ActionPlatformTokenScope[];
}

export function resolveVerificationUri(server: string, start: IActionPlatformDeviceCode): string {
	const verify = start.verification_uri || `${server}/device`;

	if (/^https?:/.test(verify)) {
		return verify;
	}

	return `${server}${verify.startsWith('/') ? '' : '/'}${verify}`;
}

export interface IDeviceTokenPollOptions {
	readonly maxNetworkFailures?: number;
	readonly now?: () => number;
	readonly wait?: (millis: number, token: CancellationToken) => Promise<void>;
}

export async function pollDeviceToken<T>(
	start: Pick<IActionPlatformDeviceCode, 'interval' | 'expires_in'>,
	request: (token: CancellationToken) => Promise<T>,
	token: CancellationToken,
	options: IDeviceTokenPollOptions = {}
): Promise<T> {
	const now = options.now ?? Date.now;
	const wait = options.wait ?? timeout;
	const maxNetworkFailures = options.maxNetworkFailures ?? 5;
	const expires = now() + (start.expires_in || 600) * 1000;
	let interval = Math.max(1, start.interval || 5);
	let failures = 0;

	while (now() < expires) {
		await wait(interval * 1000, token);

		try {
			return await request(token);
		} catch (err) {
			if (isCancellationError(err) || token.isCancellationRequested) {
				throw err;
			}

			if (!(err instanceof ActionPlatformApiError)) {
				failures++;

				if (failures > maxNetworkFailures) {
					throw err;
				}

				continue;
			}

			failures = 0;

			switch (err.code) {
				case 'authorization_pending':
					continue;
				case 'slow_down':
					interval += 5;
					continue;
				case 'access_denied':
					throw new Error(localize('actionPlatform.accessDenied', "Sign-in was denied in the browser."));
				case 'expired_token':
					throw new Error(localize('actionPlatform.expiredToken', "The code expired before it was confirmed. Sign in again."));
				default:
					throw err;
			}
		}
	}

	throw new Error(localize('actionPlatform.timedOut', "Sign-in timed out. Sign in again."));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}
