/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { CustomizationsPanelFocusedContext } from './customizationsPanelEditor.js';

export class CustomizationsPanelAccessibilityHelp implements IAccessibleViewImplementation {
	readonly priority = 115;
	readonly name = 'customizationsPanel';
	readonly type = AccessibleViewType.Help;
	readonly when = CustomizationsPanelFocusedContext;

	getProvider(_accessor: ServicesAccessor): AccessibleContentProvider {
		const focusedElement = getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.CustomizationsPanel,
			{ type: AccessibleViewType.Help },
			() => [
				localize('customizationsPanel.help.overview', "The Customizations panel lists the plugins, MCP servers and extensions with tools that the active session's agent can use, sorted by name."),
				localize('customizationsPanel.help.navigation', "Use Up Arrow and Down Arrow to move between items. Press Right Arrow to show the MCP servers that a plugin brings, and Left Arrow to hide them. Press Enter on an item to show its details in Customizations."),
				localize('customizationsPanel.help.toggle', "Press Space to turn the focused item on or off. Turning a plugin off also turns off its MCP servers. Changes apply to your user or current workspace, not just one session. An extension whose tools are only partly turned on reads how many of its tools are on, and Space turns all of them on."),
				localize('customizationsPanel.help.menu', "Press Shift+F10 or the Context Menu key to open the actions of the focused item. They show its details, sign in to an MCP server or show its output, turn the item on or off in the current workspace or everywhere, and open it in Customizations. Where an item is turned on or off only in the workspace, Use User Setting removes that choice."),
				localize('customizationsPanel.help.attention', "An MCP server that needs you to sign in or that couldn't start reads why. Its row has a button and an action that sign in to the server or show its output. A plugin reads when one of its MCP servers needs attention. Turning such a server off removes its warning."),
				localize('customizationsPanel.help.header', "Press Shift+Tab to reach the Discover and Manage Customizations actions above the list, which open Customizations."),
			].join('\n\n'),
			() => {
				if (isHTMLElement(focusedElement)) {
					focusedElement.focus();
				}
			},
			AccessibilityVerbositySettingId.CustomizationsPanel,
		);
	}
}
