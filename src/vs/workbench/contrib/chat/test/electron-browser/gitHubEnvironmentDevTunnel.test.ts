/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { AgentHostDevTunnelError, IAgentHostDevTunnelSharingHandler, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelStates, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { GitHubEnvironmentDevTunnelContribution } from '../../electron-browser/gitHubEnvironmentDevTunnel.js';

suite('GitHubEnvironmentDevTunnelContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const timedOut = `timedOut: The Dev Tunnel on the shared computer didn't connect in time. See the Remote Tunnel Service log on the shared computer for details.`;
	for (const [name, setupDelay, startDelay, started, expected] of [
		['shares the computer through the tunnel that connected', 0, 0, TunnelStates.connected({ tunnelName: 'laptop', tunnelId: 'tunnel', isAttached: false }, false), ['start: octocat', 'tunnel: laptop', 'after 0 ms']],
		['stops a tunnel whose sign-in Dev Tunnels rejected', 0, 0, TunnelStates.disconnected({ providerId: 'github', sessionId: 'session', accountLabel: 'octocat' }), [
			'start: octocat',
			'stop secondary unless connected',
			'signInRejected: Dev Tunnels rejected the sign-in that VS Code on the shared computer has for the GitHub account that the computer is shared with. On the shared computer, run \'Remote Tunnels: Turn on Remote Tunnel Access...\' from the Command Palette and sign in with that account again, then retry.',
			'after 0 ms',
		]],
		['stops a tunnel that did not start', 0, 0, TunnelStates.disconnected(), [
			'start: octocat',
			'stop secondary unless connected',
			`failed: The Dev Tunnel on the shared computer couldn't start. See the Remote Tunnel Service log on the shared computer for details.`,
			'after 0 ms',
		]],
		// The agent host gives the request two minutes from sending it, and then serves a retry.
		['gives up on a tunnel that did not connect before the agent host does, also after a slow setup', 100 * 1000, 0, TunnelStates.connecting(), ['start: octocat', 'stop secondary unless connected', timedOut, 'after 110000 ms']],
		['gives up on a tunnel that is still starting before the agent host does', 0, 200 * 1000, TunnelStates.connected({ tunnelName: 'laptop', tunnelId: 'tunnel', isAttached: false }, false), ['start: octocat', 'stop secondary unless connected', timedOut, 'after 110000 ms']],
		['does not start a tunnel after the agent host gave up on the request', 120 * 1000, 0, TunnelStates.connected({ tunnelName: 'laptop', tunnelId: 'tunnel', isAttached: false }, false), [timedOut, 'after 120000 ms']],
	] as const) {
		test(`shares the computer through a Dev Tunnel for a client of its GitHub environment: ${name}`, () => runWithFakedTimers({}, async () => {
			const calls: string[] = [];
			let handler: IAgentHostDevTunnelSharingHandler | undefined;
			store.add(new GitHubEnvironmentDevTunnelContribution(
				upcastPartial<IAgentHostService>({
					registerDevTunnelSharingHandler: sharingHandler => {
						handler = sharingHandler;
						return Disposable.None;
					},
					setDevTunnelSharingStatus: () => { },
				}),
				upcastPartial<IRemoteTunnelService>({
					onDidChangeMode: Event.None,
					onDidChangeTunnelStatus: Event.None,
					getMode: async () => INACTIVE_TUNNEL_MODE,
					getTunnelStatus: async (): Promise<TunnelStatus> => TunnelStates.uninitialized,
					startSecondaryTunnel: async session => {
						calls.push(`start: ${session.accountLabel}`);
						await timeout(startDelay);
						return started;
					},
					stopSecondaryTunnel: async options => {
						calls.push(options?.unlessConnected ? 'stop secondary unless connected' : 'stop secondary');
					},
				}),
				upcastPartial<IAuthenticationService>({
					getSessions: async () => {
						await timeout(setupDelay);
						return [{ id: 'session', accessToken: 'token', account: { id: 'account', label: 'octocat' }, scopes: ['read:user'] }];
					},
				}),
				upcastPartial<IProductService>({
					tunnelApplicationConfig: upcastPartial<NonNullable<IProductService['tunnelApplicationConfig']>>({ authenticationProviders: { github: { scopes: ['read:user'] } } }),
				}),
				new NullLogService(),
			));

			const start = Date.now();
			try {
				calls.push(`tunnel: ${(await handler!.share('account')).name}`);
			} catch (error) {
				calls.push(error instanceof AgentHostDevTunnelError ? `${error.reason}: ${error.message}` : String(error));
			}
			calls.push(`after ${Date.now() - start} ms`);

			assert.deepStrictEqual(calls, expected);
		}));
	}
});
