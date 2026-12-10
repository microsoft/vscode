/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IRectangle } from '../../window/common/window.js';
import { IWindowStack, IWindowStackEntry } from '../../window/common/windowStacks.js';

/**
 * Where a window stack shows on screen. Every window of a stack takes it when it shows.
 */
export interface IWindowStackFrame {
	/** The bounds of the stack while it is neither maximized nor in full screen. */
	readonly bounds: IRectangle;
	readonly maximized: boolean;
	readonly fullScreen: boolean;
}

/**
 * What {@link WindowStacks} needs of the windows it stacks.
 */
export interface IWindowStacksHost<W> {
	getFrame(window: W): IWindowStackFrame;

	/** Shows the window, in the frame if there is one, in front of the other windows, and focuses it if asked to. */
	show(window: W, frame: IWindowStackFrame | undefined, focus: boolean): void;

	/** Hides the window without closing it. */
	hide(window: W): void;

	describe(window: W): Omit<IWindowStackEntry, 'windowId' | 'active'>;
}

interface IStack<W> {
	readonly id: number;

	/** In the order of the bar. */
	readonly windows: W[];

	/** Most recently shown first, which decides what shows when the shown window leaves. */
	readonly recent: W[];

	active: W | undefined;

	/** The frame of {@link active} as it closes, for the window that shows after it. */
	closingFrame: IWindowStackFrame | undefined;
}

/**
 * How far a window that leaves a stack moves from it, so that both show.
 */
const DETACH_OFFSET = 30;

/**
 * Window stacks: groups of windows that share one window on screen, in which only one of them shows at a time. The other
 * windows of a stack are hidden but stay loaded, so switching between them is instant and keeps their state.
 */
export class WindowStacks<W extends { readonly id: number }> extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly stacks = new Map<number /* window ID */, IStack<W>>();
	private lastStackId = 0;

	constructor(private readonly host: IWindowStacksHost<W>) {
		super();
	}

	isStacked(window: W): boolean {
		return this.stacks.has(window.id);
	}

	/**
	 * Whether the window is in a stack that shows another of its windows.
	 */
	isHidden(window: W): boolean {
		const stack = this.stacks.get(window.id);

		return !!stack && stack.active !== window;
	}

	/**
	 * The frame for a window that opens into the stack of {@link target}, see {@link add}.
	 */
	getFrameForNewWindow(target: W | undefined): IWindowStackFrame | undefined {
		const active = target ? this.stacks.get(target.id)?.active : undefined;

		return active ? this.host.getFrame(active) : undefined;
	}

	/**
	 * Adds a window that just opened, in the frame of {@link getFrameForNewWindow}, to the stack of {@link target}, or to a
	 * new stack, and makes it the window that shows.
	 */
	add(window: W, target: W | undefined): void {
		if (this.stacks.has(window.id)) {
			return;
		}

		let stack = target && target !== window ? this.stacks.get(target.id) : undefined;
		if (!stack) {
			stack = this.createStack();
		}

		stack.windows.push(window);
		this.stacks.set(window.id, stack);

		this.activate(stack, window, false /* it already shows in the frame of the stack */, false);

		this._onDidChange.fire();
	}

	/**
	 * Shows the window in its stack in place of the window that shows. Returns whether it did, which it does not when the
	 * window is not in a stack or already shows.
	 */
	reveal(window: W, focus = false): boolean {
		const stack = this.stacks.get(window.id);
		if (!stack || stack.active === window) {
			return false;
		}

		this.activate(stack, window, true, focus);
		this._onDidChange.fire();

		return true;
	}

	/**
	 * Gives the window a stack, and a window on screen, of its own, beside its stack or at {@link position}.
	 */
	moveToNewStack(window: W, position?: { readonly x: number; readonly y: number }): void {
		const stack = this.stacks.get(window.id);
		if (!stack || stack.windows.length === 1) {
			return;
		}

		const frame = this.host.getFrame(stack.active ?? window);
		this.detach(stack, window, frame);

		const newStack = this.createStack();
		newStack.windows.push(window);
		this.stacks.set(window.id, newStack);
		newStack.active = window;
		newStack.recent.push(window);

		this.host.show(window, {
			bounds: {
				x: position?.x ?? frame.bounds.x + DETACH_OFFSET,
				y: position?.y ?? frame.bounds.y + DETACH_OFFSET,
				width: frame.bounds.width,
				height: frame.bounds.height
			},
			maximized: false,
			fullScreen: false
		}, true);

		this._onDidChange.fire();
	}

	/**
	 * Moves the window into the stack of {@link target}, before the window of the bar at {@link index} or else last, and
	 * shows it there. In its own stack, this only moves it in the bar.
	 */
	moveToStack(window: W, target: W, index?: number): void {
		const targetStack = this.stacks.get(target.id);
		if (!targetStack) {
			return;
		}

		const stack = this.stacks.get(window.id);
		if (stack === targetStack) {
			targetStack.windows.splice(targetStack.windows.indexOf(window), 1);
			this.insert(targetStack, window, index);
			this._onDidChange.fire();
			return;
		}

		if (stack) {
			this.detach(stack, window, this.host.getFrame(stack.active ?? window));
		}

		this.insert(targetStack, window, index);
		this.stacks.set(window.id, targetStack);
		this.activate(targetStack, window, true, true);

		this._onDidChange.fire();
	}

	/**
	 * Remembers where the window is when it starts to close, for the window that shows in its place once it closed.
	 */
	willClose(window: W): void {
		const stack = this.stacks.get(window.id);
		if (stack?.active === window) {
			stack.closingFrame = this.host.getFrame(window);
		}
	}

	/**
	 * Removes a window that closed, and shows the window of its stack that showed last before it, unless the application
	 * quits.
	 */
	remove(window: W, showNext: boolean): void {
		const stack = this.stacks.get(window.id);
		if (!stack) {
			return;
		}

		this.stacks.delete(window.id);
		stack.windows.splice(stack.windows.indexOf(window), 1);
		stack.recent.splice(stack.recent.indexOf(window), 1);

		if (stack.active === window) {
			stack.active = undefined;

			const next = stack.recent[0];
			if (next && showNext) {
				this.activate(stack, next, true, true, stack.closingFrame);
			}
		}
		stack.closingFrame = undefined;

		this._onDidChange.fire();
	}

	/**
	 * Puts all windows into one stack, showing {@link active}, as when stacking is turned on.
	 */
	stackAll(windows: readonly W[], active: W): void {
		const stack = this.stacks.get(active.id) ?? this.createStack();
		for (const window of [active, ...windows.filter(window => window !== active)]) {
			const current = this.stacks.get(window.id);
			if (current === stack) {
				continue;
			}

			if (current) {
				this.detach(current, window, this.host.getFrame(current.active ?? window));
			}

			stack.windows.push(window);
			this.stacks.set(window.id, stack);
		}

		if (stack.active !== active) {
			this.activate(stack, active, true, false);
		}

		for (const window of stack.windows) {
			if (window !== active) {
				if (!stack.recent.includes(window)) {
					stack.recent.push(window);
				}
				this.host.hide(window);
			}
		}

		this._onDidChange.fire();
	}

	/**
	 * Shows every window on its own again, each a little apart from the last, as when stacking is turned off.
	 */
	unstackAll(): void {
		const stacks = new Set(this.stacks.values());
		this.stacks.clear();

		for (const stack of stacks) {
			const frame = stack.active ? this.host.getFrame(stack.active) : undefined;
			let offset = 0;
			for (const window of stack.windows) {
				if (window === stack.active) {
					continue;
				}

				offset += DETACH_OFFSET;
				this.host.show(window, frame ? {
					bounds: { ...frame.bounds, x: frame.bounds.x + offset, y: frame.bounds.y + offset },
					maximized: false,
					fullScreen: false
				} : undefined, false);
			}
		}

		this._onDidChange.fire();
	}

	/**
	 * The stack of the window as its bar shows it, with {@link agents}, the Agents window, wherever it is.
	 */
	getStack(window: W, agents: W | undefined): IWindowStack | undefined {
		const stack = this.stacks.get(window.id);
		if (!stack) {
			return undefined;
		}

		const toEntry = (window: W): IWindowStackEntry => ({ ...this.host.describe(window), windowId: window.id, active: this.stacks.get(window.id)?.active === window });

		return {
			windows: stack.windows.filter(window => window !== agents).map(toEntry),
			agents: agents ? { ...toEntry(agents), inStack: this.stacks.get(agents.id) === stack } : undefined
		};
	}

	private createStack(): IStack<W> {
		return { id: ++this.lastStackId, windows: [], recent: [], active: undefined, closingFrame: undefined };
	}

	private activate(stack: IStack<W>, window: W, show: boolean, focus: boolean, frame?: IWindowStackFrame): void {
		const previous = stack.active;
		const showFrame = frame ?? (previous && previous !== window ? this.host.getFrame(previous) : undefined);

		// The window is the one the stack shows before it shows, whose focus can reveal it again
		stack.active = window;
		const index = stack.recent.indexOf(window);
		if (index >= 0) {
			stack.recent.splice(index, 1);
		}
		stack.recent.unshift(window);

		if (show) {
			this.host.show(window, showFrame, focus);
		}

		if (previous && previous !== window) {
			this.host.hide(previous);
		}
	}

	/**
	 * Takes the window out of its stack, showing the window that showed before it in {@link frame} if it showed.
	 */
	private detach(stack: IStack<W>, window: W, frame: IWindowStackFrame): void {
		this.stacks.delete(window.id);
		stack.windows.splice(stack.windows.indexOf(window), 1);
		stack.recent.splice(stack.recent.indexOf(window), 1);

		if (stack.active === window) {
			stack.active = undefined;

			const next = stack.recent[0];
			if (next) {
				this.activate(stack, next, true, false, frame);
			}
		}
	}

	/**
	 * Inserts the window before the window of the bar at {@link index}, which leaves out the Agents window.
	 */
	private insert(stack: IStack<W>, window: W, index: number | undefined): void {
		const before = index === undefined ? undefined : stack.windows.filter(window => this.host.describe(window).kind !== 'agents')[index];
		if (before) {
			stack.windows.splice(stack.windows.indexOf(before), 0, window);
		} else {
			stack.windows.push(window);
		}
	}
}
