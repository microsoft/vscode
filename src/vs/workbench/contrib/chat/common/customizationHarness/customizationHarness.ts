/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IReference } from '../../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICustomizationCatalogOperations } from './customizationCatalogOperations.js';
import { ICustomizationMarketplaceOperations } from './customizationMarketplaceOperations.js';
import { ICustomizationMcpServerOperations } from './customizationMcpServerOperations.js';
import { ICustomizationPluginOperations } from './customizationPluginOperations.js';

/**
 * Customization operations owned by a harness.
 *
 * A harness (Local or an Agent Host) owns the inventory and changes of its
 * marketplaces, plugins, MCP servers, and catalog installations. Shared
 * customization UI reads and changes them only through these interfaces and
 * never branches on a harness, agent, or transport. Agent Host harnesses
 * forward the operations to their host over the Agent Host Protocol, the same
 * way for local and remote hosts, and offer the operation groups the host
 * advertises. The Local harness implements them with VS Code's own services.
 *
 * These interfaces replace the operation providers of `IHarnessDescriptor`.
 * Presentation, such as labels and visible sections, stays on the descriptor.
 */
export interface ICustomizationHarness {
	/** Matches the harness descriptor ID and the chat session type. */
	readonly id: string;
	/**
	 * Binds the harness's operations to a chat session, whose working
	 * directories decide the `workspace` level and install target. Release the
	 * reference when done.
	 */
	acquire(sessionResource: URI): IReference<ICustomizationHarnessOperations>;
}

/**
 * The operations of a harness bound to one chat session. An operation group is
 * `undefined` while the harness does not support it, and the UI hides or
 * disables the matching management. A group can become available later, for
 * example once an Agent Host has connected and advertised the capability.
 */
export interface ICustomizationHarnessOperations {
	readonly sessionResource: URI;
	readonly marketplaces: IObservable<ICustomizationMarketplaceOperations | undefined>;
	readonly plugins: IObservable<ICustomizationPluginOperations | undefined>;
	readonly mcpServers: IObservable<ICustomizationMcpServerOperations | undefined>;
	readonly catalog: IObservable<ICustomizationCatalogOperations | undefined>;
}
