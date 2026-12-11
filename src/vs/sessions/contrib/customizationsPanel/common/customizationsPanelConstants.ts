/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { DesktopLayoutContext, IsPhoneLayoutContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';

/** Opens the MCP Servers panel in the side pane of the Agents window. */
export const OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID = 'sessions.mcpServersPanel.open';

/** Whether the Agents window offers the MCP Servers panel. */
export const MCP_SERVERS_PANEL_ENABLED_SETTING = 'sessions.mcpServersPanel.enabled';

/** Whether the settings allow the MCP Servers panel: it's turned on, and AI features aren't turned off. */
export function isMcpServersPanelEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue(MCP_SERVERS_PANEL_ENABLED_SETTING) === true && configurationService.getValue(ChatAIDisabledSettingId) !== true;
}

/** Where the MCP Servers panel can open: the main window of the Agents window, in the desktop layout, while the panel is turned on. */
export const CustomizationsPanelAvailableContext: ContextKeyExpression = ContextKeyExpr.and(
	ContextKeyExpr.equals(`config.${MCP_SERVERS_PANEL_ENABLED_SETTING}`, true),
	ChatContextKeys.enabled,
	IsSessionsWindowContext,
	IsAuxiliaryWindowContext.toNegated(),
	DesktopLayoutContext,
	IsPhoneLayoutContext.negate(),
)!;
