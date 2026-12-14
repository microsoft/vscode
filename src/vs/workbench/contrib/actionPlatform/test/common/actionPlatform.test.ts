/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ActionPlatformApiError, normalizeServerUrl, pollDeviceToken, resolveVerificationUri, tokenScopesFor } from '../../common/actionPlatform.js';

suite('ActionPlatform device flow', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function createClock() {
		const clock = { time: 0, waits: [] as number[] };
		const wait = async (millis: number, token: CancellationToken) => {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}

			clock.waits.push(millis);
			clock.time += millis;
		};

		return { clock, options: { now: () => clock.time, wait } };
	}

	function respond(responses: (string | 'ok' | Error)[]) {
		return async () => {
			const next = responses.shift();

			if (next === 'ok') {
				return 'token';
			}

			if (next instanceof Error) {
				throw next;
			}

			throw new ActionPlatformApiError(400, next ?? 'pending', next);
		};
	}

	test('keeps polling while pending and backs off on slow_down', async () => {
		const { clock, options } = createClock();
		const result = await pollDeviceToken({ interval: 2, expires_in: 600 }, respond(['authorization_pending', 'slow_down', 'ok']), CancellationToken.None, options);

		assert.deepStrictEqual({ result, waits: clock.waits }, { result: 'token', waits: [2000, 2000, 7000] });
	});

	test('fails when the code expires', async () => {
		const { options } = createClock();

		await assert.rejects(pollDeviceToken({ interval: 5, expires_in: 12 }, respond(['authorization_pending', 'authorization_pending', 'authorization_pending']), CancellationToken.None, options), /timed out/);
		await assert.rejects(pollDeviceToken({ interval: 5, expires_in: 600 }, respond(['expired_token']), CancellationToken.None, options), /expired/);
	});

	test('stops when cancelled', async () => {
		const { options } = createClock();
		const cts = new CancellationTokenSource();

		cts.cancel();

		await assert.rejects(pollDeviceToken({ interval: 5, expires_in: 600 }, respond(['ok']), cts.token, options), err => isCancellationError(err));
		cts.dispose();
	});

	test('gives up after repeated network failures', async () => {
		const { options } = createClock();
		const failures = Array.from({ length: 3 }, () => new Error('network'));

		await assert.rejects(pollDeviceToken({ interval: 1, expires_in: 600 }, respond(failures), CancellationToken.None, { ...options, maxNetworkFailures: 2 }), /network/);
	});

	test('normalizes server urls and token scopes', () => {
		assert.deepStrictEqual(
			[normalizeServerUrl(' https://cloud.example.io/ '), normalizeServerUrl('ftp://x'), normalizeServerUrl(''), tokenScopesFor('write'), tokenScopesFor('')],
			['https://cloud.example.io', undefined, undefined, ['read', 'write'], ['read', 'write', 'release', 'admin']]
		);
	});

	test('opens the plain verification page so the user types the code', () => {
		const start = { device_code: 'd', user_code: 'ABCD-1234', verification_uri: '/device', verification_uri_complete: '/device?user_code=ABCD-1234', expires_in: 600, interval: 5 };

		assert.deepStrictEqual(
			[resolveVerificationUri('https://cloud.example.io', start), resolveVerificationUri('https://cloud.example.io', { ...start, verification_uri: undefined })],
			['https://cloud.example.io/device', 'https://cloud.example.io/device']
		);
	});
});
