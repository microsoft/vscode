/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CustomizationMarketplaceIcon } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';

export type CustomizationsPanelMcpServerState = 'running' | 'stopped' | 'signInRequired' | 'failed';

export interface ICustomizationsPanelMcpServer {
	readonly id: string;
	readonly name: string;
	readonly icon?: CustomizationMarketplaceIcon;
	readonly source: string;
	readonly enabled: boolean;
	readonly state: CustomizationsPanelMcpServerState;
	/** Why this server cannot be toggled, shown in the row and announced to screen readers. */
	readonly readOnlyReason?: string;
}

export interface ICustomizationsPanelInput {
	readonly sessionResource: string;
	readonly mcpServers: readonly ICustomizationsPanelMcpServer[];
	/** Why no server in this session can be toggled, shown once above the list rather than in each row. */
	readonly readOnlyReason?: string;
}

export type CustomizationsPanelAttention = 'signIn' | 'failed';

export interface ICustomizationsPanelRow extends ICustomizationsPanelMcpServer {
	readonly sessionResource: string;
	readonly description: string;
	readonly status: string | undefined;
	readonly toggleable: boolean;
	readonly toggleTitle: string;
	readonly attention: CustomizationsPanelAttention | undefined;
}

function getToggleTitle(on: boolean): string {
	return on
		? localize('customizationsPanel.turnOffInSession', "Turn Off for This Session")
		: localize('customizationsPanel.turnOnInSession', "Turn On for This Session");
}

/** Lists all of the active session's MCP servers, including plugin-provided servers, sorted by name. */
export function getCustomizationsPanelRows(input: ICustomizationsPanelInput): ICustomizationsPanelRow[] {
	return input.mcpServers.map((server): ICustomizationsPanelRow => {
		const readOnlyReason = server.readOnlyReason ?? input.readOnlyReason;
		const attention = server.enabled && !server.readOnlyReason
			? server.state === 'signInRequired' ? 'signIn' : server.state === 'failed' ? 'failed' : undefined
			: undefined;
		// The switch shows whether a server is on, so only a row's own restriction or a problem needs words.
		const status = server.readOnlyReason ?? (attention === 'signIn'
			? localize('customizationsPanel.notSignedIn', "Not signed in")
			: attention === 'failed' ? localize('customizationsPanel.couldNotStart', "Couldn't start") : undefined);
		return {
			...server,
			sessionResource: input.sessionResource,
			description: [server.source, attention ? undefined : status].filter(Boolean).join(' \u00b7 '),
			status,
			toggleable: !readOnlyReason,
			toggleTitle: readOnlyReason ?? getToggleTitle(server.enabled),
			attention,
		};
	}).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export type CustomizationsPanelMenuAction =
	| { readonly kind: 'showDetails' }
	| { readonly kind: 'signIn' }
	| { readonly kind: 'showOutput' }
	| { readonly kind: 'setEnabled'; readonly enabled: boolean }
	| { readonly kind: 'manage' };

export interface ICustomizationsPanelMenuItem {
	readonly label: string;
	readonly enabled: boolean;
	readonly action: CustomizationsPanelMenuAction;
}

/** Returns a row's menu as groups to separate. */
export function getCustomizationsPanelMenu(row: ICustomizationsPanelRow): ICustomizationsPanelMenuItem[][] {
	const open: ICustomizationsPanelMenuItem[] = [{ label: localize('customizationsPanel.showDetails', "Show Details"), enabled: true, action: { kind: 'showDetails' } }];
	if (row.attention === 'signIn') {
		open.push({ label: localize('customizationsPanel.signIn', "Sign In"), enabled: true, action: { kind: 'signIn' } });
	} else if (row.attention === 'failed') {
		open.push({ label: localize('customizationsPanel.showOutput', "Show Output"), enabled: true, action: { kind: 'showOutput' } });
	}
	return [
		open,
		[{ label: getToggleTitle(row.enabled), enabled: row.toggleable, action: { kind: 'setEnabled', enabled: !row.enabled } }],
		[{ label: localize('customizationsPanel.manage', "Manage in Customizations..."), enabled: true, action: { kind: 'manage' } }],
	];
}
