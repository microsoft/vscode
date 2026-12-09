/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { hasKey } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpression, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { Menus } from '../../../sessions/browser/menus.js';
import { CanvasInput } from '../../common/canvas.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ADD_CANVAS_ELEMENT_COMMAND_ID, COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID, registerCanvasElementActions } from '../../electron-browser/canvasElementActions.js';

suite('CanvasElementActions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function evaluate(expression: ContextKeyExpression | undefined, values: Record<string, unknown>): boolean {
		const context: IContext = { getValue: <T>(key: string) => values[key] as T };
		return expression?.evaluate(context) ?? true;
	}

	test('offers Add to Chat as a split button in the editor title of both windows, with Add Element to Chat and Comment on Elements enabled only while the canvas has a live page', () => {
		store.add(registerCanvasElementActions());
		const submenuItem = (menu: MenuId) => {
			const item = MenuRegistry.getMenuItems(menu).find(isISubmenuItem);
			assert.ok(item);
			return item;
		};
		const agentsWindow = submenuItem(Menus.SessionsEditorTitle);
		const editorWindow = submenuItem(MenuId.EditorTitle);
		const entries = MenuRegistry.getMenuItems(agentsWindow.submenu).filter(isIMenuItem).map(item => ({ id: item.command.id, title: item.command.title, group: item.group, order: item.order, toggled: item.command.toggled }));
		const canvasEditor = { [ActiveEditorContext.key]: CanvasInput.EDITOR_ID, [ChatContextKeys.enabled.key]: true };
		const enabled = (id: string, values: Record<string, unknown>) => evaluate(MenuRegistry.getCommand(id)?.precondition, values);
		const visible = (values: Record<string, unknown>) => [evaluate(agentsWindow.when, values), evaluate(editorWindow.when, values)];
		const toggledIn = (id: string, mode: string) => {
			const toggled = MenuRegistry.getCommand(id)?.toggled;
			return evaluate(toggled && hasKey(toggled, { condition: true }) ? toggled.condition : toggled, { browserElementSelectionMode: mode });
		};

		assert.deepStrictEqual({
			submenu: [agentsWindow.submenu.id, editorWindow.submenu.id],
			title: agentsWindow.title,
			groups: [agentsWindow.group, editorWindow.group],
			splitButton: agentsWindow.isSplitButton,
			entries: entries.map(({ id, group, order }) => ({ id, group, order })),
			titles: entries.map(entry => entry.title),
			icons: [ADD_CANVAS_ELEMENT_COMMAND_ID, COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID].map(id => MenuRegistry.getCommand(id)?.icon),
			visibleOnCanvas: visible(canvasEditor),
			visibleOnOtherEditor: visible({ ...canvasEditor, [ActiveEditorContext.key]: 'workbench.editors.files.textFileEditor' }),
			visibleWithChatDisabled: visible({ ...canvasEditor, [ChatContextKeys.enabled.key]: false }),
			enabledWithLivePage: [ADD_CANVAS_ELEMENT_COMMAND_ID, COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID].map(id => enabled(id, { ...canvasEditor, canvasPageLive: true })),
			enabledWithoutLivePage: [ADD_CANVAS_ELEMENT_COMMAND_ID, COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID].map(id => enabled(id, { ...canvasEditor, canvasPageLive: false })),
			toggledWhileSelecting: [toggledIn(ADD_CANVAS_ELEMENT_COMMAND_ID, 'select'), toggledIn(ADD_CANVAS_ELEMENT_COMMAND_ID, 'comment')],
			toggledWhileCommenting: [toggledIn(COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID, 'comment'), toggledIn(COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID, 'select')],
			areCommands: [ADD_CANVAS_ELEMENT_COMMAND_ID, COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID].map(id => !!CommandsRegistry.getCommand(id)),
		}, {
			submenu: ['CanvasChatActionsMenu', 'CanvasChatActionsMenu'],
			title: { value: 'Add to Chat', original: 'Add to Chat' },
			groups: ['navigation', 'navigation'],
			splitButton: { togglePrimaryAction: true, primaryActionIds: [ADD_CANVAS_ELEMENT_COMMAND_ID, COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID] },
			entries: [
				{ id: ADD_CANVAS_ELEMENT_COMMAND_ID, group: '1_element', order: 1 },
				{ id: COMMENT_ON_CANVAS_ELEMENTS_COMMAND_ID, group: '1_element', order: 2 },
			],
			titles: [{ value: 'Add Element to Chat', original: 'Add Element to Chat' }, { value: 'Comment on Elements', original: 'Comment on Elements' }],
			icons: [Codicon.inspect, Codicon.comment],
			visibleOnCanvas: [true, true],
			visibleOnOtherEditor: [false, false],
			visibleWithChatDisabled: [false, false],
			enabledWithLivePage: [true, true],
			enabledWithoutLivePage: [false, false],
			toggledWhileSelecting: [true, false],
			toggledWhileCommenting: [true, false],
			areCommands: [true, true],
		});
	});
});
