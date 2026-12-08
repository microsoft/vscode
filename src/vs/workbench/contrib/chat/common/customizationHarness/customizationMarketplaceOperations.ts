/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { ICustomizationMarketplaceSourcePage, ICustomizationMarketplaceSourceQuery } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ICustomizationInventory } from './customizationHarnessTypes.js';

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
 * Marketplace management owned by a harness.
 */
export interface ICustomizationMarketplaceOperations {
	/** The configured marketplaces. Additions, removals, and refreshes are observed through it. */
	readonly marketplaces: IObservable<ICustomizationInventory<ICustomizationMarketplace>>;
	add(source: string): Promise<ICustomizationMarketplace>;
	remove(marketplaceId: string, options?: { readonly force?: boolean }): Promise<ICustomizationMarketplaceRemoveResult>;
	/** Refreshes one marketplace, or all of them when no ID is given. */
	refresh(marketplaceId?: string): Promise<readonly ICustomizationMarketplaceRefreshResult[]>;
	/** Lists the plugins of one marketplace, filtered by the query text. Install a result with the plugin operations. */
	query(marketplaceId: string, query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
}
