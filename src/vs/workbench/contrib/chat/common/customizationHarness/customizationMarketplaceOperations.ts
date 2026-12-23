/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICustomizationMarketplaceEntry, ICustomizationMarketplaceSourceEntry, ICustomizationMarketplaceSourcePage, ICustomizationMarketplaceSourceQuery } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ICustomizationInventory } from './customizationHarnessTypes.js';
import { ICustomizationPluginContents } from './customizationPluginOperations.js';

/**
 * A plugin marketplace configured in a harness.
 */
export interface ICustomizationMarketplace {
	/** Identity of the marketplace within its harness. */
	readonly id: string;
	readonly label: string;
	/** The source the marketplace was added from, such as `owner/repo` or a Git URL. */
	readonly source: string;
	/** Configured by the harness rather than added by the user. */
	readonly isDefault: boolean;
	/** Required by policy, so it cannot be removed. */
	readonly managed: boolean;
	/** `false` when the marketplace is configured but cannot currently be read. */
	readonly available: boolean;
	/** Provided by the user's GitHub team. */
	readonly teamProvided?: boolean;
	/** Provided by the workspace rather than the user's settings, so it can't be removed here. */
	readonly workspaceProvided?: boolean;
	/** Folder with the marketplace's downloaded content, in the client's URI space. */
	readonly contentUri?: URI;
	/** Whether installed plugins update automatically. Absent when the harness can't report it. */
	readonly autoUpdate?: boolean;
	/** Set when the admin determines {@link autoUpdate} through managed settings, so the user can't change it. */
	readonly autoUpdateManaged?: boolean;
}

export interface ICustomizationMarketplaceRemoveResult {
	readonly removed: boolean;
	/** Names of installed plugins that prevented removal. Removing with `force` uninstalls them. */
	readonly dependentPlugins?: readonly string[];
}

export interface ICustomizationMarketplaceRefreshResult {
	readonly marketplaceId: string;
	/** Localized reason the refresh failed. */
	readonly error?: string;
}

/**
 * Who recommends a marketplace plugin.
 */
export interface ICustomizationMarketplacePluginRecommendation {
	/** `workspace`: the session's workspace, for example its settings. `organization`: the organization's managed settings. */
	readonly source: 'workspace' | 'organization';
	/** Why it is recommended, as the recommender explained it. */
	readonly reason?: string;
}

/**
 * A plugin of a marketplace that {@link ICustomizationMarketplaceOperations.query} listed.
 */
export interface ICustomizationMarketplacePluginEntry extends ICustomizationMarketplaceSourceEntry {
	readonly recommendation?: ICustomizationMarketplacePluginRecommendation;
	/**
	 * The enabled state the organization requires for the plugin. `false` means the organization doesn't allow
	 * installing or enabling it.
	 */
	readonly organizationRequiredEnabled?: boolean;
}

export interface ICustomizationMarketplacePluginPage extends ICustomizationMarketplaceSourcePage {
	readonly items: readonly ICustomizationMarketplacePluginEntry[];
}

/**
 * Marketplace management owned by a harness.
 */
export interface ICustomizationMarketplaceOperations {
	/**
	 * The configured marketplaces. Additions, removals, and refreshes are observed through it, and it reports a new
	 * inventory whenever what {@link query} lists changes, such as which plugins are recommended.
	 */
	readonly marketplaces: IObservable<ICustomizationInventory<ICustomizationMarketplace>>;
	add(source: string): Promise<ICustomizationMarketplace>;
	remove(marketplaceId: string, options?: { readonly force?: boolean }): Promise<ICustomizationMarketplaceRemoveResult>;
	/** Refreshes one marketplace, or all of them when no ID is given. */
	refresh(marketplaceId?: string): Promise<readonly ICustomizationMarketplaceRefreshResult[]>;
	/**
	 * Lists the plugins of one marketplace, filtered by the query text. Install a result with the plugin operations'
	 * `install({ kind: 'marketplace', marketplaceId, plugin })`, where `plugin` is {@link getMarketplacePluginName} of
	 * the result. The results stay valid until {@link marketplaces} reports a new inventory.
	 */
	query(marketplaceId: string, query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplacePluginPage>;
	/**
	 * Reads what a plugin of a marketplace contains before it is installed. Resolves with `undefined` when the
	 * plugin's content can't be read. Absent when the harness can't read uninstalled plugins.
	 */
	resolvePluginContents?(marketplaceId: string, plugin: string, token: CancellationToken): Promise<ICustomizationPluginContents | undefined>;
	/** Turns automatic plugin updates from one marketplace on or off. Absent when the harness can't change it. */
	setAutoUpdate?(marketplaceId: string, enabled: boolean): Promise<void>;
}

/**
 * The name of a plugin that {@link ICustomizationMarketplaceOperations.query} listed, which installing it from its
 * marketplace takes.
 */
export function getMarketplacePluginName(entry: Pick<ICustomizationMarketplaceEntry, 'displayName' | 'installation'>): string {
	const installation = entry.installation;
	return (installation?.kind === 'configuredPlugin' || installation?.kind === 'providerPlugin') && installation.name ? installation.name : entry.displayName;
}
