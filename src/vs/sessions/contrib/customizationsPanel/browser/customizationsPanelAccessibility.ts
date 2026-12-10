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
				localize('customizationsPanel.help.overview', "The Customizations panel lists the active session's MCP servers, sorted by name. Servers that are on but need sign-in or couldn't start are listed after the others, under the Needs attention heading."),
				localize('customizationsPanel.help.navigation', "Use Up Arrow and Down Arrow to move between servers; the Needs attention heading is skipped. Press Enter to show the focused server's details in Customizations."),
				localize('customizationsPanel.help.toggle', "Each server announces whether it is on or off. Press Space to turn the focused server on or off for this session. If a switch is unavailable, the row explains why, or a note at the top of the list does when no switch can be changed."),
				localize('customizationsPanel.help.menu', "Press Shift+F10 or the Context Menu key to open the focused server's actions, including Sign In, Show Output, and Manage in Customizations."),
				localize('customizationsPanel.help.attention', "A server under Needs attention announces its status. Use its context menu to sign in or show its output. Turning it off for this session moves it back to the main list."),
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
