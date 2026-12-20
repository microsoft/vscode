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
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly altGraphKey: boolean;
	readonly isComposing: boolean;
}

/**
 * Returns the unique layout that could have produced the key press, or `undefined` to keep the current layout.
 * Check both unshifted and shifted values to account for Caps Lock, but not AltGr values without AltGr.
 */
export function findKeyboardLayoutOfKeyPress(current: ILinuxKeyboardMapping, layouts: readonly IKeyboardLayoutData[], keyPress: IKeyPress): IKeyboardLayoutData | undefined {
	if (keyPress.isComposing || keyPress.altGraphKey) {
		return undefined;
	}
	const currentKey = current[keyPress.code];
	if (!currentKey) {
		return undefined;
	}

	// XKB converts Ctrl+` to NUL, which Chromium reports as Unidentified.
	const ctrlBackquote = keyPress.key === 'Unidentified' && keyPress.code === 'Backquote' && keyPress.ctrlKey && !keyPress.shiftKey;
	if (ctrlBackquote) {
		// Non-ASCII keys can fall back to another layout under Ctrl. Space, @ and 2 can also produce NUL.
		if (layouts.some(layout => {
			const value = layout.keyboardMapping[keyPress.code]?.value;
			return !value || !/^[!-~]$/.test(value) || value === '@' || value === '2';
		})) {
			return undefined;
		}
	} else if ([...keyPress.key].length !== 1) {
		return undefined;
	}

	const character = ctrlBackquote ? '`' : keyPress.key;
	if (currentKey.value === character || currentKey.withShift === character || currentKey.withLevel5 === character) {
		return undefined;
	}
	const candidates = layouts.filter(layout => {
		const key = (layout.keyboardMapping as ILinuxKeyboardMapping)[keyPress.code];
		return key && (key.value === character || (!ctrlBackquote && key.withShift === character));
	});
	if (candidates.length === 0 || candidates.some(candidate => !macLinuxKeyboardMappingEquals(candidate.keyboardMapping as ILinuxKeyboardMapping, candidates[0].keyboardMapping as ILinuxKeyboardMapping))) {
		return undefined;
	}
	return candidates[0];
}
