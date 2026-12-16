/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Whether the Agents window and editor windows share one window, a window stack, in which only one of them shows at a
 * time and a bar on the left switches between them.
 */
export const WINDOW_STACKS_SETTING = 'window.stackWindows';

/**
 * A window of a window stack, as its bar shows it.
 */
export interface IWindowStackEntry {
	readonly windowId: number;

	/** The Agents window always shows first in the bar, whether or not it is in the stack. */
	readonly kind: 'agents' | 'editor';

	/** The name of what the window shows, such as the name of its folder. */
	readonly label: string;

	/** Where what the window shows is, such as the path of its folder. */
	readonly description?: string;

	/** Whether this is the window the stack shows. */
	readonly active: boolean;
}

/**
 * The window stack of a window: the windows that share its window, in the order of its bar.
 */
export interface IWindowStack {
	/** The editor to return to after switching to the Agents layout, if it is still in this stack. */
	readonly editorLayoutWindowId?: number;

	/** The windows of the stack, without the Agents window, which {@link agents} describes. */
	readonly windows: readonly IWindowStackEntry[];

	/**
	 * The Agents window, when it is open. When it is not {@link inStack in this stack}, it is in the stack of another
	 * window, and selecting it in the bar moves it into this one.
	 */
	readonly agents: IWindowStackEntry & { readonly inStack: boolean } | undefined;
}
