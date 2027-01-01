/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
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
			upcastPartial<IOutputService>({
				onActiveOutputChannel: Event.None,
				getChannel: id => upcastPartial<IOutputChannel>({ dispose: () => registry.removeChannel(id) }),
			}),
			upcastPartial<IViewsService>({ onDidChangeViewVisibility: Event.None, isViewVisible: () => false }),
			new TestConfigurationService(),
			upcastPartial<IStatusbarService>({}),
			loggerService,
		));
		const file = URI.file('/output_logging_20260101T000000/1-Test.log');
		loggerService.registerLogger({ id: 'other', resource: URI.file('/other.log') });
		loggerService.registerLogger({ id: 'test', resource: file });
		await service.$register('Test', file, undefined, 'test.extension');

		service.dispose();

		assert.deepStrictEqual(Array.from(loggerService.getRegisteredLoggers(), logger => logger.id), ['other']);
	});
});
