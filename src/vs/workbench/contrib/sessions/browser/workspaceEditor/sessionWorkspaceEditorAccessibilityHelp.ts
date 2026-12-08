/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { AppearanceCustomizationSettings } from '../../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { SessionWorkspaceEditorFocusedContext, SessionWorkspaceEditorIsGroupContext } from '../../common/contextkeys.js';

/**
 * Accessibility help for the Workspace editor, while it has focus: what its fields do and how the keyboard reaches the
 * actions of a folder in the Folders table.
 */
export class SessionWorkspaceEditorAccessibilityHelp implements IAccessibleViewImplementation {
	readonly priority = 130;
	readonly name = 'sessionWorkspaceEditor';
	readonly type = AccessibleViewType.Help;
	readonly when = ContextKeyExpr.and(SessionWorkspaceEditorFocusedContext, SessionWorkspaceEditorIsGroupContext.negate());

	getProvider(_accessor: ServicesAccessor) {
		const previouslyFocused = getActiveElement();
		const content = [
			localize('workspaceEditorHelp.overview', "You are in the Workspace editor. A workspace is a named set of folders that sessions work in, starting in its default folder. Use Tab and Shift+Tab to move between its fields: Icon, Color, Name, Add Folder and Folders."),
			localize('workspaceEditorHelp.apply', "Nothing is saved until you activate Save, after the fields, for an existing workspace, or Create for a new one. Cancel discards your changes. Closing the editor any other way, such as with Escape, first asks whether to save them."),
			localize('workspaceEditorHelp.icon', "The Icon and Color buttons are at the start of the Name field, before the name: use Shift+Tab from Name to reach them, then Enter or Space to open the icon picker or the colors. The Reset to Default action after the icon picker's search field restores the default icon."),
			localize('workspaceEditorHelp.color', "The colors are a group of options. Use the arrow keys, Home and End to choose a color, then Enter or Escape to close them. After the colors, Choose Custom Color opens the system color picker; Left Arrow moves back to the colors."),
			localize('workspaceEditorHelp.folders', "The Folders table lists each folder's name and path; the default folder is announced as such. Use {0} and {1} to move between folders, then Tab to reach the focused folder's actions: Set as Default, which makes the folder the default, and Remove Folder. Use Left and Right Arrow to move between the actions and Enter or Space to run one.", '<keybinding:list.focusUp>', '<keybinding:list.focusDown>'),
			localize('workspaceEditorHelp.close', "Use {0} to close the editor. Focus returns to where it was.", '<keybinding:workbench.action.closeModalEditor>'),
		];
		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionWorkspaceEditor,
			{ type: AccessibleViewType.Help },
			() => content.join('\n'),
			() => {
				if (isHTMLElement(previouslyFocused) && previouslyFocused.isConnected) {
					previouslyFocused.focus();
				}
			},
			AccessibilityVerbositySettingId.SessionWorkspaceEditor,
		);
	}
}

/** Accessibility help for the Workspace editor while it edits a custom group of sessions: its name, icon and color. */
export class SessionGroupEditorAccessibilityHelp implements IAccessibleViewImplementation {
	readonly priority = 130;
	readonly name = 'sessionGroupEditor';
	readonly type = AccessibleViewType.Help;
	readonly when = ContextKeyExpr.and(SessionWorkspaceEditorFocusedContext, SessionWorkspaceEditorIsGroupContext);

	getProvider(accessor: ServicesAccessor) {
		const inline = accessor.get(IConfigurationService).getValue(AppearanceCustomizationSettings.ENABLED) === true;
		const previouslyFocused = getActiveElement();
		const content = [
			inline
				? localize('groupEditorHelp.inlineOverview', "You are editing a group of sessions. Use Tab and Shift+Tab to move between Name, Color, Icon and the buttons. Save or Create applies your changes; Cancel discards them. Closing the editor any other way, such as with Escape, first asks whether to save them.")
				: localize('groupEditorHelp.overview', "You are editing a group of sessions. Use Tab and Shift+Tab to move between its fields: Icon, Color and Name. Nothing is saved until you activate Save, after the fields, for an existing group, or Create for a new one. Cancel discards your changes. Closing the editor any other way, such as with Escape, first asks whether to save them."),
			...inline ? [
				localize('groupEditorHelp.inlineChoices', "Use Left and Right Arrow within the Color and Icon preset rows. Moving focus selects a choice in the draft. More Colors and More Icons are separate Tab stops that expand additional choices with Enter or Space. Reset to Default clears both color and icon."),
				localize('groupEditorHelp.inlineExpanded', "Press Enter or F2 on the hex color to edit it. Tab reaches the color field: Left and Right change saturation, Up and Down change brightness. The next Tab stop adjusts hue with the arrow keys. In More Icons, search and move through icons to select one, or enter one emoji to use it immediately."),
			] : [
				localize('groupEditorHelp.icon', "The Icon and Color buttons are at the start of the Name field, before the name: use Shift+Tab from Name to reach them, then Enter or Space to open the icon picker or the colors. The Reset to Default action after the icon picker's search field restores the default icon."),
				localize('groupEditorHelp.color', "The colors are a group of options. Use the arrow keys, Home and End to choose a color, then Enter or Escape to close them. After the colors, Choose Custom Color opens the system color picker; Left Arrow moves back to the colors."),
			],
			localize('groupEditorHelp.close', "Use {0} to close the editor. Focus returns to where it was.", '<keybinding:workbench.action.closeModalEditor>'),
		];
		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionWorkspaceEditor,
			{ type: AccessibleViewType.Help },
			() => content.join('\n'),
			() => {
				if (isHTMLElement(previouslyFocused) && previouslyFocused.isConnected) {
					previouslyFocused.focus();
				}
			},
			AccessibilityVerbositySettingId.SessionWorkspaceEditor,
		);
	}
}
