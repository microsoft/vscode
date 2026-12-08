/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { MissionControlAccountPolicy } from '../../node/missionControl/missionControlAccountPolicy.js';

suite('MissionControlAccountPolicy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('follows the account preview-features flag, refreshing hourly and retrying a failed refresh with the last value after a delay', async () => {
		let now = 0;
		const replies: (Response | Error)[] = [];
		const requests: string[] = [];
		const errors: string[] = [];
		const policy = new MissionControlAccountPolicy(async (input, init) => {
			requests.push(`${input.toString()} ${new Headers(init?.headers).get('Authorization')}`);
			const reply = replies.shift()!;
			if (reply instanceof Error) {
				throw reply;
			}
			return reply;
		}, error => errors.push((error as Error).message), () => now);
		const token = (fields: string) => Response.json({ token: `${fields}:signature` });
		const check = (accountId = '1') => policy.isGitHubEnvironmentDisabled('https://api.github.com/', accountId, 'gh-token');

		const results: boolean[] = [];
		replies.push(new Error('offline'));
		results.push(await check('unknown'));
		results.push(await check('unknown'));
		replies.push(token('tid=1;editor_preview_features=0;agent_mode=1'));
		results.push(await check());
		now += 30 * 60 * 1000;
		results.push(await check());
		now += 31 * 60 * 1000;
		replies.push(new Response('', { status: 503 }));
		results.push(await check());
		now += 60 * 1000;
		results.push(await check());
		now += 5 * 60 * 1000;
		replies.push(token('tid=1;agent_mode=1'));
		results.push(await check());

		assert.deepStrictEqual({ results, requests: requests.length, firstRequest: requests[0], errors }, {
			results: [false, false, true, true, true, true, false],
			requests: 4,
			firstRequest: 'https://api.github.com/copilot_internal/v2/token Bearer gh-token',
			errors: ['offline', 'Copilot account policy request failed (503)'],
		});
	});

	test('an older response cannot replace a newer one', async () => {
		const responses: DeferredPromise<Response>[] = [];
		const policy = new MissionControlAccountPolicy(() => {
			const response = new DeferredPromise<Response>();
			responses.push(response);
			return response.p;
		}, () => { }, () => 0);
		const check = () => policy.isGitHubEnvironmentDisabled('https://api.github.com', '1', 'gh-token');
		const older = check();
		const newer = check();
		await responses[1].complete(Response.json({ token: 'editor_preview_features=0:signature' }));
		await responses[0].complete(Response.json({ token: 'editor_preview_features=1:signature' }));
		assert.deepStrictEqual([await older, await newer, await check()], [false, true, true]);
	});
});
