/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILinuxKeyboardMapping, macLinuxKeyboardMappingEquals } from '../../../../platform/keyboardLayout/common/keyboardLayout.js';
import { IKeyboardLayoutData } from '../../../../platform/keyboardLayout/common/keyboardLayoutService.js';

/**
 * What a key press tells about the keyboard layout that produced it.
 */
export interface IKeyPress {
	/** The physical key, such as `Slash`. */
	readonly code: string;
	/** The character the key produced, or the name of a key that produces none, such as `Enter` or `Dead`. */
	readonly key: string;
	readonly altGraphKey: boolean;
	readonly isComposing: boolean;
}

/**
 * Returns the layout that produced `keyPress` when `current` can't have produced it, or `undefined` to keep `current`.
 *
 * `current` can't have produced it when none of its modifier combinations produces the character on that key.
 * Another layout must produce it with or without Shift, which also covers Caps Lock. Chromium reports the
 * character of the layout also while Ctrl is held. When several different layouts produce it, the key press
 * doesn't tell which one is active.
 */
export function findKeyboardLayoutOfKeyPress(current: ILinuxKeyboardMapping, layouts: readonly IKeyboardLayoutData[], keyPress: IKeyPress): IKeyboardLayoutData | undefined {
	if (keyPress.isComposing || keyPress.altGraphKey || [...keyPress.key].length !== 1) {
		// An IME, a dead key or a key without a character.
		return undefined;
	}
	const currentKey = current[keyPress.code];
	if (!currentKey || Object.values(currentKey).includes(keyPress.key)) {
		return undefined;
	}
	const candidates = layouts.filter(layout => {
		const key = (layout.keyboardMapping as ILinuxKeyboardMapping)[keyPress.code];
		return key && (key.value === keyPress.key || key.withShift === keyPress.key);
	});
	if (candidates.length === 0 || candidates.some(candidate => !macLinuxKeyboardMappingEquals(candidate.keyboardMapping as ILinuxKeyboardMapping, candidates[0].keyboardMapping as ILinuxKeyboardMapping))) {
		return undefined;
	}
	return candidates[0];
}
