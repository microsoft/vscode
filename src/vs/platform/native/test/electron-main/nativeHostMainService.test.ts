/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAuxiliaryWindow } from '../../../auxiliaryWindow/electron-main/auxiliaryWindow.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IGPUProcessMainService } from '../../../gpu/electron-main/gpuProcessMainService.js';
import { SyncDescriptor } from '../../../instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { IThemeMainService } from '../../../theme/electron-main/themeMainService.js';
import { ICodeWindow } from '../../../window/electron-main/window.js';
import { IWindowsMainService } from '../../../windows/electron-main/windows.js';
import { FocusMode } from '../../common/native.js';
import { NativeHostMainService } from '../../electron-main/nativeHostMainService.js';

suite('NativeHostMainService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('acknowledges main and auxiliary windows and ignores only delayed attention for the same key', async () => {
		const events: string[] = [];
		const main = upcastPartial<ICodeWindow>({
			clearWindowAttention: keys => events.push(`main: ${keys.join()}`),
			focus: options => events.push(`notify: ${options?.notifyKey}`),
		});
		const auxiliary = upcastPartial<IAuxiliaryWindow>({
			clearWindowAttention: keys => events.push(`auxiliary: ${keys.join()}`),
		});
		const services = store.add(new TestInstantiationService());
		services.stub(IWindowsMainService, { getWindows: () => [main], getWindowById: () => main, onDidDestroyWindow: Event.None });
		services.stub(IAuxiliaryWindowsMainService, { getWindows: () => [auxiliary] });
		services.stub(ILifecycleMainService, { onWillLoadWindow: Event.None });
		services.stub(IGPUProcessMainService, { onDidUpdateFeatureStatus: Event.None });
		services.stub(IThemeMainService, { onDidChangeColorScheme: Event.None });
		const host = store.add(services.createInstance<NativeHostMainService>(new SyncDescriptor(NativeHostMainService)));
		const before = Date.now() - 1000;
		await host.clearWindowAttention(1, ['shared']);
		await host.focusWindow(1, { mode: FocusMode.Notify, notifyKey: 'shared', notifyTimestamp: before });
		await host.focusWindow(1, { mode: FocusMode.Notify, notifyKey: 'other', notifyTimestamp: before });
		await host.focusWindow(1, { mode: FocusMode.Notify, notifyKey: 'shared', notifyTimestamp: Date.now() });
		assert.deepStrictEqual(events, ['main: shared', 'auxiliary: shared', 'notify: other', 'notify: shared']);
	});
});
