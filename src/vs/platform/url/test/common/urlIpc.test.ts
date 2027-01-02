/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { Client, IClientRouter, IConnectionHub } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { URLHandlerRouter } from '../../common/urlIpc.js';

suite('URLHandlerRouter', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function createConnection(ctx: string): IConnectionHub<string>['connections'][number] {
		return { ctx } as unknown as IConnectionHub<string>['connections'][number];
	}

	function createHub(connections: IConnectionHub<string>['connections']): IConnectionHub<string> {
		return {
			connections,
			onDidAddConnection: Event.None,
			onDidRemoveConnection: Event.None,
		};
	}

	function createRouter(fallbackConnection: Client<string>): URLHandlerRouter {
		const next: IClientRouter<string> = {
			routeCall: async () => fallbackConnection,
			routeEvent: async () => fallbackConnection,
		};
		return new URLHandlerRouter(next, new NullLogService());
	}

	test('routes windowId=1 to exact window:1 instead of prefix-matching window:16', async () => {
		const window16 = createConnection('window:16');
		const window1 = createConnection('window:1');
		const fallback = createConnection('window:99');
		const hub = createHub([window16, window1]);
		const router = createRouter(fallback);

		const routed = await router.routeCall(hub, 'handleURL', [URI.parse('vscode://publisher.ext/open?windowId=1').toJSON()]);
		assert.strictEqual(routed, window1);
	});

	test('falls back to next router when exact windowId connection is absent', async () => {
		const window16 = createConnection('window:16');
		const fallback = createConnection('window:99');
		const hub = createHub([window16]);
		const router = createRouter(fallback);

		const routed = await router.routeCall(hub, 'handleURL', [URI.parse('vscode://publisher.ext/open?windowId=1').toJSON()]);
		assert.strictEqual(routed, fallback);
	});

	test('ignores malformed or non-exact windowId query parameters', async () => {
		const window1 = createConnection('window:1');
		const fallback = createConnection('window:99');
		const hub = createHub([window1]);
		const router = createRouter(fallback);

		const withSuffix = await router.routeCall(hub, 'handleURL', [URI.parse('vscode://publisher.ext/open?windowId=1abc').toJSON()]);
		assert.strictEqual(withSuffix, fallback);

		const withPrefix = await router.routeCall(hub, 'handleURL', [URI.parse('vscode://publisher.ext/open?foo-windowId=1').toJSON()]);
		assert.strictEqual(withPrefix, fallback);

		const secondParam = await router.routeCall(hub, 'handleURL', [URI.parse('vscode://publisher.ext/open?foo=bar&windowId=1&baz=qux').toJSON()]);
		assert.strictEqual(secondParam, window1);
	});
});
