/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CopilotServiceKind, ICopilotTokenInfo, IDefaultAccount, IDefaultAccountAuthenticationProvider, IPolicyData } from '../../../base/common/defaultAccount.js';
import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IManagedSettingsFreshness, MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED } from '../../policy/common/managedSettingsFreshness.js';

/**
 * Well-known GitHub URL paths used with {@link IDefaultAccountService.resolveGitHubUrl}.
 */
export const GitHubPaths = {
	copilotSettings: 'settings/copilot/features',
	billingBudgets: 'settings/copilot/features?utm_source=vscode',
	copilotUpgrade: 'github-copilot/upgrade?utm_source=vscode',
} as const;

/**
 * Outcome of the last `/copilot_internal/managed_settings` fetch.
 * - A numeric HTTP status code indicates the server responded with that code.
 * - `'ok'`: response parsed and adapted successfully (including an empty `{}` body).
 * - `'no-url'`: no `managedSettingsUrl` configured in product.json.
 * - `'no-response'`: network error, all sessions rejected, or active rate-limit backoff.
 * - `'parse-error'`: response received but JSON parsing failed.
 * - `null`: never fetched.
 */
export type ManagedSettingsFetchStatus = number | 'ok' | 'no-url' | 'no-response' | 'parse-error' | null;

export const MANAGED_SETTINGS_UPDATE_REQUIRED_ERROR_CODE = 'client_update_required';

export interface IManagedSettingsCompatibilityError {
	readonly errorCode: typeof MANAGED_SETTINGS_UPDATE_REQUIRED_ERROR_CODE;
	readonly clientVersion?: string;
	readonly minimumClientVersion?: string;
}

export interface IDefaultAccountRefreshOptions {
	readonly forceRefresh?: boolean;
	/** Refreshes entitlement data even when its cache is fresh. */
	readonly refreshEntitlements?: boolean;
	/** Allows an explicit user action to retry managed settings after a failed attempt. */
	readonly retryManagedSettings?: boolean;
}

export interface IDefaultAccountProvider {
	readonly defaultAccount: IDefaultAccount | null;
	readonly onDidChangeDefaultAccount: Event<IDefaultAccount | null>;
	readonly policyData: IPolicyData | null;
	readonly onDidChangePolicyData: Event<IPolicyData | null>;
	readonly copilotTokenInfo: ICopilotTokenInfo | null;
	readonly onDidChangeCopilotTokenInfo: Event<ICopilotTokenInfo | null>;
	readonly managedSettingsFetchStatus: ManagedSettingsFetchStatus;
	/** Timestamp (ms) of the last managed-settings fetch, or `null` if never fetched. */
	readonly managedSettingsFetchedAt: number | null;
	/** The raw JSON response from the managed-settings endpoint, for diagnostics. */
	readonly managedSettingsRawResponse: unknown;
	readonly managedSettingsCompatibilityError: IManagedSettingsCompatibilityError | null;
	readonly onDidChangeManagedSettingsCompatibilityError: Event<IManagedSettingsCompatibilityError | null>;
	readonly managedSettingsFreshness: IManagedSettingsFreshness;
	readonly onDidChangeManagedSettingsFreshness: Event<IManagedSettingsFreshness>;
	getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider;

	/**
	 * Resolves a GitHub path against the selected session's enterprise server, or `https://github.com` for a non-enterprise provider.
	 * Returns `undefined` when enterprise authentication is selected but the session's server is unavailable.
	 */
	resolveGitHubUrl(path: string): string | undefined;

	refresh(options?: IDefaultAccountRefreshOptions): Promise<IDefaultAccount | null>;
	/**
	 * Signs in with the default scopes and any `additionalScopes`. With `keepMinimalSignIn`, when the account is already
	 * signed in without the default scopes, for example through Settings Sync, that sign-in's scopes replace the default scopes.
	 */
	signIn(options?: { additionalScopes?: readonly string[]; keepMinimalSignIn?: boolean;[key: string]: unknown }): Promise<IDefaultAccount | null>;

	/**
	 * Signs out the default account: removes its sessions and clears its extension usage and access.
	 * A Microsoft account's linked GitHub account is signed out first.
	 */
	signOut(): Promise<void>;

	/**
	 * Remembers a Microsoft account as the default account. The choice is stored for the application: this window's
	 * default account is updated before the returned promise resolves, and other open windows update when they see
	 * the stored choice change. Does nothing when the Microsoft default account is not enabled.
	 */
	rememberMicrosoftAccount(account: { readonly id: string; readonly label: string }, service: CopilotServiceKind): Promise<void>;

	/**
	 * Forgets the remembered Microsoft account. The choice is stored for the application: this window's default account
	 * is updated before the returned promise resolves, and other open windows update when they see the stored choice change.
	 */
	forgetMicrosoftAccount(): Promise<void>;
}

export const IDefaultAccountService = createDecorator<IDefaultAccountService>('defaultAccountService');

export interface IDefaultAccountService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeDefaultAccount: Event<IDefaultAccount | null>;
	readonly onDidChangePolicyData: Event<IPolicyData | null>;
	readonly policyData: IPolicyData | null;
	readonly currentDefaultAccount: IDefaultAccount | null;
	readonly copilotTokenInfo: ICopilotTokenInfo | null;
	readonly onDidChangeCopilotTokenInfo: Event<ICopilotTokenInfo | null>;
	readonly managedSettingsFetchStatus: ManagedSettingsFetchStatus;
	/** Timestamp (ms) of the last managed-settings fetch, or `null` if never fetched. */
	readonly managedSettingsFetchedAt: number | null;
	/** The raw JSON response from the managed-settings endpoint, for diagnostics. */
	readonly managedSettingsRawResponse: unknown;
	readonly managedSettingsCompatibilityError: IManagedSettingsCompatibilityError | null;
	readonly onDidChangeManagedSettingsCompatibilityError: Event<IManagedSettingsCompatibilityError | null>;
	readonly managedSettingsFreshness: IManagedSettingsFreshness;
	readonly onDidChangeManagedSettingsFreshness: Event<IManagedSettingsFreshness>;
	getDefaultAccount(): Promise<IDefaultAccount | null>;
	getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider;
	setDefaultAccountProvider(provider: IDefaultAccountProvider): void;
	refresh(options?: IDefaultAccountRefreshOptions): Promise<IDefaultAccount | null>;
	/**
	 * Signs in with the default scopes and any `additionalScopes`. With `keepMinimalSignIn`, when the account is already
	 * signed in without the default scopes, for example through Settings Sync, that sign-in's scopes replace the default scopes.
	 */
	signIn(options?: { additionalScopes?: readonly string[]; keepMinimalSignIn?: boolean;[key: string]: unknown }): Promise<IDefaultAccount | null>;

	/**
	 * Signs out the default account: removes its sessions and clears its extension usage and access.
	 * A Microsoft account's linked GitHub account is signed out first.
	 */
	signOut(): Promise<void>;

	/**
	 * Remembers a Microsoft account as the default account. The choice is stored for the application: this window's
	 * default account is updated before the returned promise resolves, and other open windows update when they see
	 * the stored choice change. Does nothing when the Microsoft default account is not enabled.
	 */
	rememberMicrosoftAccount(account: { readonly id: string; readonly label: string }, service: CopilotServiceKind): Promise<void>;

	/**
	 * Forgets the remembered Microsoft account. The choice is stored for the application: this window's default account
	 * is updated before the returned promise resolves, and other open windows update when they see the stored choice change.
	 */
	forgetMicrosoftAccount(): Promise<void>;

	/**
	 * Resolves a GitHub path against the selected session's enterprise server, or `https://github.com` for a non-enterprise provider.
	 * Returns `undefined` when enterprise authentication is selected but the session's server is unavailable.
	 */
	resolveGitHubUrl(path: string): string | undefined;
}

export { MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED };
