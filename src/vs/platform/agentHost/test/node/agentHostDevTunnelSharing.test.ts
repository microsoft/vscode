/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AgentHostDevTunnelSharing } from '../../node/agentHostDevTunnelSharing.js';

suite('AgentHostDevTunnelSharing', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function errorOf(promise: Promise<unknown>): Promise<string> {
		return promise.then(() => 'succeeded', (error: Error) => error.message);
	}

	test('hands each request to the first window that claims it, for the account of the GitHub environment', async () => {
		let accountId: string | undefined = 'account';
		const sharing = disposables.add(new AgentHostDevTunnelSharing(() => accountId, { claim: 1, completion: 1000 }));
		const events: string[] = [];
		disposables.add(sharing.onDidRequest(request => {
			events.push(`${request.action} ${request.accountId ?? 'no account'}, claimed ${sharing.claim(request.id)} then ${sharing.claim(request.id)}`);
			sharing.complete(request.id, request.action === 'share' ? { tunnel: { name: 'laptop', tunnelId: 'tunnel' } } : {});
		}));

		const shared = await sharing.share(() => { });
		sharing.setStatus({ shared: true, tunnel: shared });
		// The tunnel the windows report is reused.
		const reused = await sharing.share(() => { });
		await sharing.stop(() => { });
		sharing.setStatus({});
		// Nothing to stop without a tunnel.
		await sharing.stop(() => { });
		accountId = undefined;
		const unshared = await errorOf(sharing.share(() => { }));

		assert.deepStrictEqual({ shared, reused, events, unshared }, {
			shared: { name: 'laptop', tunnelId: 'tunnel' },
			reused: { name: 'laptop', tunnelId: 'tunnel' },
			events: ['share account, claimed true then false', 'stop no account, claimed true then false'],
			unshared: 'This computer is not shared as a GitHub environment.',
		});
	});

	test('reports a request no window claims, one a window fails, and one whose client lost its authorization', async () => {
		const sharing = disposables.add(new AgentHostDevTunnelSharing(() => 'account', { claim: 1, completion: 1000 }));
		const unclaimed = await errorOf(sharing.share(() => { }));
		disposables.add(sharing.onDidRequest(request => {
			sharing.claim(request.id);
			sharing.complete(request.id, { error: 'No Dev Tunnels sign-in' });
		}));
		const failed = await errorOf(sharing.share(() => { }));
		const unauthorized = await errorOf(sharing.share(() => { throw new Error('Unauthorized'); }));

		assert.deepStrictEqual({ unclaimed, failed, unauthorized }, {
			unclaimed: 'Open VS Code on this computer to share it through a Dev Tunnel.',
			failed: 'No Dev Tunnels sign-in',
			unauthorized: 'Unauthorized',
		});
	});

	test('does not share or stop for a client that lost its authorization while its request waited', async () => {
		const sharing = disposables.add(new AgentHostDevTunnelSharing(() => 'account', { claim: 1000, completion: 1000 }));
		const requests: string[] = [];
		const requested = new DeferredPromise<string>();
		disposables.add(sharing.onDidRequest(request => {
			requests.push(request.action);
			sharing.claim(request.id);
			requested.complete(request.id);
		}));
		let authorized = true;
		const checkAuthorization = () => {
			if (!authorized) {
				throw new Error('Unauthorized');
			}
		};

		const first = errorOf(sharing.share(() => { }));
		const queuedShare = errorOf(sharing.share(checkAuthorization));
		const queuedStop = errorOf(sharing.stop(checkAuthorization));
		const firstId = await requested.p;
		sharing.setStatus({ shared: true, tunnel: { name: 'laptop', tunnelId: 'tunnel' } });
		authorized = false;
		sharing.complete(firstId, { error: 'Busy' });

		assert.deepStrictEqual({ first: await first, queuedShare: await queuedShare, queuedStop: await queuedStop, requests }, {
			first: 'Busy',
			queuedShare: 'Unauthorized',
			queuedStop: 'Unauthorized',
			requests: ['share'],
		});
	});
});
