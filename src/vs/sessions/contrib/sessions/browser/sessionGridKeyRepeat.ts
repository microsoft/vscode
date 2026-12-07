/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableGenericMouseDownListener, addDisposableListener, EventHelper, EventType, getActiveWindow, getWindowId, isAncestor, isHTMLElement, onDidRegisterWindow } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingsRegistry } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { SESSION_GRID_DOCK_COMMANDS, SESSION_GRID_FOCUS_COMMANDS, SESSION_GRID_MOVE_COMMANDS } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IWorkbenchLayoutService, Parts } from '../../../../workbench/services/layout/browser/layoutService.js';

/** An operation of the session grid whose key repeats it: Focus, Move or Dock Session. */
export type SessionGridKeyOperation = 'focus' | 'move' | 'dock';

/** How long, in milliseconds, the key of an operation repeats it after its keys run it; tmux's `repeat-time` defaults to 500. */
export const SESSION_GRID_KEY_REPEAT_TIMEOUT = 1000;

/** The modifiers of the arrow key that runs each operation after Ctrl/Cmd+K, and alone repeats it. */
export const SESSION_GRID_KEY_MODIFIERS: Readonly<Record<SessionGridKeyOperation, number>> = { focus: KeyMod.CtrlCmd, move: 0, dock: KeyMod.Shift };

/** The argument the keys of the operations pass, which tells their runs from runs of the Command Palette or a menu. */
export const SESSION_GRID_KEY_ARGS = { keyRepeat: true } as const;

function isSessionGridKeyArgs(arg: unknown): boolean {
	return typeof arg === 'object' && arg !== null && (arg as Partial<typeof SESSION_GRID_KEY_ARGS>).keyRepeat === true;
}

const operationCommands: Readonly<Record<SessionGridKeyOperation, Readonly<Record<'left' | 'right' | 'up' | 'down', string>>>> = { focus: SESSION_GRID_FOCUS_COMMANDS, move: SESSION_GRID_MOVE_COMMANDS, dock: SESSION_GRID_DOCK_COMMANDS };
const operations = new Map<string, SessionGridKeyOperation>((Object.keys(operationCommands) as SessionGridKeyOperation[]).flatMap(operation => Object.values(operationCommands[operation]).map(id => [id, operation] as const)));
const arrowDirections = new Map<KeyCode, 'left' | 'right' | 'up' | 'down'>([[KeyCode.LeftArrow, 'left'], [KeyCode.RightArrow, 'right'], [KeyCode.UpArrow, 'up'], [KeyCode.DownArrow, 'down']]);
const modifierKeys = [KeyCode.Ctrl, KeyCode.Shift, KeyCode.Alt, KeyCode.Meta];
/** How long after its key a run of a command still counts as that key's, as one that first activates extensions does. */
const KEY_RUN_DELAY = 1000;

/** The direction of `event` when it is the repeat key of `operation`: an arrow key with exactly the operation's modifiers. */
function getRepeatDirection(event: StandardKeyboardEvent, operation: SessionGridKeyOperation): 'left' | 'right' | 'up' | 'down' | undefined {
	const direction = arrowDirections.get(event.keyCode);
	return direction && event.equals(SESSION_GRID_KEY_MODIFIERS[operation] | event.keyCode) ? direction : undefined;
}

/**
 * After the keys of Focus, Move or Dock Session run it, such as Ctrl/Cmd+K Right, opens a repeat window, like tmux's
 * repeatable keys: for {@link SESSION_GRID_KEY_REPEAT_TIMEOUT}, which each repeat restarts, the arrow key of the operation,
 * with its modifiers and in any direction, repeats it while focus is in the session grid and the keys of the operation
 * apply. The window takes that key and its release in the capture phase, before any element, such as a chat tab, or the
 * keybinding service sees them. Any other key, a mouse down, or focus leaving the session grid or the window ends the
 * window, and that key does what it does otherwise.
 */
export class SessionGridKeyRepeatContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionGridKeyRepeat';

	private readonly repeatWindow = this._register(new MutableDisposable<DisposableStore>());
	/** The last key pressed, which tells whether a run of the commands with the argument came from the repeat key of the operation. */
	private lastKeyDown: { readonly event: StandardKeyboardEvent; readonly time: number } | undefined;
	/** The physical keys, by `KeyboardEvent.code`, whose presses the window took and whose releases it takes too. */
	private readonly takenKeys = new Set<string>();

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IHostService private readonly hostService: IHostService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		// Registered before the listeners of any repeat window, which therefore see a key after these.
		this._register(Event.runAndSubscribe(onDidRegisterWindow, ({ window, disposables }) => {
			disposables.add(addDisposableListener(window, EventType.KEY_DOWN, e => {
				if (!e.repeat) {
					// A new press of a key whose release the window missed.
					this.takenKeys.delete(e.code);
				}
				this.lastKeyDown = { event: new StandardKeyboardEvent(e), time: Date.now() };
			}, true));
			disposables.add(addDisposableListener(window, EventType.KEY_UP, e => {
				if (this.takenKeys.delete(e.code)) {
					EventHelper.stop(e, true);
				}
			}, true));
			disposables.add(addDisposableListener(window, EventType.BLUR, () => this.takenKeys.clear()));
		}, { window: mainWindow, disposables: this._store }));
		this._register(hostService.onDidChangeActiveWindow(() => this.takenKeys.clear()));

		// Only the keys of the operations pass the argument, unlike the repeats, which therefore never open a window.
		this._register(commandService.onDidExecuteCommand(({ commandId, args }) => {
			const operation = operations.get(commandId);
			const lastKeyDown = this.lastKeyDown;
			const direction = operation && lastKeyDown && Date.now() - lastKeyDown.time < KEY_RUN_DELAY ? getRepeatDirection(lastKeyDown.event, operation) : undefined;
			// Not after another key, such as a chord a user remapped in the Keyboard Shortcuts editor, which keeps the argument.
			if (operation && direction && operationCommands[operation][direction] === commandId && args.some(isSessionGridKeyArgs)) {
				this.lastKeyDown = undefined;
				this.open(operation);
			}
		}));
	}

	private open(operation: SessionGridKeyOperation): void {
		const store = new DisposableStore();
		this.repeatWindow.value = store;
		const close = (reason: string) => {
			this.logService.trace(`[SessionGridKeyRepeat] the repeat window of ${operation} ended: ${reason}`);
			// Forgets the keys pressed so far, which a run that completes only now could otherwise match.
			this.lastKeyDown = undefined;
			this.repeatWindow.clear();
		};
		const targetWindow = getActiveWindow();
		// By the DOM rather than the focus of the grid, which a pane that moves or docks loses for a moment.
		const isInGrid = (target: EventTarget | null) => isAncestor(target as Node | null, this.layoutService.getContainer(targetWindow, Parts.SESSIONS_PART) ?? null);
		const modifiers = SESSION_GRID_KEY_MODIFIERS[operation];

		store.add(disposableTimeout(() => close('timeout'), SESSION_GRID_KEY_REPEAT_TIMEOUT));
		store.add(addDisposableListener(targetWindow, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			const direction = getRepeatDirection(event, operation);
			if (direction && !e.isComposing && isInGrid(e.target)) {
				const commandId = operationCommands[operation][direction];
				if (!this.keysApply(commandId, e.target)) {
					close('the keys of the operation no longer apply');
					return;
				}
				EventHelper.stop(e, true);
				this.takenKeys.add(e.code);
				this.open(operation);
				this.commandService.executeCommand(commandId).catch(onUnexpectedError);
			} else if (!modifierKeys.includes(event.keyCode) || !event.equals(modifiers) || e.isComposing) {
				// Only the modifiers of the repeat key alone, such as Shift before Shift+Left, keep the window.
				close('another key');
			}
		}, true));
		store.add(addDisposableListener(targetWindow, EventType.FOCUS_IN, e => {
			if (!isInGrid(e.target)) {
				close('focus left the session grid');
			}
		}, true));
		store.add(addDisposableGenericMouseDownListener(targetWindow, () => close('mouse down'), true));
		store.add(addDisposableListener(targetWindow, EventType.BLUR, () => close('window blur')));
		store.add(this.hostService.onDidChangeActiveWindow(windowId => {
			if (windowId !== getWindowId(targetWindow)) {
				close('another window became active');
			}
		}));
	}

	/** Whether the keys of `commandId` apply where `target` is, by the conditions of its keybinding that passes the argument, its precondition included. */
	private keysApply(commandId: string, target: EventTarget | null): boolean {
		const keybinding = KeybindingsRegistry.getDefaultKeybindings().find(item => item.command === commandId && isSessionGridKeyArgs(item.commandArgs));
		return !!keybinding && (!keybinding.when || keybinding.when.evaluate(this.contextKeyService.getContext(isHTMLElement(target) ? target : null)));
	}
}
