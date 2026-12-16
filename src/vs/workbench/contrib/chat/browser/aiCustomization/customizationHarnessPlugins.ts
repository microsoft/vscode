/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { derived, IObservable, waitForState } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { ICustomizationItemAction, ICustomizationOrganizationControl } from '../../common/customizationHarnessService.js';
import { ICustomizationHarnessOperations } from '../../common/customizationHarness/customizationHarness.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginEntry, ICustomizationMarketplacePluginRecommendation } from '../../common/customizationHarness/customizationMarketplaceOperations.js';
import { ICustomizationInventory } from '../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationPlugin, ICustomizationPluginContent, ICustomizationPluginContents, ICustomizationPluginHook, ICustomizationPluginOperations } from '../../common/customizationHarness/customizationPluginOperations.js';

/**
 * A plugin installed in a harness, shown with the plugin operations of that harness.
 */
export interface IHarnessPluginDetailInput {
	readonly plugin: ICustomizationPlugin;
	readonly operations: ICustomizationPluginOperations;
}

/**
 * A plugin of a marketplace configured in a harness, as the harness's marketplace query listed it.
 */
export interface IHarnessMarketplacePluginItem {
	readonly marketplace: ICustomizationMarketplace;
	readonly entry: ICustomizationMarketplacePluginEntry;
	/** The plugin's name in the marketplace, which installing it from the marketplace takes. */
	readonly pluginName: string;
	/** The operations of the harness whose marketplace listed the plugin. */
	readonly harnessOperations: ICustomizationHarnessOperations;
}

/**
 * What the plugin detail page shows: a plugin installed in the active harness, or a marketplace plugin to install.
 */
export type PluginDetailInput = IHarnessPluginDetailInput | IHarnessMarketplacePluginItem;

/**
 * Whether `input` is a plugin of a marketplace rather than a plugin installed in a harness.
 */
export function isHarnessMarketplacePluginItem(input: PluginDetailInput): input is IHarnessMarketplacePluginItem {
	return 'entry' in input;
}

/**
 * Whether `input` is a plugin installed in a harness rather than a marketplace plugin.
 */
export function isHarnessPluginDetailInput(input: PluginDetailInput): input is IHarnessPluginDetailInput {
	return !isHarnessMarketplacePluginItem(input);
}

/**
 * Whether `plugin` was installed from the plugin of a marketplace that `item` describes.
 */
export function isInstalledFromMarketplacePlugin(plugin: ICustomizationPlugin, item: Pick<IHarnessMarketplacePluginItem, 'marketplace' | 'pluginName'>): boolean {
	return plugin.marketplaceId === item.marketplace.id && plugin.marketplacePlugin === item.pluginName;
}

/**
 * The message shown when the active session's harness can't install plugins.
 */
export function getPluginInstallUnavailableMessage(): string {
	return localize('pluginInstallUnavailable', "Plugins can't be installed in this session.");
}

/**
 * The message shown when the organization doesn't allow installing a marketplace plugin.
 */
export function getPluginInstallBlockedByOrganizationMessage(): string {
	return localize('pluginInstallBlockedByOrganization', "Your organization doesn't allow installing this plugin.");
}

/**
 * Explains who recommends a marketplace plugin and why.
 */
export function getMarketplacePluginRecommendationTooltip(recommendation: ICustomizationMarketplacePluginRecommendation): string {
	if (recommendation.source === 'workspace') {
		return localize('pluginRecommendedForWorkspace', "Recommended for this workspace");
	}
	return recommendation.reason
		? localize('pluginRecommendedByOrganizationWithReason', "Recommended by your organization: {0}", recommendation.reason)
		: localize('pluginRecommendedByOrganization', "Recommended by your organization");
}

/**
 * The organization's control of a marketplace plugin, when the organization requires an enabled state for it.
 */
export function getMarketplacePluginOrganizationControl(entry: ICustomizationMarketplacePluginEntry): ICustomizationOrganizationControl | undefined {
	return entry.organizationRequiredEnabled !== undefined ? { requiredEnabled: entry.organizationRequiredEnabled } : undefined;
}

/**
 * Installs the marketplace plugin `item` with the plugin operations of the harness whose marketplace listed it.
 * Resolves with the installed plugin's ID when the harness knows it.
 */
export async function installHarnessMarketplacePlugin(item: IHarnessMarketplacePluginItem): Promise<string | undefined> {
	if (item.entry.organizationRequiredEnabled === false) {
		throw new Error(getPluginInstallBlockedByOrganizationMessage());
	}
	const operations = item.harnessOperations.plugins.get();
	if (!operations) {
		throw new Error(getPluginInstallUnavailableMessage());
	}
	return operations.install({ kind: 'marketplace', marketplaceId: item.marketplace.id, plugin: item.pluginName }, CancellationToken.None);
}

/**
 * Waits until `operations` has listed its marketplaces, or failed to. Rejects with a cancellation error when `token`
 * is cancelled first.
 */
export function whenMarketplacesListed(operations: ICustomizationMarketplaceOperations, token: CancellationToken): Promise<ICustomizationInventory<ICustomizationMarketplace>> {
	return waitForState(operations.marketplaces, inventory => inventory.resolved || inventory.error !== undefined, undefined, token);
}

/**
 * Waits until the harness whose plugin operations `pluginOperations` holds lists a plugin that `matches`. Resolves
 * `undefined` when cancelled first.
 */
export async function waitForInstalledPlugin(
	pluginOperations: IObservable<ICustomizationPluginOperations | undefined>,
	matches: (plugin: ICustomizationPlugin) => boolean,
	token: CancellationToken,
): Promise<IHarnessPluginDetailInput | undefined> {
	const installed = derived(reader => {
		const operations = pluginOperations.read(reader);
		const plugin = operations?.plugins.read(reader).items.find(matches);
		return operations && plugin ? { plugin, operations } : undefined;
	});
	try {
		return await waitForState(installed, input => input !== undefined, undefined, token);
	} catch (error) {
		if (isCancellationError(error)) {
			return undefined;
		}
		throw error;
	}
}

/**
 * The organization's control of a plugin's enablement, when the organization manages it.
 */
export function getHarnessPluginOrganizationControl(plugin: ICustomizationPlugin): ICustomizationOrganizationControl | undefined {
	const requiredEnabled = plugin.enablement.organizationRequiredEnabled;
	return requiredEnabled !== undefined ? { requiredEnabled } : undefined;
}

/**
 * The enablement actions of a plugin installed in a harness: a switch for the level that decides its activation
 * and, when the harness has a workspace level for the plugin, an action that moves that decision between the
 * workspace and global levels.
 */
export function getHarnessPluginEnablementActions(plugin: ICustomizationPlugin, operations: Pick<ICustomizationPluginOperations, 'enablementScopes' | 'setEnabled'>): ICustomizationItemAction[] {
	const { enablement } = plugin;
	const enabled = enablement.lockedReason === undefined;
	// The harness reports no workspace level when the session or window has no workspace.
	const workspaceSupported = operations.enablementScopes.includes('workspace') && enablement.workspace !== undefined;
	const workspaceScope = workspaceSupported && typeof enablement.workspace === 'boolean';
	const checked = enablement.effective;
	const toggle: ICustomizationItemAction = {
		id: `customizationPlugin.${checked ? 'disable' : 'enable'}.${workspaceScope ? 'workspace' : 'global'}`,
		label: workspaceScope
			? checked ? localize('harnessPluginDisableWorkspace', "Disable for Workspace") : localize('harnessPluginEnableWorkspace', "Enable for Workspace")
			: checked ? localize('harnessPluginDisableGlobal', "Disable Globally") : localize('harnessPluginEnableGlobal', "Enable Globally"),
		checked,
		scope: workspaceScope ? 'workspace' : 'global',
		enabled,
		...(enablement.lockedReason ? { tooltip: enablement.lockedReason } : {}),
		run: () => operations.setEnabled(plugin.id, workspaceScope ? 'workspace' : 'global', !checked),
	};
	if (!workspaceSupported) {
		return [toggle];
	}
	return [toggle, {
		id: `customizationPlugin.scope.${workspaceScope ? 'global' : 'workspace'}`,
		label: workspaceScope ? localize('harnessPluginScopeGlobal', "Use Global Enablement") : localize('harnessPluginScopeWorkspace', "Manage Enablement for This Workspace"),
		scope: workspaceScope ? 'global' : 'workspace',
		enabled,
		tooltip: enablement.lockedReason ?? (workspaceScope
			? localize('harnessPluginScopeGlobalDescription', "Remove the workspace override and follow global enablement. This may change whether the plugin is enabled.")
			: localize('harnessPluginScopeWorkspaceDescription', "Change enablement only for this workspace. The current activation is preserved.")),
		// Moving the decision to the workspace keeps the current activation.
		run: () => operations.setEnabled(plugin.id, 'workspace', workspaceScope ? null : checked),
	}];
}

/**
 * One kind of customization that a plugin contains.
 */
export type HarnessPluginContentGroup =
	| { readonly kind: 'agents' | 'skills' | 'commands' | 'instructions' | 'mcp'; readonly items: readonly ICustomizationPluginContent[] }
	| { readonly kind: 'hooks'; readonly items: readonly ICustomizationPluginHook[] }
	| { readonly kind: 'automations'; readonly items: readonly ICustomizationPluginContent[] };

/**
 * The kinds of customizations that a plugin contains, in the order the Plugins section shows them. Leaves out the
 * kinds the plugin doesn't contain, and returns none while its harness hasn't read the plugin.
 */
export function getHarnessPluginContentGroups(contents: ICustomizationPluginContents | undefined): HarnessPluginContentGroup[] {
	if (!contents) {
		return [];
	}
	const groups: HarnessPluginContentGroup[] = [
		{ kind: 'agents', items: contents.agents },
		{ kind: 'skills', items: contents.skills },
		{ kind: 'commands', items: contents.commands },
		{ kind: 'instructions', items: contents.instructions },
		{ kind: 'mcp', items: contents.mcpServers },
		{ kind: 'hooks', items: contents.hooks },
		{ kind: 'automations', items: contents.automations },
	];
	return groups.filter(group => group.items.length > 0);
}
