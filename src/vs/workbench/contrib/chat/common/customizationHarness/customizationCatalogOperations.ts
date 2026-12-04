/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { ICustomizationMarketplaceResource, ICustomizationMarketplaceSourcePage, ICustomizationMarketplaceSourceQuery, ICustomizationMarketplaceSourceRecoveryAction } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IRecordedCustomizationMarketplaceResource } from '../customizationMarketplaceInstallService.js';
import { ICustomizationInventory } from './customizationHarnessTypes.js';

/**
 * Installation of catalog resources, such as Discover entries, owned by a
 * harness. Covers skills, MCP servers, and plugins alike: the harness reviews
 * the resource with the user, records the installation, and can repair or
 * remove it later.
 */
export interface ICustomizationCatalogOperations {
	/** Catalog resources installed in the harness, each with the item it installed. */
	readonly installations: IObservable<ICustomizationInventory<IRecordedCustomizationMarketplaceResource>>;
	/** Localized reason the harness cannot install a resource, or `undefined` when it can. */
	getInstallUnavailableMessage(resource: ICustomizationMarketplaceResource): string | undefined;
	/**
	 * Installs a resource after the harness's own review and configuration
	 * prompts. Rejects with a cancellation error when the user declines. The
	 * installation appears in {@link installations}.
	 */
	install(resource: ICustomizationMarketplaceResource, token: CancellationToken): Promise<void>;
	/** Restores the files, registrations, or configuration missing from an installation. */
	repair(installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void>;
	uninstall(installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void>;
	/** A catalog the harness provides itself, in addition to the shared catalog sources. `undefined` while the harness offers none. */
	readonly search: IObservable<ICustomizationCatalogSearch | undefined>;
}

/**
 * A catalog provided by a harness. Its results can be installed with the
 * harness's {@link ICustomizationCatalogOperations.install}.
 */
export interface ICustomizationCatalogSearch {
	query(query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
	/** Retrieves an ordered, curated feed of the catalog. */
	getFeed?(feedId: string, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
	/** An explicit action, such as signing in, that recovers from the catalog's current failure. */
	getRecoveryAction?(): ICustomizationMarketplaceSourceRecoveryAction | undefined;
}
