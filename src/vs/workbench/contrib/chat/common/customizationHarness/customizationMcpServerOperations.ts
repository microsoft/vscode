/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { CustomizationMarketplaceIcon } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IMcpServerConfiguration } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { AICustomizationScope } from '../aiCustomizationWorkspaceService.js';
import { CustomizationEnablementScope, ICustomizationEnablement, ICustomizationInventory } from './customizationHarnessTypes.js';

export const enum CustomizationMcpServerState {
	Stopped = 'stopped',
	Starting = 'starting',
	Running = 'running',
	AuthenticationRequired = 'authenticationRequired',
	Error = 'error',
}

/**
 * Who supplies an MCP server that isn't configured directly in its scope. A plugin supplies a server through
 * {@link ICustomizationMcpServer.pluginId} instead.
 */
export interface ICustomizationMcpServerSupplier {
	/**
	 * `extension`: an installed extension. `connector`: a connector of the signed-in account, which supplies
	 * its servers while it is connected. `account`: the signed-in account or its organization.
	 */
	readonly kind: 'extension' | 'connector' | 'account';
	/** The extension's identifier, the connector's name, or what supplies the server for the account. */
	readonly id: string;
	/** Localized name of the supplier, when the harness knows it. */
	readonly label?: string;
}

/**
 * An MCP server available to a harness.
 */
export interface ICustomizationMcpServer {
	/** Identity of the server within its harness. */
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly icon?: CustomizationMarketplaceIcon;
	/** Who the server applies to; `application` for servers built into the harness. */
	readonly scope: AICustomizationScope;
	/** File that defines the server, in the client's URI space, when there is one to open. */
	readonly definitionUri?: URI;
	/** The plugin that provides the server. Such servers are removed with their plugin. */
	readonly pluginId?: string;
	/** Who supplies the server, when an extension, a connector, or the account does. */
	readonly supplier?: ICustomizationMcpServerSupplier;
	/** Whether {@link ICustomizationMcpServerOperations.uninstall} can remove the server on its own. */
	readonly removable: boolean;
	readonly state: CustomizationMcpServerState;
	/** Localized detail for {@link state}, such as an error message. */
	readonly stateMessage?: string;
	readonly enablement: ICustomizationEnablement;
}

/**
 * A destination where a new MCP server definition can be written, such as the
 * current VS Code profile, a workspace folder, or a configuration owned by the
 * harness's runtime.
 */
export interface ICustomizationMcpServerInstallTarget {
	/** Identity of the destination within its harness. */
	readonly id: string;
	/** Localized name of the destination. */
	readonly label: string;
	readonly scope: Exclude<AICustomizationScope, 'application'>;
}

/**
 * MCP server management owned by a harness. Servers from a catalog, such as
 * Discover entries, are installed with the harness's catalog operations.
 */
export interface ICustomizationMcpServerOperations {
	readonly servers: IObservable<ICustomizationInventory<ICustomizationMcpServer>>;
	/** The levels {@link setEnabled} accepts, broadest first. */
	readonly enablementScopes: readonly CustomizationEnablementScope[];
	/** Where {@link install} can write new servers. Empty when the harness cannot install servers. */
	readonly installTargets: IObservable<readonly ICustomizationMcpServerInstallTarget[]>;
	/**
	 * Adds a server definition the user entered. The harness asks for any
	 * further confirmation it requires and rejects with a cancellation error
	 * when the user declines. The new server appears in {@link servers}.
	 */
	install(name: string, configuration: IMcpServerConfiguration, targetId: string, token: CancellationToken): Promise<void>;
	uninstall(serverId: string): Promise<void>;
	/** Sets enablement at one level. `null` removes the override so the level inherits; `global` requires a boolean. */
	setEnabled(serverId: string, scope: CustomizationEnablementScope, enabled: boolean | null): Promise<void>;
	start(serverId: string): Promise<void>;
	stop(serverId: string): Promise<void>;
	restart(serverId: string): Promise<void>;
	/** Runs interactive authentication. Resolves `true` once the server no longer requires authentication. */
	signIn(serverId: string): Promise<boolean>;
	/** Reveals the server's output. */
	showOutput(serverId: string): Promise<void>;
}
