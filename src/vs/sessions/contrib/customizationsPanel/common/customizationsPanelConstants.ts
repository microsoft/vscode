/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr, ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { DesktopLayoutContext, IsPhoneLayoutContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';

/** Opens the Customizations panel in the side pane of the Agents window. */
export const OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID = 'sessions.customizationsPanel.open';

/** Where the Customizations panel can open: the main window of the Agents window, in the desktop layout. */
export const CustomizationsPanelAvailableContext: ContextKeyExpression = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	IsSessionsWindowContext,
	IsAuxiliaryWindowContext.toNegated(),
	DesktopLayoutContext,
	IsPhoneLayoutContext.negate(),
)!;
