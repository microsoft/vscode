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
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { SESSION_DESKTOP_CONTROL_PORT, SESSION_DESKTOP_PORT } from './sessionDesktopViewer.js';
import { SessionDesktopEditor, SessionDesktopEditorFocusedContext } from './sessionDesktopEditor.js';

function restoreFocus(): () => void {
	const focusedElement = getActiveElement();
	return () => {
		if (isHTMLElement(focusedElement)) {
			focusedElement.focus();
		}
	};
}

export class SessionDesktopEditorAccessibilityHelp implements IAccessibleViewImplementation {
	readonly priority = 115;
	readonly name = 'sessionDesktopEditor';
	readonly type = AccessibleViewType.Help;
	readonly when = SessionDesktopEditorFocusedContext;

	getProvider(_accessor: ServicesAccessor): AccessibleContentProvider {
		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionDesktop,
			{ type: AccessibleViewType.Help },
			() => [
				localize('sessionDesktopEditor.help.overview', "The Desktop editor shows the desktop of the current session from its forwarded port {0}, without sending keyboard or mouse input to it.", SESSION_DESKTOP_PORT),
				localize('sessionDesktopEditor.help.navigation', "Use Tab to reach the action button, such as Forward Port {0} or Reconnect, and the Take Control button, and press Enter or Space to run them. The status after them describes whether the desktop is shown.", SESSION_DESKTOP_PORT),
				localize('sessionDesktopEditor.help.control', "Take Control stops the agent's current turn and connects through forwarded port {0}, which sends your keyboard and mouse input to the desktop. Click the desktop to give it keyboard focus. While you're in control, every key goes to the desktop, including Tab and shortcuts. Press Shift+Escape or use Release Control to return to viewing the desktop and let the agent continue the stopped turn, unless you sent the agent a message meanwhile. If control ends because the connection closed, the agent stays stopped.", SESSION_DESKTOP_CONTROL_PORT),
				localize('sessionDesktopEditor.help.accessibleView', "The desktop is an image. Use Accessible View ({0}) to read the status as text.", '<keybinding:editor.action.accessibleView>'),
			].join('\n'),
			restoreFocus(),
			AccessibilityVerbositySettingId.SessionDesktop,
		);
	}
}

export class SessionDesktopEditorAccessibleView implements IAccessibleViewImplementation {
	readonly priority = 115;
	readonly name = 'sessionDesktopEditor';
	readonly type = AccessibleViewType.View;
	readonly when = SessionDesktopEditorFocusedContext;

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider | undefined {
		const pane = accessor.get(IEditorService).activeEditorPane;
		if (!(pane instanceof SessionDesktopEditor)) {
			return undefined;
		}
		const content = [
			pane.status,
			localize('sessionDesktopEditor.accessibleView.visual', "The desktop itself is visual content and isn't available as text."),
		].filter(Boolean).join('\n');
		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionDesktop,
			{ type: AccessibleViewType.View },
			() => content,
			restoreFocus(),
			AccessibilityVerbositySettingId.SessionDesktop,
		);
	}
}
