/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IActionPlatformRequest, IActionPlatformResponse } from '../../../../../platform/actionPlatformRequest/common/actionPlatformRequest.js';
import { ActionPlatformApiError } from '../../common/actionPlatform.js';
import { ActionPlatformNetworkError, ChannelActionPlatformTransport, sendActionPlatformRequest } from '../../common/actionPlatformHttp.js';

class FakeChannel implements IChannel {

	readonly calls: { command: string; arg: unknown }[] = [];

	constructor(private readonly respond: (request: IActionPlatformRequest, token: CancellationToken) => Promise<IActionPlatformResponse>) { }

	call<T>(command: string, arg?: unknown, token: CancellationToken = CancellationToken.None): Promise<T> {
		this.calls.push({ command, arg });

		return this.respond(arg as IActionPlatformRequest, token) as Promise<T>;
	}

	listen<T>(): Event<T> {
		return Event.None;
	}
}

suite('ActionPlatform main-process transport', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('sends the request through the channel and parses the body', async () => {
		const channel = new FakeChannel(async () => ({ status: 200, headers: {}, body: '{"ok":true}' }));
		const result = await sendActionPlatformRequest(new ChannelActionPlatformTransport(channel), 'https://cloud.example.io', '/api/v1/me', { accessToken: 'secret', organization: 'acme' }, CancellationToken.None);

		assert.deepStrictEqual({ result, calls: channel.calls }, {
			result: { ok: true },
			calls: [{
				command: 'request',
				arg: {
					method: 'GET',
					url: 'https://cloud.example.io/api/v1/me',
					headers: { 'Accept': 'application/json', 'x-action-platform-client': 'action-studio', 'Authorization': 'Bearer secret', 'X-Organization': 'acme' },
					body: undefined
				}
			}]
		});
	});

	test('maps non-2xx responses to ActionPlatformApiError', async () => {
		const channel = new FakeChannel(async () => ({ status: 401, headers: {}, body: '{"detail":"Not authenticated"}' }));

		await assert.rejects(
			sendActionPlatformRequest(new ChannelActionPlatformTransport(channel), 'https://cloud.example.io', 'api/v1/me', {}, CancellationToken.None),
			(err: unknown) => err instanceof ActionPlatformApiError && err.status === 401 && err.message === 'Not authenticated'
		);
	});

	test('keeps cancellation as cancellation', async () => {
		const cts = new CancellationTokenSource();
		const channel = new FakeChannel(async () => {
			cts.cancel();
			throw new CancellationError();
		});

		await assert.rejects(
			sendActionPlatformRequest(new ChannelActionPlatformTransport(channel), 'https://cloud.example.io', 'x', {}, cts.token),
			(err: unknown) => isCancellationError(err)
		);
		cts.dispose();
	});

	test('turns network failures into a friendly error', async () => {
		const channel = new FakeChannel(async () => {
			throw new TypeError('Failed to fetch');
		});

		await assert.rejects(
			sendActionPlatformRequest(new ChannelActionPlatformTransport(channel), 'https://cloud.example.io', 'x', {}, CancellationToken.None),
			(err: unknown) => err instanceof ActionPlatformNetworkError && err.message === 'Could not reach cloud.example.io. Check the server URL and your connection.'
		);
	});
});
