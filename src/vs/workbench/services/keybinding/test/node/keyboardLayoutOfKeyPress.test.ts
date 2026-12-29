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
			const found = findKeyboardLayoutOfKeyPress(current, layouts, { code, key, altGraphKey: false, isComposing: false, ...options });
			return (found?.keyboardLayoutInfo as ILinuxKeyboardLayoutInfo | undefined)?.layout ?? 'keep';
		};
		const usRu = [layout('us', us), layout('ru', ru)];
		const ua: ILinuxKeyboardMapping = {
			Slash: { value: '.', withShift: ',', withAltGr: '/', withShiftAltGr: '…' }
		};
		// Without a Level5 modifier, native-keymap repeats the unshifted value.
		const usUa = [layout('us', { ...us, Slash: { ...us.Slash, withLevel5: '/' } }), layout('ua', ua)];
		const level5 = layout('level5', {
			Slash: { value: 'j', withShift: 'J', withAltGr: ';', withShiftAltGr: ':', withLevel5: '/' }
		});
		const usVariant = layout('us-variant', { ...us, Slash: { ...us.Slash, withLevel5: 'x' } });

		assert.deepStrictEqual({
			'ua, Slash types / without AltGr': find(ua, usUa, 'Slash', '/'),
			'ua, AltGr+Slash': find(ua, usUa, 'Slash', '/', { altGraphKey: true }),
			'Slash can also come from Level5': find({ Slash: { ...ua.Slash, withLevel5: '/' } }, usUa, 'Slash', '/'),
			'ua, a third layout can type / with Level5': find(ua, [...usUa, level5], 'Slash', '/'),
			'ua, only Level5 can type /': find(ua, [layout('ua', ua), level5], 'Slash', '/'),
			'ua, two candidates differ only on Level5': find(ua, [...usUa, usVariant], 'Slash', '/'),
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
			'ua, Slash types / without AltGr': 'us',
			'ua, AltGr+Slash': 'keep',
			'Slash can also come from Level5': 'keep',
			'ua, a third layout can type / with Level5': 'keep',
			'ua, only Level5 can type /': 'keep',
			'ua, two candidates differ only on Level5': 'keep',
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
