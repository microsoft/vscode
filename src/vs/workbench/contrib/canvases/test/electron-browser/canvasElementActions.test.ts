/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { hasKey } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpression, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { Menus } from '../../../sessions/browser/menus.js';
import { CanvasInput } from '../../common/canvas.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID, registerCanvasElementActions } from '../../electron-browser/canvasElementActions.js';

suite('CanvasElementActions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function evaluate(expression: ContextKeyExpression | undefined, values: Record<string, unknown>): boolean {
		const context: IContext = { getValue: <T>(key: string) => values[key] as T };
		return expression?.evaluate(context) ?? true;
	}

	test('offers Comment on Elements in the editor title of both windows, enabled only while the canvas has a live page, and toggled while commenting', () => {
		store.add(registerCanvasElementActions());
		const menuItem = (menu: MenuId) => {
			const item = MenuRegistry.getMenuItems(menu).find(candidate => isIMenuItem(candidate) && candidate.command.id === COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID);
			assert.ok(item && isIMenuItem(item));
			return item;
		};
		const agentsWindow = menuItem(Menus.SessionsEditorTitle);
		const editorWindow = menuItem(MenuId.EditorTitle);
		const command = agentsWindow.command;
		const canvasEditor = { [ActiveEditorContext.key]: CanvasInput.EDITOR_ID, [ChatContextKeys.enabled.key]: true };
		const toggled = command.toggled && hasKey(command.toggled, { condition: true }) ? command.toggled.condition : command.toggled;
		const state = (values: Record<string, unknown>) => ({
			agentsWindow: evaluate(agentsWindow.when, values),
			editorWindow: evaluate(editorWindow.when, values),
			enabled: evaluate(command.precondition, values),
		});

		assert.deepStrictEqual({
			title: command.title,
			icon: command.icon,
			groups: [agentsWindow.group, editorWindow.group],
			livePage: state({ ...canvasEditor, canvasPageLive: true }),
			pageNotLive: state({ ...canvasEditor, canvasPageLive: false }),
			otherEditor: state({ ...canvasEditor, [ActiveEditorContext.key]: 'workbench.editors.files.textFileEditor', canvasPageLive: true }),
			chatDisabled: state({ ...canvasEditor, [ChatContextKeys.enabled.key]: false, canvasPageLive: true }),
			toggledWhileCommenting: [evaluate(toggled, { browserElementSelectionMode: 'comment' }), evaluate(toggled, { browserElementSelectionMode: 'select' })],
			isCommand: !!CommandsRegistry.getCommand(COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID),
		}, {
			title: { value: 'Comment on Elements', original: 'Comment on Elements' },
			icon: Codicon.comment,
			groups: ['navigation', 'navigation'],
			livePage: { agentsWindow: true, editorWindow: true, enabled: true },
			pageNotLive: { agentsWindow: true, editorWindow: true, enabled: false },
			otherEditor: { agentsWindow: false, editorWindow: false, enabled: false },
			chatDisabled: { agentsWindow: false, editorWindow: false, enabled: false },
			toggledWhileCommenting: [true, false],
			isCommand: true,
		});
	});
});
