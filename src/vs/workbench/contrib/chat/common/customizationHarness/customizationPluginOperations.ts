/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { AICustomizationScope } from '../aiCustomizationWorkspaceService.js';
import { CustomizationEnablementScope, ICustomizationEnablement, ICustomizationInventory } from './customizationHarnessTypes.js';

/**
 * A plugin installed in a harness.
 */
export interface ICustomizationPlugin {
	/** Identity of the installation within its harness. */
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly version?: string;
	/** Who the plugin applies to; `application` for plugins built into the harness. */
	readonly scope: AICustomizationScope;
	/** The marketplace the plugin was installed from, when it came from one. */
	readonly marketplaceId?: string;
	/** The plugin's name in the marketplace it was installed from. Set together with {@link marketplaceId}. */
	readonly marketplacePlugin?: string;
	/** The repository the plugin's source comes from. */
	readonly repositoryUri?: URI;
	/** Folder with the plugin's content, in the client's URI space, for listing and opening its customizations. */
	readonly contentUri?: URI;
	readonly enablement: ICustomizationEnablement;
	/** Whether the plugin can be uninstalled. `false` for plugins required by policy or built into the harness. */
	readonly removable: boolean;
	/** Assigned by the user's GitHub team. Provenance only: the user's enablement choices still apply. */
	readonly teamProvided?: boolean;
	readonly updateAvailable?: boolean;
	/** What the plugin contains. `undefined` while the harness hasn't read it, or when it can't read the plugin's content. */
	readonly contents?: ICustomizationPluginContents;
}

/**
 * A customization that a plugin contains.
 */
export interface ICustomizationPluginContent {
	readonly name: string;
	readonly description?: string;
	/** The file that defines it, in the client's URI space. */
	readonly uri?: URI;
}

/**
 * A hook that a plugin contains: an event it handles, or a hook file when the harness doesn't report events.
 */
export interface ICustomizationPluginHook extends ICustomizationPluginContent {
	/** How many commands the plugin runs for the event, when the harness reports it. */
	readonly commandCount?: number;
}

/**
 * The customizations a plugin contains, as its harness read them from the plugin's content.
 */
export interface ICustomizationPluginContents {
	readonly agents: readonly ICustomizationPluginContent[];
	readonly skills: readonly ICustomizationPluginContent[];
	readonly commands: readonly ICustomizationPluginContent[];
	readonly instructions: readonly ICustomizationPluginContent[];
	readonly hooks: readonly ICustomizationPluginHook[];
	readonly mcpServers: readonly ICustomizationPluginContent[];
	readonly automations: readonly ICustomizationPluginContent[];
}

/**
 * Keeps only what {@link ICustomizationPluginContent} describes of a resource a harness read from a plugin.
 */
export function toCustomizationPluginContent({ name, description, uri }: { readonly name: string; readonly description?: string; readonly uri?: URI }): ICustomizationPluginContent {
	return { name, ...(description ? { description } : {}), ...(uri ? { uri } : {}) };
}

/**
 * Where to install a plugin from. Catalog results, such as Discover entries,
 * are installed with the harness's catalog operations instead.
 */
export type CustomizationPluginInstallSource =
	/** A plugin of a marketplace configured in the same harness. */
	| { readonly kind: 'marketplace'; readonly marketplaceId: string; readonly plugin: string }
	/** A direct source, such as `owner/repo`, a Git URL, or a folder. */
	| { readonly kind: 'source'; readonly source: string };

/**
 * Plugin management owned by a harness.
 */
export interface ICustomizationPluginOperations {
	readonly plugins: IObservable<ICustomizationInventory<ICustomizationPlugin>>;
	/** The levels {@link setEnabled} accepts, broadest first. */
	readonly enablementScopes: readonly CustomizationEnablementScope[];
	/**
	 * Installs a plugin. The harness asks for any confirmation it requires,
	 * such as trusting the source, and rejects with a cancellation error when
	 * the user declines. The new plugin appears in {@link plugins}. Resolves
	 * with the ID of the installed plugin when the harness knows it.
	 */
	install(source: CustomizationPluginInstallSource, token: CancellationToken): Promise<string | undefined>;
	/** A localized message when `source` can't be installed as a `source` install. Absent when the harness doesn't validate sources up front. */
	validateSource?(source: string): string | undefined;
	/**
	 * Updates one plugin, or every plugin with an update when no ID is given, and resolves with the labels of the
	 * plugins that changed. Absent when the harness cannot update plugins.
	 */
	update?(pluginId?: string): Promise<readonly string[]>;
	uninstall(pluginId: string): Promise<void>;
	/** Sets enablement at one level. `null` removes the override so the level inherits; `global` requires a boolean. */
	setEnabled(pluginId: string, scope: CustomizationEnablementScope, enabled: boolean | null): Promise<void>;
	/**
	 * Reads the hooks and automations of a plugin for its detail page, when {@link ICustomizationPlugin.contents}
	 * leaves out hook events or automations. They replace those of {@link ICustomizationPlugin.contents}. Resolves
	 * with `undefined` when the plugin's content can't be read.
	 */
	// TODO@aeschli Remove once Agent Hosts publish hook events and automations (microsoft/agent-host-protocol#753).
	resolveContentDetails?(pluginId: string, token: CancellationToken): Promise<Pick<ICustomizationPluginContents, 'hooks' | 'automations'> | undefined>;
}
