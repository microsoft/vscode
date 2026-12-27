/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ManagedSettingsData } from './policy.js';

export interface IQuotaSnapshotData {
	readonly overage_count: number;
	readonly overage_entitlement: number;
	readonly overage_permitted: boolean;
	readonly credits_used?: number;
	readonly percent_remaining: number;
	readonly unlimited: boolean;
	readonly quota_reset_at?: number;
	readonly token_based_billing?: boolean;
	readonly entitlement?: string;
	readonly quota_remaining?: number;
	readonly has_quota?: boolean;
}

export interface ILegacyQuotaSnapshotData {
	readonly limited_user_quotas?: {
		readonly chat: number;
		readonly completions: number;
	};
	readonly monthly_quotas?: {
		readonly chat: number;
		readonly completions: number;
	};
}

export interface IEntitlementsData extends ILegacyQuotaSnapshotData {
	readonly access_type_sku: string;
	readonly chat_enabled: boolean;
	readonly assigned_date: string;
	readonly can_signup_for_limited: boolean;
	readonly copilot_plan: string;
	readonly organization_login_list: string[];
	readonly is_staff?: boolean;
	readonly analytics_tracking_id: string;
	readonly limited_user_reset_date?: string; 	// for Copilot Free
	readonly quota_reset_date?: string; 		// for all other Copilot SKUs
	readonly quota_reset_date_utc?: string; 	// for all other Copilot SKUs (includes time)
	readonly token_based_billing?: boolean;
	readonly can_upgrade_plan?: boolean;
	readonly cloud_sessions_enabled?: boolean;
	readonly cloud_session_storage_enabled?: boolean;
	/** Who pays for the user's Copilot (enterprise, organization or the user), when the server sends it. */
	readonly billable_owner?: {
		readonly universal_key: string;
		readonly account_type: string;
	} | null;
	readonly quota_snapshots?: {
		chat?: IQuotaSnapshotData;
		completions?: IQuotaSnapshotData;
		premium_interactions?: IQuotaSnapshotData;
	};
	readonly endpoints?: Record<string, string>;
}

export interface IPolicyData {
	readonly mcp?: boolean;
	readonly chat_preview_features_enabled?: boolean;
	readonly chat_agent_enabled?: boolean;
	readonly cloud_session_storage_enabled?: boolean;
	readonly mcpRegistryUrl?: string;
	readonly mcpAccess?: 'allow_all' | 'registry_only';

	/**
	 * Normalized enterprise-managed settings, keyed by dot-separated managed-settings
	 * paths such as `permissions.disableBypassPermissionsMode`. This is the single
	 * channel for enterprise-managed configuration: server-delivered settings and
	 * native MDM settings both project into this bag, so policy `value()` callbacks
	 * behave identically regardless of source. Structured settings (e.g.
	 * `enabledPlugins`, `extraKnownMarketplaces`) are carried as canonical JSON strings.
	 */
	readonly managedSettings?: ManagedSettingsData;

	/**
	 * Whether at least one managed-settings delivery channel currently contributes governance.
	 * The harness permissions `vscode.temporaryAllowLocalHarness` and `vscode.allowedHarnesses` do
	 * not contribute to this flag; other settings retain presence-based governance.
	 *
	 * Unlike {@link managedSettings}, this also reflects structured runtime-owned keys that the
	 * policy projection does not retain.
	 */
	readonly managedSettingsActive?: boolean;
}

export interface ICopilotTokenInfo {
	readonly sn?: string;
	readonly fcv1?: string;
	readonly st?: string;
}

export interface IDefaultAccountAuthenticationProvider {
	readonly id: string;
	readonly name: string;
	readonly enterprise: boolean;
}

/** A Copilot service that a Microsoft sign-in can use. */
export type CopilotServiceKind = 'github' | 'm365';

export interface IDefaultAccount {
	readonly authenticationProvider: IDefaultAccountAuthenticationProvider;
	/** Stable provider account ID, when available, independent of the current session. */
	readonly accountId?: string;
	readonly accountName: string;
	readonly sessionId: string;
	readonly enterprise: boolean;
	readonly entitlementsData?: IEntitlementsData | null;

	/** The Copilot service chosen for a remembered Microsoft account. */
	readonly copilotService?: CopilotServiceKind;

	/**
	 * The GitHub account linked to a Microsoft account on GitHub Copilot, when it has one.
	 * Read it through {@link asGitHubAccount}.
	 */
	readonly linkedGitHubAccount?: IGitHubDefaultAccount;
}

/** The fields of a default account that identify its GitHub account and the authentication session to use for it. */
export type IGitHubDefaultAccount = Pick<IDefaultAccount, 'authenticationProvider' | 'accountId' | 'accountName' | 'sessionId' | 'enterprise'>;

/** The id of the Microsoft authentication provider, whose account can be the default account when the user chose it. */
export const MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID = 'microsoft';

/**
 * Returns the default account as a GitHub account: a GitHub account itself, a Microsoft account's linked GitHub
 * account, or `undefined` when there is no default account or a Microsoft account has no link. Code that makes
 * GitHub requests for the default account reads it through here.
 * Callers that handle a missing default account differently from a Microsoft one must check the account itself.
 */
export function asGitHubAccount(account: IDefaultAccount | null | undefined): IGitHubDefaultAccount | undefined {
	if (!account) {
		return undefined;
	}
	return account.authenticationProvider.id === MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID ? account.linkedGitHubAccount : account;
}

/**
 * Returns the account to show to a person for the default account: its GitHub account when it has one (see {@link asGitHubAccount}), otherwise the account itself.
 * For display only: code that compares, looks up or stores an account reads the default account's own fields.
 */
export function asShownAccount(account: IDefaultAccount | null | undefined): Pick<IDefaultAccount, 'authenticationProvider' | 'accountName' | 'sessionId'> | undefined {
	return asGitHubAccount(account) ?? account ?? undefined;
}

/** Parses the `key=value;...` fields that precede the signature of a `copilot_internal/v2/token` token. */
export function parseCopilotTokenFields(token: string): Map<string, string> {
	const result = new Map<string, string>();
	for (const field of token.split(':')[0].split(';')) {
		const [key, value] = field.split('=');
		result.set(key, value);
	}
	return result;
}
