/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CustomizationMarketplaceIcon } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';

/**
 * Where an on/off decision is saved. Enablement is never per session: a decision applies to the
 * user (every window and workspace) or to the current workspace (every session in it).
 */
export type CustomizationsPanelScope = 'user' | 'workspace';

export type CustomizationsPanelItemKind = 'plugin' | 'mcpServer' | 'extension';

/** The saved on/off decisions of a plugin or MCP server. */
export interface ICustomizationsPanelEnablement {
	/** The user decision, which applies everywhere unless a workspace overrides it. */
	readonly user: boolean;
	/** The current workspace's own decision, or `undefined` when the item follows the user decision. */
	readonly workspace: boolean | undefined;
	/** Whether the item's service can save a decision for the current workspace. */
	readonly workspaceSupported: boolean;
}

/**
 * The state of an MCP server that the panel distinguishes. `signInRequired` and `failed` give an
 * on server's row a status icon and an action; `stopped` means it starts when an agent first uses it.
 */
export type CustomizationsPanelMcpServerState = 'running' | 'stopped' | 'signInRequired' | 'failed';

interface ICustomizationsPanelItemBase {
	readonly id: string;
	readonly name: string;
	readonly icon?: CustomizationMarketplaceIcon;
	/** Effective state when policy overrides the saved user or workspace decision. */
	readonly effectiveEnabled?: boolean;
	/**
	 * Why the item can't be switched here (for example, an organization policy). The reason replaces
	 * the item's status in its sub-line and the row has no switch.
	 */
	readonly readOnlyReason?: string;
}

export interface ICustomizationsPanelMcpServer extends ICustomizationsPanelItemBase {
	/** Where the server comes from, for example "User" or "Workspace". */
	readonly source: string;
	readonly enablement: ICustomizationsPanelEnablement;
	readonly state: CustomizationsPanelMcpServerState;
}

export interface ICustomizationsPanelPlugin extends ICustomizationsPanelItemBase {
	/** Where the plugin comes from, for example "Marketplace". */
	readonly source: string;
	readonly enablement: ICustomizationsPanelEnablement;
	/** The MCP servers the plugin brings. They turn off with the plugin. */
	readonly mcpServers: readonly ICustomizationsPanelMcpServer[];
}

/** An installed extension that contributes language model tool sets. Tool sets switch for the user only. */
export interface ICustomizationsPanelExtension extends ICustomizationsPanelItemBase {
	readonly publisher: string | undefined;
	readonly enabledTools: number;
	readonly totalTools: number;
}

export interface ICustomizationsPanelInput {
	/** The current workspace's name, or `undefined` when the session has no workspace. */
	readonly workspaceLabel: string | undefined;
	readonly plugins: readonly ICustomizationsPanelPlugin[];
	/** MCP servers that no plugin brings. */
	readonly mcpServers: readonly ICustomizationsPanelMcpServer[];
	readonly extensions: readonly ICustomizationsPanelExtension[];
}

export type CustomizationsPanelAttention = 'signIn' | 'failed';

export interface ICustomizationsPanelRow {
	readonly kind: CustomizationsPanelItemKind;
	readonly id: string;
	/** The plugin that brings this item, for a plugin's MCP server. */
	readonly parentId: string | undefined;
	readonly name: string;
	readonly icon: CustomizationMarketplaceIcon | undefined;
	/** The muted second line: where the item comes from, its state, and what it brings. */
	readonly description: string;
	/** The item's state in words, if it has one worth saying. */
	readonly status: string | undefined;
	/** Whether the item is effectively on, which also requires its plugin to be on. */
	readonly on: boolean;
	/** The switch's state: the item's own decision, or `'mixed'` for an extension with some tools on. */
	readonly checked: boolean | 'mixed';
	/** Whether the row shows a switch. */
	readonly toggleable: boolean;
	/** Where the switch saves. */
	readonly scope: CustomizationsPanelScope;
	/** The saved decisions of a plugin or MCP server. An extension's tool sets have none and switch for the user only. */
	readonly enablement: ICustomizationsPanelEnablement | undefined;
	/** The switch's tooltip. */
	readonly toggleTitle: string;
	/** Why an on server needs the user: it needs sign-in or failed to start. An off server needs nothing. */
	readonly attention: CustomizationsPanelAttention | undefined;
	/** For a plugin, what its servers need, which its row shows while they're hidden: `'failed'` if any server failed. */
	readonly childAttention: CustomizationsPanelAttention | undefined;
	/** The plugin's servers that need attention, in words. */
	readonly childStatus: string | undefined;
	readonly children: readonly ICustomizationsPanelRow[];
}

const SEPARATOR = ' \u00b7 ';

function hasWorkspaceDecision(enablement: ICustomizationsPanelEnablement, workspaceLabel: string | undefined): boolean {
	return workspaceLabel !== undefined && enablement.workspaceSupported && enablement.workspace !== undefined;
}

function isOwnOn(enablement: ICustomizationsPanelEnablement, workspaceLabel: string | undefined): boolean {
	return hasWorkspaceDecision(enablement, workspaceLabel) ? enablement.workspace! : enablement.user;
}

function getToggleTitle(on: boolean, scope: CustomizationsPanelScope, workspaceLabel: string | undefined): string {
	if (scope === 'workspace' && workspaceLabel !== undefined) {
		return on
			? localize('customizationsPanel.turnOffIn', "Turn Off in {0}", workspaceLabel)
			: localize('customizationsPanel.turnOnIn', "Turn On in {0}", workspaceLabel);
	}
	return on
		? localize('customizationsPanel.turnOffEverywhere', "Turn Off Everywhere")
		: localize('customizationsPanel.turnOnEverywhere', "Turn On Everywhere");
}

function getItemsLabel(count: number): string {
	return count === 1
		? localize('customizationsPanel.oneItem', "1 item")
		: localize('customizationsPanel.items', "{0} items", count);
}

function getToolsLabel(enabled: number, total: number): string {
	if (enabled > 0 && enabled < total) {
		return localize('customizationsPanel.someTools', "{0} of {1} tools", enabled, total);
	}
	return total === 1
		? localize('customizationsPanel.oneTool', "1 tool")
		: localize('customizationsPanel.tools', "{0} tools", total);
}

function sortByName<T extends { readonly name: string }>(rows: T[]): T[] {
	return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

function createRow(
	input: ICustomizationsPanelInput,
	kind: 'plugin' | 'mcpServer',
	item: ICustomizationsPanelPlugin | ICustomizationsPanelMcpServer,
	parent: ICustomizationsPanelPlugin | undefined,
	state: CustomizationsPanelMcpServerState | undefined,
	children: readonly ICustomizationsPanelRow[],
): ICustomizationsPanelRow {
	const workspaceLabel = input.workspaceLabel;
	const own = item.effectiveEnabled ?? (!item.readOnlyReason && isOwnOn(item.enablement, workspaceLabel));
	const parentOn = parent
		? parent.effectiveEnabled ?? (!parent.readOnlyReason && isOwnOn(parent.enablement, workspaceLabel))
		: true;
	const on = own && parentOn;
	const attention = on && state === 'signInRequired' ? 'signIn' : on && state === 'failed' ? 'failed' : undefined;
	const override = hasWorkspaceDecision(item.enablement, workspaceLabel) && item.enablement.workspace !== item.enablement.user;

	let status: string | undefined;
	if (item.readOnlyReason) {
		status = item.readOnlyReason;
	} else if (!parentOn) {
		status = localize('customizationsPanel.offWithPlugin', "Off with plugin");
	} else if (!own) {
		status = override
			? localize('customizationsPanel.offInWorkspace', "Off in this workspace")
			: localize('customizationsPanel.off', "Off");
	} else if (attention === 'signIn') {
		status = localize('customizationsPanel.notSignedIn', "Not signed in");
	} else if (attention === 'failed') {
		status = localize('customizationsPanel.couldNotStart', "Couldn't start");
	} else if (override) {
		status = localize('customizationsPanel.onInWorkspace', "On in this workspace");
	} else if (state === 'stopped') {
		status = localize('customizationsPanel.onDemand', "On demand");
	}

	const description = [
		item.source,
		attention ? undefined : status,
		children.length ? getItemsLabel(children.length) : undefined,
	].filter(part => !!part).join(SEPARATOR);

	const scope: CustomizationsPanelScope = hasWorkspaceDecision(item.enablement, workspaceLabel) ? 'workspace' : 'user';
	return {
		kind,
		id: item.id,
		parentId: parent?.id,
		name: item.name,
		icon: item.icon,
		description,
		status,
		on,
		checked: own,
		toggleable: !item.readOnlyReason && parentOn,
		scope,
		enablement: item.enablement,
		toggleTitle: getToggleTitle(own, scope, workspaceLabel),
		attention,
		childAttention: undefined,
		childStatus: undefined,
		children,
	};
}

function createExtensionRow(extension: ICustomizationsPanelExtension): ICustomizationsPanelRow {
	const checked = extension.enabledTools === 0 ? false : extension.enabledTools < extension.totalTools ? 'mixed' : true;
	const status = extension.readOnlyReason ?? (checked ? undefined : localize('customizationsPanel.off', "Off"));
	const description = [
		extension.publisher
			? localize('customizationsPanel.publisherExtension', "{0} extension", extension.publisher)
			: localize('customizationsPanel.extension', "Extension"),
		getToolsLabel(extension.enabledTools, extension.totalTools),
		status,
	].filter(part => !!part).join(SEPARATOR);
	return {
		kind: 'extension',
		id: extension.id,
		parentId: undefined,
		name: extension.name,
		icon: extension.icon,
		description,
		status,
		on: checked !== false && !extension.readOnlyReason,
		checked,
		toggleable: !extension.readOnlyReason,
		scope: 'user',
		enablement: undefined,
		// Like Manage > Tools, a partly enabled extension turns all of its tools on.
		toggleTitle: getToggleTitle(checked === true, 'user', undefined),
		attention: undefined,
		childAttention: undefined,
		childStatus: undefined,
		children: [],
	};
}

function getChildAttention(children: readonly ICustomizationsPanelRow[]): CustomizationsPanelAttention | undefined {
	return children.some(child => child.attention === 'failed') ? 'failed' : children.some(child => child.attention) ? 'signIn' : undefined;
}

function getChildStatus(children: readonly ICustomizationsPanelRow[]): string | undefined {
	const count = children.filter(child => child.attention).length;
	if (!count) {
		return undefined;
	}
	return count === 1
		? localize('customizationsPanel.oneServerNeedsAttention', "1 MCP server needs attention")
		: localize('customizationsPanel.serversNeedAttention', "{0} MCP servers need attention", count);
}

function createPluginRow(input: ICustomizationsPanelInput, plugin: ICustomizationsPanelPlugin): ICustomizationsPanelRow {
	const children = sortByName(plugin.mcpServers.map(server => createRow(input, 'mcpServer', server, plugin, server.state, [])));
	return {
		...createRow(input, 'plugin', plugin, undefined, undefined, children),
		childAttention: getChildAttention(children),
		childStatus: getChildStatus(children),
	};
}

/**
 * Lists a session's plugins, MCP servers and tool-contributing extensions for the Customizations
 * panel as one list sorted by name, so nobody needs to know what type an item is. A server that
 * needs sign-in or failed to start keeps its place; its row shows what it needs.
 */
export function getCustomizationsPanelRows(input: ICustomizationsPanelInput): ICustomizationsPanelRow[] {
	return sortByName([
		...input.plugins.map(plugin => createPluginRow(input, plugin)),
		...input.mcpServers.map(server => createRow(input, 'mcpServer', server, undefined, server.state, [])),
		...input.extensions.map(createExtensionRow),
	]);
}

export interface ICustomizationsPanelEnablementWrite {
	readonly scope: CustomizationsPanelScope;
	/** The decision to save, or `undefined` to clear the scope's decision. */
	readonly enabled: boolean | undefined;
}

/**
 * Returns the writes that turn an item on or off at a scope. A workspace decision that would match
 * the user decision is cleared instead, so the workspace goes back to following the user setting.
 */
export function getEnablementWrites(enablement: ICustomizationsPanelEnablement, scope: CustomizationsPanelScope, enabled: boolean): ICustomizationsPanelEnablementWrite[] {
	const writes: ICustomizationsPanelEnablementWrite[] = [];
	if (scope === 'workspace') {
		if (enabled !== enablement.user) {
			if (enablement.workspace !== enabled) {
				writes.push({ scope: 'workspace', enabled });
			}
		} else if (enablement.workspace !== undefined) {
			writes.push({ scope: 'workspace', enabled: undefined });
		}
		return writes;
	}
	if (enablement.user !== enabled) {
		writes.push({ scope: 'user', enabled });
	}
	if (enablement.workspaceSupported && enablement.workspace === enabled) {
		writes.push({ scope: 'workspace', enabled: undefined });
	}
	return writes;
}

export type CustomizationsPanelMenuAction =
	| { readonly kind: 'showDetails' }
	| { readonly kind: 'signIn' }
	| { readonly kind: 'showOutput' }
	| { readonly kind: 'setEnabled'; readonly scope: CustomizationsPanelScope; readonly enabled: boolean }
	| { readonly kind: 'useUserSetting' }
	| { readonly kind: 'manage' };

export interface ICustomizationsPanelMenuItem {
	readonly label: string;
	readonly enabled: boolean;
	readonly action: CustomizationsPanelMenuAction;
}

/** Returns a row's menu as groups to separate. */
export function getCustomizationsPanelMenu(row: ICustomizationsPanelRow, workspaceLabel: string | undefined): ICustomizationsPanelMenuItem[][] {
	const enablement = row.enablement;
	const open: ICustomizationsPanelMenuItem[] = [{ label: localize('customizationsPanel.showDetails', "Show Details"), enabled: true, action: { kind: 'showDetails' } }];
	if (row.attention === 'signIn') {
		open.push({ label: localize('customizationsPanel.signIn', "Sign In"), enabled: true, action: { kind: 'signIn' } });
	} else if (row.attention === 'failed') {
		open.push({ label: localize('customizationsPanel.showOutput', "Show Output"), enabled: true, action: { kind: 'showOutput' } });
	}

	const toggle: ICustomizationsPanelMenuItem[] = [];
	if (!enablement) {
		const on = row.checked === true;
		toggle.push({ label: getToggleTitle(on, 'user', undefined), enabled: row.toggleable, action: { kind: 'setEnabled', scope: 'user', enabled: !on } });
	} else {
		if (workspaceLabel !== undefined && enablement.workspaceSupported) {
			const here = isOwnOn(enablement, workspaceLabel);
			toggle.push({ label: getToggleTitle(here, 'workspace', workspaceLabel), enabled: row.toggleable, action: { kind: 'setEnabled', scope: 'workspace', enabled: !here } });
		}
		toggle.push({ label: getToggleTitle(enablement.user, 'user', undefined), enabled: row.toggleable, action: { kind: 'setEnabled', scope: 'user', enabled: !enablement.user } });
		if (hasWorkspaceDecision(enablement, workspaceLabel)) {
			toggle.push({ label: localize('customizationsPanel.useUserSetting', "Use User Setting in {0}", workspaceLabel), enabled: row.toggleable, action: { kind: 'useUserSetting' } });
		}
	}
	const manage: ICustomizationsPanelMenuItem[] = [{ label: localize('customizationsPanel.manage', "Manage in Customizations..."), enabled: true, action: { kind: 'manage' } }];

	return [open, toggle, manage];
}
