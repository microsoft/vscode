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
import { NullLoggerService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions, IOutputChannel, IOutputChannelRegistry, IOutputService } from '../../../services/output/common/output.js';
import { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { MainThreadOutputService } from '../../browser/mainThreadOutputService.js';
import { ExtHostOutputServiceShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadOutputService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the loggers of output channels when the extension host is gone', async () => {
		const registry = Registry.as<IOutputChannelRegistry>(Extensions.OutputChannels);
		const loggerService = store.add(new NullLoggerService());
		const service = store.add(new MainThreadOutputService(
			SingleProxyRPCProtocol(upcastPartial<ExtHostOutputServiceShape>({ $setVisibleChannel() { } })),
			new class extends mock<IOutputService>() {
				override readonly onActiveOutputChannel = Event.None;
				override getChannel(id: string) {
					return upcastPartial<IOutputChannel>({ id, dispose: () => registry.removeChannel(id) });
				}
			},
			new class extends mock<IViewsService>() {
				override readonly onDidChangeViewVisibility = Event.None;
				override isViewVisible() { return false; }
			},
			new TestConfigurationService(),
			new class extends mock<IStatusbarService>() { },
			loggerService,
		));
		const other = URI.file('/other.log');
		const file = URI.file('/output_logging_20260101T000000/1-Test.log');
		loggerService.registerLogger({ id: 'other', resource: other });
		loggerService.registerLogger({ id: 'test', resource: file, hidden: true });
		await service.$register('Test', file, undefined, 'test.extension');
		assert.strictEqual([...loggerService.getRegisteredLoggers()].length, 2);

		service.dispose();

		assert.deepStrictEqual([...loggerService.getRegisteredLoggers()].map(({ id }) => id), ['other']);
	});
});
