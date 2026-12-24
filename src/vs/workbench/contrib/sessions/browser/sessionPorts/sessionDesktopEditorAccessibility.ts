/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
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
				localize('sessionDesktopEditor.help.overview', "The desktop opens in view-only mode."),
				localize('sessionDesktopEditor.help.connect', "Use Tab to reach Connect to Desktop or Reconnect. Press Enter or Space to connect."),
				localize('sessionDesktopEditor.help.input', "Choose Interact with Desktop to send keyboard and mouse input. The agent can still use the desktop. While the desktop has focus, keys including Tab go to it. Press Shift+Escape to return to view only."),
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
