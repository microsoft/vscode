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
 * Returns the unique layout that could have produced the key press, or `undefined` to keep the current layout.
 * Check both unshifted and shifted values to account for Caps Lock, but not AltGr values without AltGr.
 */
export function findKeyboardLayoutOfKeyPress(current: ILinuxKeyboardMapping, layouts: readonly IKeyboardLayoutData[], keyPress: IKeyPress): IKeyboardLayoutData | undefined {
	if (keyPress.isComposing || keyPress.altGraphKey || [...keyPress.key].length !== 1) {
		// An IME, a dead key or a key without a character.
		return undefined;
	}
	const currentKey = current[keyPress.code];
	if (!currentKey || currentKey.value === keyPress.key || currentKey.withShift === keyPress.key || currentKey.withLevel5 === keyPress.key) {
		return undefined;
	}

	let candidate: IKeyboardLayoutData | undefined;
	for (const layout of layouts) {
		const mapping: ILinuxKeyboardMapping = layout.keyboardMapping;
		const key = mapping[keyPress.code];
		if (key && (key.value === keyPress.key || key.withShift === keyPress.key)) {
			if (candidate && !macLinuxKeyboardMappingEquals(mapping, candidate.keyboardMapping)) {
				return undefined;
			}
			candidate ??= layout;
		} else if (key?.withLevel5 === keyPress.key) {
			// Level5 has no event flag, so a Level5-only match can rule out a switch but cannot select a layout.
			return undefined;
		}
	}
	return candidate;
}
