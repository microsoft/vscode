/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { chatConfigRevisionKey } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { ChatConfigHintRefresher } from '../../../browser/agentSessions/agentHost/applyAgentHostSessionConfig.js';

suite('ChatConfigHintRefresher', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const session = 'copilot:/s';
	const chat = 'ahp-chat:/c';
	const hint = (revision: string) => ({ [chatConfigRevisionKey]: { chat, revision } });

	test('refreshes the session and the hinted chat once per revision, and once more for a hint that arrives mid-refresh', async () => {
		const refreshed: string[] = [];
		const errors: unknown[] = [];
		let barrier: DeferredPromise<void> | undefined;
		let failing = false;
		const refresher = store.add(new ChatConfigHintRefresher(async resource => {
			refreshed.push(resource.toString());
			await barrier?.p;
			if (failing) {
				throw new Error('offline');
			}
		}, error => errors.push((error as Error).message)));

		refresher.handleSessionMeta(session, { unrelated: true });
		refresher.handleSessionMeta(session, hint('1'));
		refresher.handleSessionMeta(session, hint('1'));
		await timeout(0);
		const afterDuplicate = refreshed.splice(0);

		barrier = new DeferredPromise<void>();
		refresher.handleSessionMeta(session, hint('2'));
		await timeout(0);
		refresher.handleSessionMeta(session, hint('3'));
		await timeout(0);
		const whileRefreshing = refreshed.splice(0);
		const release = barrier;
		barrier = undefined;
		await release.complete();
		await timeout(0);
		const afterRelease = refreshed.splice(0);

		failing = true;
		refresher.handleSessionMeta(session, hint('4'));
		await timeout(0);

		assert.deepStrictEqual({ afterDuplicate, whileRefreshing, afterRelease, errors }, {
			afterDuplicate: [session, chat],
			whileRefreshing: [session, chat],
			afterRelease: [session, chat],
			errors: ['offline', 'offline'],
		});
	});

	test('retries only the resource whose refresh failed when the same hint is delivered again', async () => {
		const refreshed: string[] = [];
		let failChat = true;
		const refresher = store.add(new ChatConfigHintRefresher(async resource => {
			refreshed.push(resource.toString());
			if (failChat && resource.toString() === chat) {
				throw new Error('offline');
			}
		}, () => { }));

		refresher.handleSessionMeta(session, hint('1'));
		await timeout(0);
		const first = refreshed.splice(0);
		failChat = false;
		refresher.handleSessionMeta(session, hint('1'));
		await timeout(0);
		const redelivered = refreshed.splice(0);
		refresher.handleSessionMeta(session, hint('1'));
		await timeout(0);

		assert.deepStrictEqual({ first, redelivered, afterSuccess: refreshed }, { first: [session, chat], redelivered: [chat], afterSuccess: [] });
	});
});
