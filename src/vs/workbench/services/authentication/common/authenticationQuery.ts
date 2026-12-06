/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { AuthenticationSessionAccount } from './authentication.js';

/**
 * Base query interface with common properties
 */
export interface IBaseQuery {
	readonly providerId: string;
}

/**
 * Query interface for operations on a specific account within a provider
 */
export interface IAccountQuery extends IBaseQuery {
	readonly accountName: string;

	/**
	 * Get operations for a specific extension on this account
	 * @param extensionId The extension id
	 * @returns An account-extension query interface
	 */
	extension(extensionId: string): IAccountExtensionQuery;

	/**
	 * Get operations for a specific MCP server on this account
	 * @param mcpServerId The MCP server id
	 * @returns An account-MCP server query interface
	 */
	mcpServer(mcpServerId: string): IAccountMcpServerQuery;

	/**
	 * Get operations for all extensions on this account
	 * @returns An account-extensions query interface
	 */
	extensions(): IAccountExtensionsQuery;

	/**
	 * Get operations for all MCP servers on this account
	 * @returns An account-MCP servers query interface
	 */
	mcpServers(): IAccountMcpServersQuery;

	/**
	 * Get operations for all entities (extensions and MCP servers) on this account
	 * @returns An account-entities query interface for type-agnostic operations
	 */
	entities(): IAccountEntitiesQuery;
}

/**
 * Query interface for operations on a specific extension within a specific account
 */
export interface IAccountExtensionQuery extends IBaseQuery {
	readonly accountName: string;
	readonly extensionId: string;

	/**
	 * Set access permission for this extension on this account
	 * @param allowed True to allow, false to deny access
	 * @param extensionName Optional extension name for display purposes
	 */
	setAccessAllowed(allowed: boolean, extensionName?: string): void;

	/**
	 * Get usage history for this extension on this account
	 * @returns Array of usage records
	 */
	getUsage(): {
		readonly extensionId: string;
		readonly extensionName: string;
		readonly scopes: readonly string[];
		readonly lastUsed: number;
	}[];

	/**
	 * Check if this extension is trusted (defined in product.json)
	 * @returns True if the extension is trusted, false otherwise
	 */
	isTrusted(): boolean;
}

/**
 * Query interface for operations on a specific MCP server within a specific account
 */
export interface IAccountMcpServerQuery extends IBaseQuery {
	readonly accountName: string;
	readonly mcpServerId: string;

	/**
	 * Check if this MCP server is allowed to access this account
	 * @returns True if allowed, false if denied, undefined if not yet decided
	 */
	isAccessAllowed(): boolean | undefined;

	/**
	 * Set access permission for this MCP server on this account
	 * @param allowed True to allow, false to deny access
	 * @param mcpServerName Optional MCP server name for display purposes
	 */
	setAccessAllowed(allowed: boolean, mcpServerName?: string): void;

	/**
	 * Get usage history for this MCP server on this account
	 * @returns Array of usage records
	 */
	getUsage(): {
		readonly mcpServerId: string;
		readonly mcpServerName: string;
		readonly scopes: readonly string[];
		readonly lastUsed: number;
	}[];
}

/**
 * Query interface for operations on all extensions within a specific account
 */
export interface IAccountExtensionsQuery extends IBaseQuery {
	readonly accountName: string;

	/**
	 * Get all extensions that have access to this account with their trusted state
	 * @returns Array of objects containing extension data including trusted state
	 */
	getAllowedExtensions(): { id: string; name: string; allowed?: boolean; lastUsed?: number; trusted?: boolean }[];
}

/**
 * Query interface for operations on all MCP servers within a specific account
 */
export interface IAccountMcpServersQuery extends IBaseQuery {
	readonly accountName: string;

	/**
	 * Get all MCP servers that have access to this account with their trusted state
	 * @returns Array of objects containing MCP server data including trusted state
	 */
	getAllowedMcpServers(): { id: string; name: string; allowed?: boolean; lastUsed?: number; trusted?: boolean; url?: string; agentHost?: { authority: string; label: string } }[];
}

/**
 * Query interface for type-agnostic operations on all entities (extensions and MCP servers) within a specific account
 */
export interface IAccountEntitiesQuery extends IBaseQuery {
	readonly accountName: string;

	/**
	 * Get the total count of entities that have used this account
	 * @returns Object with counts for extensions and MCP servers
	 */
	getEntityCount(): { extensions: number; mcpServers: number; total: number };
}

/**
 * Query interface for operations on a specific extension within a provider
 */
export interface IProviderExtensionQuery extends IBaseQuery {
	readonly extensionId: string;

	/**
	 * Get the preferred account for this extension within this provider
	 * @returns The account name, or undefined if no preference is set
	 */
	getPreferredAccount(): string | undefined;

	/**
	 * Set the preferred account for this extension within this provider
	 * @param account The account to set as preferred
	 */
	setPreferredAccount(account: AuthenticationSessionAccount): void;
}

/**
 * Query interface for operations on a specific MCP server within a provider
 */
export interface IProviderMcpServerQuery extends IBaseQuery {
	readonly mcpServerId: string;

	/**
	 * Get the preferred account for this MCP server within a provider
	 * @returns The account name, or undefined if no preference is set
	 */
	getPreferredAccount(): string | undefined;

	/**
	 * Set the preferred account for this MCP server within a provider
	 * @param account The account to set as preferred
	 */
	setPreferredAccount(account: AuthenticationSessionAccount): void;
}

/**
 * Query interface for provider-scoped operations
 */
export interface IProviderQuery extends IBaseQuery {
	/**
	 * Get operations for a specific account within this provider
	 * @param accountName The account name
	 * @returns An account query interface
	 */
	account(accountName: string): IAccountQuery;

	/**
	 * Get operations for a specific extension within this provider
	 * @param extensionId The extension id
	 * @returns A provider-extension query interface
	 */
	extension(extensionId: string): IProviderExtensionQuery;

	/**
	 * Get operations for a specific MCP server within this provider
	 * @param mcpServerId The MCP server id
	 * @returns A provider-MCP server query interface
	 */
	mcpServer(mcpServerId: string): IProviderMcpServerQuery;
}

/**
 * Query interface for extension-scoped operations (cross-provider)
 */
export interface IExtensionQuery {
	readonly extensionId: string;

	/**
	 * Get all providers where this extension has access
	 * @param includeInternal Whether to include internal providers (starting with INTERNAL_AUTH_PROVIDER_PREFIX)
	 * @returns Array of provider IDs
	 */
	getProvidersWithAccess(includeInternal?: boolean): Promise<string[]>;

	/**
	 * Get account preferences for this extension across all providers
	 * @param includeInternal Whether to include internal providers (starting with INTERNAL_AUTH_PROVIDER_PREFIX)
	 * @returns Map of provider ID to account name
	 */
	getAllAccountPreferences(includeInternal?: boolean): Map<string, string>;
}

/**
 * Query interface for MCP server-scoped operations (cross-provider)
 */
export interface IMcpServerQuery {
	readonly mcpServerId: string;

	/**
	 * Get all providers where this MCP server has access
	 * @param includeInternal Whether to include internal providers (starting with INTERNAL_AUTH_PROVIDER_PREFIX)
	 * @returns Array of provider IDs
	 */
	getProvidersWithAccess(includeInternal?: boolean): Promise<string[]>;

	/**
	 * Get account preferences for this MCP server across all providers
	 * @param includeInternal Whether to include internal providers (starting with INTERNAL_AUTH_PROVIDER_PREFIX)
	 * @returns Map of provider ID to account name
	 */
	getAllAccountPreferences(includeInternal?: boolean): Map<string, string>;
}

/**
 * Main authentication query service interface
 */
export const IAuthenticationQueryService = createDecorator<IAuthenticationQueryService>('IAuthenticationQueryService');
export interface IAuthenticationQueryService {
	readonly _serviceBrand: undefined;

	/**
	 * Get operations for a specific authentication provider
	 * @param providerId The authentication provider id
	 * @returns A provider query interface
	 */
	provider(providerId: string): IProviderQuery;

	/**
	 * Get operations for a specific extension across all providers
	 * @param extensionId The extension id
	 * @returns An extension query interface
	 */
	extension(extensionId: string): IExtensionQuery;

	/**
	 * Get operations for a specific MCP server across all providers
	 * @param mcpServerId The MCP server id
	 * @returns An MCP server query interface
	 */
	mcpServer(mcpServerId: string): IMcpServerQuery;
}
