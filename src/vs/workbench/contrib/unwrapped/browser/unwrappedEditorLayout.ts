/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchLayoutService, Parts, SINGLE_WINDOW_PARTS } from '../../../services/layout/browser/layoutService.js';
import { isUnwrappedImmersive, unwrappedImmersiveSetting } from '../common/unwrappedConfiguration.js';

const immersiveGroups = new WeakSet<IEditorGroup>();

/** Opening an editor can itself unmaximize Chat, the panel or the secondary side bar. */
export function captureUnwrappedLayout(layout: IWorkbenchLayoutService, groups: IEditorGroupsService, configuration: IConfigurationService): (group: IEditorGroup) => void {
	const maximized = layout.isAuxiliaryBarMaximized() ? Parts.AUXILIARYBAR_PART
		: layout.isPanelMaximized() ? Parts.PANEL_PART
			: layout.isEditorHiddenByChat() ? Parts.CHAT_PART : undefined;

	return group => {
		const input = group.activeEditor;
		if (!input || immersiveGroups.has(group)) {
			return;
		}
		const part = groups.getPart(group);
		const store = new DisposableStore();
		immersiveGroups.add(group);
		store.add(toDisposable(() => immersiveGroups.delete(group)));
		store.add(group.onWillDispose(() => store.dispose()));
		// Input disposal precedes showing the previous tab, which would immediately unmaximize Chat again.
		store.add(group.onDidActiveEditorChange(event => {
			if (event.editor !== input) {
				store.dispose();
			}
		}));
		store.add(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(unwrappedImmersiveSetting) && !isUnwrappedImmersive(configuration)) {
				store.dispose();
			}
		}));

		let restoreSplit = part.count > 1 && !part.hasMaximizedGroup();
		if (restoreSplit) {
			part.toggleMaximizeGroup(group);
			store.add(part.onDidChangeGroupMaximized(() => restoreSplit = false));
		}
		const hidden = part === groups.mainPart ? hideVisibleParts(layout, store) : new Set<Parts>();
		store.add(toDisposable(() => {
			for (const id of hidden) {
				layout.setPartHidden(false, id);
			}
			// The grid restores cached pixel widths, so give it its original bounds before restoring splits.
			if (restoreSplit && part.hasMaximizedGroup()) {
				part.toggleMaximizeGroup();
			}
			if (maximized && hidden.has(maximized) && input.isDisposed()) {
				if (maximized === Parts.AUXILIARYBAR_PART) {
					layout.setAuxiliaryBarMaximized(true);
				} else if (maximized === Parts.CHAT_PART) {
					layout.setEditorHiddenByChat(true);
				} else if (!layout.isPanelMaximized()) {
					layout.toggleMaximizedPanel();
				}
			}
		}));
	};
}

function hideVisibleParts(layout: IWorkbenchLayoutService, store: DisposableStore): Set<Parts> {
	const parts: SINGLE_WINDOW_PARTS[] = [Parts.SIDEBAR_PART, Parts.AUXILIARYBAR_PART, Parts.PANEL_PART];
	if (layout.hasChatPart()) {
		parts.push(Parts.CHAT_PART);
	}
	const hidden = new Set<Parts>(parts.filter(id => layout.isVisible(id)));
	for (const id of hidden) {
		layout.setPartHidden(true, id);
	}
	// A part the user has brought back belongs to them again, even if they hide it a second time.
	store.add(layout.onDidChangePartVisibility(event => {
		if (event.visible) {
			hidden.delete(event.partId as Parts);
		}
	}));
	store.add(layout.onDidChangeChatPartVisibility(visible => {
		if (visible) {
			hidden.delete(Parts.CHAT_PART);
		}
	}));
	return hidden;
}
