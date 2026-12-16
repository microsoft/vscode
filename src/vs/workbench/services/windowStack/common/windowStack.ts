/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable } from '../../../../base/common/observable.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IPoint } from '../../../../platform/window/common/window.js';
import { IWindowStack } from '../../../../platform/window/common/windowStacks.js';

export const IWindowStackService = createDecorator<IWindowStackService>('windowStackService');
export const InWindowStackContext = new RawContextKey<boolean>('inWindowStack', false);
export const HasEditorLayoutContext = new RawContextKey<boolean>('hasEditorLayout', false);

/**
 * The window stack of this window, see `window.stackWindows`: the windows that share its window on screen, of which only
 * one shows at a time.
 */
export interface IWindowStackService {

	readonly _serviceBrand: undefined;

	/** The window stack of this window, `undefined` while it is in none. */
	readonly stack: IObservable<IWindowStack | undefined>;

	/** Shows the window of the stack in place of the window that shows. */
	reveal(windowId: number): Promise<void>;

	/** Shows the Agents window in this stack: moves it here from another stack, or opens it. */
	showAgents(): Promise<void>;

	/** Gives the window of the stack a window on screen of its own, beside the stack or at {@link position} on screen. */
	moveToNewWindow(windowId: number, position?: IPoint): Promise<void>;

	/** Moves a window, from this or another stack, before the window of the bar at {@link index}, and shows it. */
	moveHere(windowId: number, index?: number): Promise<void>;

	/** Closes the window of the stack, after showing it so that it can ask about unsaved changes. */
	close(windowId: number): Promise<void>;
}
