/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILinuxKeyboardLayoutInfo, ILinuxKeyboardMapping } from '../../../../../platform/keyboardLayout/common/keyboardLayout.js';
import { IKeyboardLayoutData } from '../../../../../platform/keyboardLayout/common/keyboardLayoutService.js';
import { findKeyboardLayoutOfKeyPress, IKeyPress } from '../../common/keyboardLayoutOfKeyPress.js';
import { readRawMapping } from './keyboardMapperTestUtils.js';

suite('findKeyboardLayoutOfKeyPress', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('switches only to the one layout that produces the character', async () => {
		const [us, ru, uk] = await Promise.all(['linux_en_us', 'linux_ru', 'linux_en_uk'].map(file => readRawMapping<ILinuxKeyboardMapping>(file)));
		const layout = (name: string, keyboardMapping: ILinuxKeyboardMapping): IKeyboardLayoutData => ({
			keyboardLayoutInfo: { model: 'pc105', group: 0, layout: name, variant: '', options: '', rules: 'evdev' },
			keyboardMapping
		});
		const find = (current: ILinuxKeyboardMapping, layouts: IKeyboardLayoutData[], code: string, key: string, options?: Partial<IKeyPress>) => {
			const found = findKeyboardLayoutOfKeyPress(current, layouts, { code, key, ctrlKey: false, shiftKey: false, altGraphKey: false, isComposing: false, ...options });
			return (found?.keyboardLayoutInfo as ILinuxKeyboardLayoutInfo | undefined)?.layout ?? 'keep';
		};
		const usRu = [layout('us', us), layout('ru', ru)];
		const ua: ILinuxKeyboardMapping = {
			Slash: { value: '.', withShift: ',', withAltGr: '/', withShiftAltGr: '…' },
			Backquote: { value: '\'', withShift: 'ʼ', withAltGr: '\u0301', withShiftAltGr: '~' }
		};
		const usUa = [layout('us', us), layout('ua', ua)];

		assert.deepStrictEqual({
			'ua, Ctrl+/ without AltGr': find(ua, usUa, 'Slash', '/', { ctrlKey: true }),
			'ua, AltGr+Slash': find(ua, usUa, 'Slash', '/', { altGraphKey: true }),
			'Slash can also come from Level5': find({ Slash: { ...ua.Slash, withLevel5: '/' } }, usUa, 'Slash', '/'),
			'ua, Ctrl+Backquote produces NUL': find(ua, usUa, 'Backquote', 'Unidentified', { ctrlKey: true }),
			'ua, Ctrl+Backquote with another possible NUL': find(ua, [...usUa, layout('other', { Backquote: { ...us.Backquote, value: '@' } })], 'Backquote', 'Unidentified', { ctrlKey: true }),
			'ua, unidentified Backquote without Ctrl': find(ua, usUa, 'Backquote', 'Unidentified'),
			'ua, Ctrl+Shift+Backquote': find(ua, usUa, 'Backquote', 'Unidentified', { ctrlKey: true, shiftKey: true }),
			'ru, Ctrl+Backquote can fall back to US': find(ru, usRu, 'Backquote', 'Unidentified', { ctrlKey: true }),
			'ru, Slash types /': find(ru, usRu, 'Slash', '/'),
			'ru, Slash types .': find(ru, usRu, 'Slash', '.'),
			'ru, KeyA types a': find(ru, usRu, 'KeyA', 'a'),
			'ru, KeyA types A (Shift or Caps Lock)': find(ru, usRu, 'KeyA', 'A'),
			'ru, Space types a space': find(ru, usRu, 'Space', ' '),
			'ru, Enter': find(ru, usRu, 'Enter', 'Enter'),
			'ru, a dead key': find(ru, usRu, 'Quote', 'Dead'),
			'ru, KeyA types a while composing': find(ru, usRu, 'KeyA', 'a', { isComposing: true }),
			'ru, KeyA types a with AltGr': find(ru, usRu, 'KeyA', 'a', { altGraphKey: true }),
			'ru, KeyA types a character of no layout': find(ru, usRu, 'KeyA', 'ß'),
			'us, KeyQ types й': find(us, usRu, 'KeyQ', 'й'),
			'ru, us and uk, KeyA types a': find(ru, [layout('us', us), layout('uk', uk)], 'KeyA', 'a'),
			'ru, us and uk, Digit3 types £': find(ru, [layout('us', us), layout('uk', uk)], 'Digit3', '£'),
			'ru, us twice, KeyA types a': find(ru, [layout('us', us), layout('us', us)], 'KeyA', 'a'),
		}, {
			'ua, Ctrl+/ without AltGr': 'us',
			'ua, AltGr+Slash': 'keep',
			'Slash can also come from Level5': 'keep',
			'ua, Ctrl+Backquote produces NUL': 'us',
			'ua, Ctrl+Backquote with another possible NUL': 'keep',
			'ua, unidentified Backquote without Ctrl': 'keep',
			'ua, Ctrl+Shift+Backquote': 'keep',
			'ru, Ctrl+Backquote can fall back to US': 'keep',
			'ru, Slash types /': 'us',
			'ru, Slash types .': 'keep',
			'ru, KeyA types a': 'us',
			'ru, KeyA types A (Shift or Caps Lock)': 'us',
			'ru, Space types a space': 'keep',
			'ru, Enter': 'keep',
			'ru, a dead key': 'keep',
			'ru, KeyA types a while composing': 'keep',
			'ru, KeyA types a with AltGr': 'keep',
			'ru, KeyA types a character of no layout': 'keep',
			'us, KeyQ types й': 'ru',
			'ru, us and uk, KeyA types a': 'keep',
			'ru, us and uk, Digit3 types £': 'uk',
			'ru, us twice, KeyA types a': 'us',
		});
	});
});
