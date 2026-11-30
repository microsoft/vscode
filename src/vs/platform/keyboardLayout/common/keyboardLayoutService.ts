/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { IKeyboardLayoutInfo, IKeyboardMapping } from './keyboardLayout.js';

/**
 * The setting that controls whether the keyboard layout is read from the Wayland compositor on Linux.
 */
export const WAYLAND_KEYMAP_SETTING_ID = 'keyboard.waylandKeymap';

export interface IKeyboardLayoutData {
	keyboardLayoutInfo: IKeyboardLayoutInfo;
	keyboardMapping: IKeyboardMapping;
}

export interface INativeKeyboardLayoutService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeKeyboardLayout: Event<IKeyboardLayoutData>;
	getKeyboardLayoutData(): Promise<IKeyboardLayoutData>;
	/**
	 * Remembers the default value of the `keyboard.waylandKeymap` setting, which experiments assign.
	 * It applies at the next start, unless the user's settings have a value.
	 */
	setWaylandKeymapDefault(enabled: boolean): Promise<void>;
}
