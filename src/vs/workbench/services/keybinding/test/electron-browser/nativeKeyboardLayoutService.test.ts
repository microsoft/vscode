/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IKeyboardLayoutInfo } from '../../../../../platform/keyboardLayout/common/keyboardLayout.js';
import { IKeyboardLayoutData } from '../../../../../platform/keyboardLayout/common/keyboardLayoutService.js';
import { NativeKeyboardLayoutService } from '../../electron-browser/nativeKeyboardLayoutService.js';

suite('NativeKeyboardLayoutService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a later XKB metadata update is delivered even if the key mapping is unchanged', async () => {
		const layout = { model: 'pc105', group: 0, layout: 'us', variant: '', options: '', rules: 'evdev' };
		const initial: IKeyboardLayoutData = { keyboardLayoutInfo: layout, keyboardMapping: {} };
		const changes = store.add(new Emitter<IKeyboardLayoutData>());
		const channel = ProxyChannel.fromService({
			getKeyboardLayoutData: async () => initial,
			onDidChangeKeyboardLayout: changes.event,
		}, store.add(new DisposableStore()));
		const service = store.add(new NativeKeyboardLayoutService({
			_serviceBrand: undefined,
			getChannel: () => ({
				call: (command, arg) => channel.call(undefined, command, arg),
				listen: (event, arg) => channel.listen(undefined, event, arg),
			}),
			registerChannel: () => assert.fail('Unexpected channel registration'),
		}));
		await service.initialize();
		const observed: (IKeyboardLayoutInfo | null)[] = [];
		const updated = { ...layout, options: 'caps:escape' };
		const changed = Event.toPromise(service.onDidChangeKeyboardLayout);
		store.add(service.onDidChangeKeyboardLayout(() => observed.push(service.getCurrentKeyboardLayout())));
		changes.fire({ ...initial, keyboardLayoutInfo: { ...layout } });
		changes.fire({ ...initial, keyboardLayoutInfo: updated });
		await changed;
		assert.deepStrictEqual(observed, [updated]);
	});
});
