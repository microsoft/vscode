/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { combinedDisposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { BrowserElementSelectionMode, IBrowserElementSelectionOptions } from '../../../../platform/browserView/common/browserView.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ActiveEditorContext } from '../../../common/contextkeys.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { CONTEXT_BROWSER_ELEMENT_SELECTION_MODE } from '../../browserView/electron-browser/features/browserElementChat.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { Menus } from '../../sessions/browser/menus.js';
import { CanvasInput } from '../common/canvas.js';
import { CanvasEditor } from './canvasEditor.js';
import { CanvasPageLiveContext } from './canvasElementChat.js';

export const COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID = 'workbench.action.canvas.commentOnElements';
export const STOP_CANVAS_ELEMENT_SELECTION_COMMAND_ID = 'workbench.action.canvas.stopElementSelection';

const canvasEditorActive = ActiveEditorContext.isEqualTo(CanvasInput.EDITOR_ID);

class CommentOnCanvasElementsAction extends Action2 {
	constructor() {
		super({
			id: COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID,
			title: localize2('canvas.commentOnElementsAction', "Comment on Elements"),
			category: localize2('canvas.category', "Canvas"),
			icon: Codicon.comment,
			f1: true,
			precondition: ContextKeyExpr.and(canvasEditorActive, CanvasPageLiveContext, ChatContextKeys.enabled),
			toggled: CONTEXT_BROWSER_ELEMENT_SELECTION_MODE.isEqualTo(BrowserElementSelectionMode.Comment),
			menu: [{
				// The editor title of the Agents window.
				id: Menus.SessionsEditorTitle,
				group: 'navigation',
				order: 40,
				when: ContextKeyExpr.and(canvasEditorActive, ChatContextKeys.enabled),
			}, {
				id: MenuId.EditorTitle,
				group: 'navigation',
				order: 40,
				when: ContextKeyExpr.and(canvasEditorActive, ChatContextKeys.enabled),
			}],
			keybinding: [{
				weight: KeybindingWeight.WorkbenchContrib + 50,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyC,
				args: { continuous: true, mode: BrowserElementSelectionMode.Comment, highlightFocusedElement: true },
			}],
		});
	}

	run(accessor: ServicesAccessor, options?: IBrowserElementSelectionOptions): void {
		const editor = accessor.get(IEditorService).activeEditorPane;
		if (editor instanceof CanvasEditor) {
			// Menus pass the editor context instead, so only the option that the keybinding sets is taken.
			editor.toggleElementComments({ highlightFocusedElement: options?.highlightFocusedElement });
		}
	}
}

class StopCanvasElementSelectionAction extends Action2 {
	constructor() {
		super({
			id: STOP_CANVAS_ELEMENT_SELECTION_COMMAND_ID,
			title: localize2('canvas.stopElementSelectionAction', "Stop Element Selection"),
			precondition: ContextKeyExpr.and(canvasEditorActive, ContextKeyExpr.has(CONTEXT_BROWSER_ELEMENT_SELECTION_MODE.key)),
			keybinding: {
				when: ContextKeyExpr.has(CONTEXT_BROWSER_ELEMENT_SELECTION_MODE.key),
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyCode.Escape,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		const editor = accessor.get(IEditorService).activeEditorPane;
		if (editor instanceof CanvasEditor) {
			editor.stopElementSelection();
		}
	}
}

/** Registers the actions that comment on the elements of the page of a canvas editor. */
export function registerCanvasElementActions(): IDisposable {
	return combinedDisposable(registerAction2(CommentOnCanvasElementsAction), registerAction2(StopCanvasElementSelectionAction));
}
