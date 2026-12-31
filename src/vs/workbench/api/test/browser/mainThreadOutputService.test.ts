/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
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
		const lookups: string[] = [];
		const service = store.add(new MainThreadOutputService(
			SingleProxyRPCProtocol(upcastPartial<ExtHostOutputServiceShape>({ $setVisibleChannel() { } })),
			new class extends mock<IOutputService>() {
				override readonly onActiveOutputChannel = Event.None;
				override getChannel(id: string) {
					lookups.push(id);
					return registry.getChannel(id) && upcastPartial<IOutputChannel>({ dispose: () => registry.removeChannel(id) });
				}
			},
			new class extends mock<IViewsService>() {
				override readonly onDidChangeViewVisibility = Event.None;
				override isViewVisible() { return false; }
			},
			new TestConfigurationService(),
			new class extends mock<IStatusbarService>() { },
		));
		const first = await service.$register('first', URI.file('/first'), undefined, 'test.extension');
		const second = await service.$register('second', URI.file('/second'), undefined, 'test.extension');
		const log = 'test.extension.log'; // log output channels do not come from $register
		registry.registerChannel({ id: log, label: log, log: true });

		await service.$dispose(first);
		await service.$dispose(log);
		assert.deepStrictEqual([first, second, log].map(id => !!registry.getChannel(id)), [false, true, false]);

		lookups.length = 0;
		service.dispose();
		assert.deepStrictEqual({ lookups, second: registry.getChannel(second) }, { lookups: [second], second: undefined });
	});
});
