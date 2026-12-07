/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, EventHelper, getWindowId } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandEvent, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { MultipleSessionsVisibleContext, SessionsFocusContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { SESSION_GRID_DOCK_COMMANDS, SESSION_GRID_FOCUS_COMMANDS, SESSION_GRID_MOVE_COMMANDS } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { SESSION_GRID_KEY_ARGS, SESSION_GRID_KEY_REPEAT_TIMEOUT, SessionGridKeyRepeatContribution } from '../../browser/sessionGridKeyRepeat.js';
// The keys of the operations, whose conditions the repeat window keeps checking.
import '../../browser/sessionsActions.js';

type Key = { readonly key: string; readonly code: string; readonly keyCode: number };
const keys = {
	left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
	up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
	right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
	down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
	shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
	ctrlCmd: isMacintosh ? { key: 'Meta', code: 'MetaLeft', keyCode: 91 } : { key: 'Control', code: 'ControlLeft', keyCode: 17 },
	a: { key: 'a', code: 'KeyA', keyCode: 65 },
	k: { key: 'k', code: 'KeyK', keyCode: 75 },
} satisfies Record<string, Key>;
const ctrlCmd: KeyboardEventInit = isMacintosh ? { metaKey: true } : { ctrlKey: true };
const shift: KeyboardEventInit = { shiftKey: true };

/** The modifiers of the second key of the chord of `commandId`, such as Shift in Ctrl/Cmd+K Shift+Right. */
function getChordModifiers(commandId: string): KeyboardEventInit {
	return (Object.values(SESSION_GRID_FOCUS_COMMANDS) as string[]).includes(commandId) ? ctrlCmd : (Object.values(SESSION_GRID_DOCK_COMMANDS) as string[]).includes(commandId) ? shift : {};
}

suite('Sessions - Session grid key repeat', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * A session grid of two panes beside each other, each with a chat input, the first also with a chat tab that, like the
	 * tab strip, stops the arrow keys on their way down to it; and an input outside the grid.
	 */
	function createGrid() {
		const grid = append(mainWindow.document.body, $('.part.sessions'));
		const outside = append(mainWindow.document.body, $('textarea'));
		store.add(toDisposable(() => { grid.remove(); outside.remove(); }));
		const [left, right] = [0, 1].map(() => append(append(grid, $('.session-view')), $('textarea')));
		const tab = append(left.parentElement!, $('.chat-tab', { tabIndex: '0' }));
		tab.addEventListener('keydown', e => {
			if (e.key.startsWith('Arrow')) {
				EventHelper.stop(e, true);
			}
		});

		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const contextKeyService = store.add(new ContextKeyService(configuration));
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		SessionsFocusContext.bindTo(contextKeyService).set(true);
		const multipleSessionsVisible = MultipleSessionsVisibleContext.bindTo(contextKeyService);
		multipleSessionsVisible.set(true);

		const executed: string[] = [];
		let pendingRuns: (() => void)[] | undefined;
		const onDidExecuteCommand = store.add(new Emitter<ICommandEvent>());
		const onDidChangeActiveWindow = store.add(new Emitter<number>());
		store.add(new SessionGridKeyRepeatContribution(
			new class extends mock<ICommandService>() {
				override readonly onDidExecuteCommand = onDidExecuteCommand.event;
				override async executeCommand<R>(commandId: string, ...args: unknown[]): Promise<R | undefined> {
					const complete = () => {
						executed.push(commandId);
						onDidExecuteCommand.fire({ commandId, args });
					};
					if (pendingRuns) {
						pendingRuns.push(complete);
					} else {
						complete();
					}
					return undefined;
				}
			},
			contextKeyService,
			new class extends mock<IHostService>() {
				override readonly onDidChangeActiveWindow = onDidChangeActiveWindow.event;
			},
			upcastPartial<IWorkbenchLayoutService>({ getContainer: ((_window: Window, part?: Parts) => part === Parts.SESSIONS_PART ? grid : undefined) as IWorkbenchLayoutService['getContainer'] }),
			new NullLogService(),
		));

		/** Dispatches a `type` event of `key` on `target`: whether it reached the handlers of `target`. */
		const send = (target: HTMLElement, type: 'keydown' | 'keyup', key: Key, init: KeyboardEventInit = {}) => {
			let reached = false;
			const listener = () => reached = true;
			target.addEventListener(type, listener);
			target.dispatchEvent(new KeyboardEvent(type, { ...key, ...init, bubbles: true, cancelable: true }));
			target.removeEventListener(type, listener);
			return reached;
		};
		const focused = () => mainWindow.document.activeElement instanceof HTMLElement ? mainWindow.document.activeElement : left;

		return {
			left, right, tab, outside, onDidChangeActiveWindow, multipleSessionsVisible, send,
			/** Runs `commandId` as `key`, by default the second key of its chord, does after Ctrl/Cmd+K, passing the argument. */
			runFromKeys: (commandId: string, key: Key = keys.right, modifiers: KeyboardEventInit = getChordModifiers(commandId)) => {
				send(focused(), 'keydown', keys.k, ctrlCmd);
				send(focused(), 'keyup', keys.k, ctrlCmd);
				send(focused(), 'keydown', key, modifiers);
				onDidExecuteCommand.fire({ commandId, args: [SESSION_GRID_KEY_ARGS] });
				send(focused(), 'keyup', key, modifiers);
			},
			/** Holds back the completion of the runs of the commands from now on, as of one that waits for extensions, until the returned function completes them. */
			deferRuns: () => {
				const runs: (() => void)[] = [];
				pendingRuns = runs;
				return () => {
					pendingRuns = undefined;
					runs.forEach(complete => complete());
				};
			},
			/** Runs `commandId` with `args`, as the Command Palette, without arguments, or a menu, with its own, does. */
			run: (commandId: string, ...args: unknown[]) => onDidExecuteCommand.fire({ commandId, args }),
			/** Presses and releases `key` on `target`: the commands the repeat window ran, or the handlers of `target` the key reached. */
			press: (target: HTMLElement, key: Key, modifiers: KeyboardEventInit = {}) => {
				const before = executed.length;
				const reached = [send(target, 'keydown', key, modifiers) && 'down', send(target, 'keyup', key, modifiers) && 'up'];
				return [...executed.slice(before), ...reached.filter(Boolean)].join(', ');
			},
		};
	}
	test('opens after the keys of Focus, Move or Dock Session, not after the Command Palette or a menu', () => {
		const grid = createGrid();
		grid.left.focus();

		grid.run(SESSION_GRID_FOCUS_COMMANDS.right);
		const palette = grid.press(grid.left, keys.left, ctrlCmd);
		grid.run(SESSION_GRID_MOVE_COMMANDS.right, { sessionHostId: 'host' });
		const menu = grid.press(grid.left, keys.left);
		grid.runFromKeys(SESSION_GRID_DOCK_COMMANDS.right);
		const chord = grid.press(grid.left, keys.up, shift);

		assert.deepStrictEqual({ palette, menu, chord }, { palette: 'down, up', menu: 'down, up', chord: SESSION_GRID_DOCK_COMMANDS.up });
	});

	test('repeats in any direction, taking the key and its release before any element, such as a chat tab that stops it, sees them', () => {
		const grid = createGrid();
		grid.tab.focus();

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		const move = [grid.press(grid.tab, keys.left), grid.press(grid.tab, keys.down), grid.press(grid.tab, keys.right)];
		grid.left.focus();
		grid.runFromKeys(SESSION_GRID_FOCUS_COMMANDS.right);
		const focus = [grid.press(grid.left, keys.up, ctrlCmd), grid.press(grid.left, keys.left, ctrlCmd)];

		assert.deepStrictEqual({ move, focus }, {
			move: [SESSION_GRID_MOVE_COMMANDS.left, SESSION_GRID_MOVE_COMMANDS.down, SESSION_GRID_MOVE_COMMANDS.right],
			focus: [SESSION_GRID_FOCUS_COMMANDS.up, SESSION_GRID_FOCUS_COMMANDS.left],
		});
	});

	test(`ends ${SESSION_GRID_KEY_REPEAT_TIMEOUT} ms after the keys, a time each repeat restarts, even where no pane is in that direction`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const grid = createGrid();
		grid.left.focus();

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		await timeout(SESSION_GRID_KEY_REPEAT_TIMEOUT - 1);
		const first = grid.press(grid.left, keys.left);
		await timeout(SESSION_GRID_KEY_REPEAT_TIMEOUT - 1);
		const second = grid.press(grid.left, keys.left);
		await timeout(SESSION_GRID_KEY_REPEAT_TIMEOUT + 1);
		const third = grid.press(grid.left, keys.left);

		assert.deepStrictEqual([first, second, third], [SESSION_GRID_MOVE_COMMANDS.left, SESSION_GRID_MOVE_COMMANDS.left, 'down, up']);
	}));

	test('only the modifier of the repeat key alone keeps it open; any other key, a modifier included, or composition ends it and reaches its handlers', () => {
		const grid = createGrid();
		grid.left.focus();
		const pressAfter = (commandId: string, ...presses: [Key, KeyboardEventInit?][]) => {
			grid.runFromKeys(commandId);
			return presses.map(([key, modifiers]) => grid.press(grid.left, key, modifiers));
		};

		assert.deepStrictEqual({
			focus: pressAfter(SESSION_GRID_FOCUS_COMMANDS.right, [keys.ctrlCmd, ctrlCmd], [keys.right, ctrlCmd], [keys.right], [keys.right, ctrlCmd]),
			dock: pressAfter(SESSION_GRID_DOCK_COMMANDS.right, [keys.shift, shift], [keys.left, shift], [keys.ctrlCmd, { ...ctrlCmd, ...shift }], [keys.left, shift]),
			move: pressAfter(SESSION_GRID_MOVE_COMMANDS.right, [keys.shift, shift], [keys.right]),
			other: pressAfter(SESSION_GRID_MOVE_COMMANDS.right, [keys.a], [keys.right]),
			composition: pressAfter(SESSION_GRID_MOVE_COMMANDS.right, [keys.right, { isComposing: true }], [keys.right]),
		}, {
			focus: ['down, up', SESSION_GRID_FOCUS_COMMANDS.right, 'down, up', 'down, up'],
			dock: ['down, up', SESSION_GRID_DOCK_COMMANDS.left, 'down, up', 'down, up'],
			move: ['down, up', 'down, up'],
			other: ['down, up', 'down, up'],
			composition: ['down, up', 'down, up'],
		});
	});

	test('stays open while focus moves between panes, and ends when focus leaves the session grid', () => {
		const grid = createGrid();
		grid.left.focus();

		// Focuses `element`, with the event a window that has focus, unlike the one of the tests, fires.
		const focus = (element: HTMLElement) => {
			element.focus();
			element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		};

		grid.runFromKeys(SESSION_GRID_FOCUS_COMMANDS.right);
		focus(grid.right);
		const otherPane = grid.press(grid.right, keys.left, ctrlCmd);
		// As when the pane with focus moves to another place in the grid.
		grid.left.blur();
		focus(grid.left);
		const refocused = grid.press(grid.left, keys.right, ctrlCmd);
		focus(grid.outside);
		focus(grid.left);
		const afterLeaving = grid.press(grid.left, keys.right, ctrlCmd);

		assert.deepStrictEqual([otherPane, refocused, afterLeaving], [SESSION_GRID_FOCUS_COMMANDS.left, SESSION_GRID_FOCUS_COMMANDS.right, 'down, up']);
	});

	test('ends on a mouse down, when the window loses focus, or when another window becomes active', () => {
		const grid = createGrid();
		grid.left.focus();
		const pressAfter = (end: () => void) => {
			grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
			end();
			return grid.press(grid.left, keys.right);
		};

		assert.deepStrictEqual({
			mouseDown: pressAfter(() => grid.left.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))),
			windowBlur: pressAfter(() => mainWindow.dispatchEvent(new FocusEvent('blur'))),
			sameWindow: pressAfter(() => grid.onDidChangeActiveWindow.fire(getWindowId(mainWindow))),
			otherWindow: pressAfter(() => grid.onDidChangeActiveWindow.fire(getWindowId(mainWindow) + 1)),
		}, {
			mouseDown: 'down, up',
			windowBlur: 'down, up',
			sameWindow: SESSION_GRID_MOVE_COMMANDS.right,
			otherWindow: 'down, up',
		});
	});

	test('opens only after the repeat key of the operation ran it: not after a remapped key that passes the argument too, nor long after its key', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const grid = createGrid();
		grid.left.focus();

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right, keys.right, { altKey: true });
		const remapped = grid.press(grid.left, keys.right);
		grid.runFromKeys(SESSION_GRID_FOCUS_COMMANDS.right, keys.right, {});
		const otherModifiers = grid.press(grid.left, keys.right, ctrlCmd);
		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		const repeatKey = grid.press(grid.left, keys.right);
		await timeout(SESSION_GRID_KEY_REPEAT_TIMEOUT + 1);
		grid.run(SESSION_GRID_MOVE_COMMANDS.right, SESSION_GRID_KEY_ARGS);
		const late = grid.press(grid.left, keys.right);

		assert.deepStrictEqual({ remapped, otherModifiers, repeatKey, late }, { remapped: 'down, up', otherModifiers: 'down, up', repeatKey: SESSION_GRID_MOVE_COMMANDS.right, late: 'down, up' });
	}));

	test('takes the release of each key it took, however presses and releases overlap, and forgets releases it missed', () => {
		const grid = createGrid();
		grid.left.focus();
		const { left } = grid;

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		const overlapping = [grid.send(left, 'keydown', keys.left), grid.send(left, 'keydown', keys.right), grid.send(left, 'keyup', keys.left), grid.send(left, 'keyup', keys.right)];
		// A release the window misses, as of a key released in another application, before the key is pressed again.
		grid.send(left, 'keydown', keys.right);
		grid.press(left, keys.a);
		const pressedAgain = [grid.send(left, 'keydown', keys.right), grid.send(left, 'keyup', keys.right)];
		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		grid.send(left, 'keydown', keys.down);
		mainWindow.dispatchEvent(new FocusEvent('blur'));
		const afterBlur = grid.send(left, 'keyup', keys.down);
		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		grid.send(left, 'keydown', keys.up);
		grid.onDidChangeActiveWindow.fire(getWindowId(mainWindow) + 1);
		const afterOtherWindow = grid.send(left, 'keyup', keys.up);

		// Whether each key reached the chat input.
		assert.deepStrictEqual({ overlapping, pressedAgain, afterBlur, afterOtherWindow }, { overlapping: [false, false, false, false], pressedAgain: [true, true], afterBlur: true, afterOtherWindow: true });
	});

	test('ends, letting the key through, where the keys of the operation no longer apply, as when the other sessions close', () => {
		const grid = createGrid();
		grid.left.focus();

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		const applying = grid.press(grid.left, keys.left);
		grid.multipleSessionsVisible.set(false);
		const notApplying = grid.press(grid.left, keys.left);
		grid.multipleSessionsVisible.set(true);
		const afterwards = grid.press(grid.left, keys.left);

		assert.deepStrictEqual([applying, notApplying, afterwards], [SESSION_GRID_MOVE_COMMANDS.left, 'down, up', 'down, up']);
	});

	test('does not open after a chord remapped to the arrow of another direction', () => {
		const grid = createGrid();
		grid.left.focus();

		// Move Session Right, remapped to Ctrl/Cmd+K Left.
		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right, keys.left);
		const otherDirection = grid.press(grid.left, keys.left);
		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.left, keys.left);
		const sameDirection = grid.press(grid.left, keys.left);

		assert.deepStrictEqual({ otherDirection, sameDirection }, { otherDirection: 'down, up', sameDirection: SESSION_GRID_MOVE_COMMANDS.left });
	});

	test('a run of a repeat key that completes after the window ended, such as by a click, does not open it again', () => {
		const grid = createGrid();
		grid.left.focus();

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		const completeRuns = grid.deferRuns();
		grid.press(grid.left, keys.left);
		grid.left.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		completeRuns();
		const afterClick = grid.press(grid.left, keys.left);

		assert.strictEqual(afterClick, 'down, up');
	});

	test('the run of a repeat key never opens a window, even when it completes after an ordinary press of that key', () => {
		const grid = createGrid();
		grid.left.focus();

		grid.runFromKeys(SESSION_GRID_MOVE_COMMANDS.right);
		const completeRuns = grid.deferRuns();
		grid.press(grid.left, keys.left);
		grid.left.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		const ordinary = grid.press(grid.left, keys.left);
		completeRuns();
		const afterCompletion = grid.press(grid.left, keys.left);

		assert.deepStrictEqual([ordinary, afterCompletion], ['down, up', 'down, up']);
	});
});
