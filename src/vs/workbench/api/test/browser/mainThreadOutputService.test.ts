/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions, IOutputChannel, IOutputChannelRegistry, IOutputService } from '../../../services/output/common/output.js';
import { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { MainThreadOutputService } from '../../browser/mainThreadOutputService.js';
import { ExtHostOutputServiceShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadOutputService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases an output channel when it is disposed', async () => {
		const registry = Registry.as<IOutputChannelRegistry>(Extensions.OutputChannels);
		const disposed: string[] = [];
		const service = store.add(new MainThreadOutputService(
			SingleProxyRPCProtocol(upcastPartial<ExtHostOutputServiceShape>({ $setVisibleChannel() { } })),
			new class extends mock<IOutputService>() {
				override readonly onActiveOutputChannel = Event.None;
				override getChannel(id: string) {
					return upcastPartial<IOutputChannel>({ id, dispose: () => disposed.push(id) });
				}
			},
			new class extends mock<IViewsService>() {
				override readonly onDidChangeViewVisibility = Event.None;
				override isViewVisible() { return false; }
			},
			new TestConfigurationService(),
			new class extends mock<IStatusbarService>() { },
		));
		const register = async (label: string) => {
			const id = await service.$register(label, URI.file(`/${label}`), undefined, 'test.extension');
			store.add(toDisposable(() => registry.removeChannel(id)));
			return id;
		};
		const first = await register('first');
		const second = await register('second');

		await service.$dispose(first);
		assert.deepStrictEqual(disposed, [first]);

		service.dispose();
		assert.deepStrictEqual(disposed, [first, second]);
	});
});
