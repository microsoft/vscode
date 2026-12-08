/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { ICustomizationItemAction, ICustomizationOrganizationControl } from '../../common/customizationHarnessService.js';
import { ICustomizationPlugin, ICustomizationPluginContent, ICustomizationPluginContents, ICustomizationPluginHook, ICustomizationPluginOperations } from '../../common/customizationHarness/customizationPluginOperations.js';
import { IMarketplacePluginItem } from '../agentPluginEditor/agentPluginItems.js';

/**
 * A plugin installed in a harness, shown with the plugin operations of that harness.
 */
export interface IHarnessPluginDetailInput {
	readonly plugin: ICustomizationPlugin;
	readonly operations: ICustomizationPluginOperations;
}

/**
 * What the plugin detail page shows: a plugin installed in the active harness, or a marketplace plugin to install.
 */
export type PluginDetailInput = IHarnessPluginDetailInput | IMarketplacePluginItem;

/**
 * Whether `input` is a plugin installed in a harness rather than a marketplace plugin.
 */
export function isHarnessPluginDetailInput(input: PluginDetailInput): input is IHarnessPluginDetailInput {
	return 'operations' in input;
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
