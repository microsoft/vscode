/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostDevTunnelError, IAgentHostDevTunnelSharingHandler, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStates, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { GitHubEnvironmentDevTunnelContribution } from '../../electron-browser/gitHubEnvironmentDevTunnel.js';

suite('GitHubEnvironmentDevTunnelContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const tunnelSession = { providerId: 'github', sessionId: 'session', accountLabel: 'octocat', token: 'token' };
	const failed = `failed: The Dev Tunnel on the shared computer couldn't start. See the Remote Tunnel Service log on the shared computer for details.`;
	for (const [name, before, started, expected] of [
		['shares the computer through the tunnel that connected', INACTIVE_TUNNEL_MODE, TunnelStates.connected({ tunnelName: 'laptop', tunnelId: 'tunnel', isAttached: false }, false), ['start', 'tunnel: laptop']],
		['stops a tunnel whose sign-in Dev Tunnels rejected', INACTIVE_TUNNEL_MODE, TunnelStates.disconnected(tunnelSession), [
			'start',
			'stop',
			'signInRejected: Dev Tunnels rejected the sign-in that VS Code on the shared computer has for the GitHub account that the computer is shared with. On the shared computer, turn on Remote Tunnel Access with that account to sign in again, then try again.',
		]],
		['stops a tunnel that did not start', INACTIVE_TUNNEL_MODE, TunnelStates.disconnected(), ['start', 'stop', failed]],
		['keeps the tunnel the user shares the computer through', { active: true, asService: false, session: tunnelSession }, TunnelStates.disconnected(), ['start', failed]],
	] as const) {
		test(`shares the computer through a Dev Tunnel for a client of its GitHub environment: ${name}`, async () => {
			const calls: string[] = [];
			let mode: TunnelMode = before;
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
					getMode: async () => mode,
					getTunnelStatus: async (): Promise<TunnelStatus> => mode.active ? TunnelStates.disconnected() : TunnelStates.uninitialized,
					startTunnel: async newMode => {
						calls.push('start');
						mode = newMode;
						return started;
					},
					stopTunnel: async () => {
						calls.push('stop');
						mode = INACTIVE_TUNNEL_MODE;
					},
				}),
				upcastPartial<IAuthenticationService>({
					getSessions: async () => [{ id: 'session', accessToken: 'token', account: { id: 'account', label: 'octocat' }, scopes: ['read:user'] }],
				}),
				upcastPartial<IProductService>({
					tunnelApplicationConfig: upcastPartial<NonNullable<IProductService['tunnelApplicationConfig']>>({ authenticationProviders: { github: { scopes: ['read:user'] } } }),
				}),
				new NullLogService(),
			));

			try {
				calls.push(`tunnel: ${(await handler!.share('account')).name}`);
			} catch (error) {
				calls.push(error instanceof AgentHostDevTunnelError ? `${error.reason}: ${error.message}` : String(error));
			}

			assert.deepStrictEqual(calls, expected);
		});
	}
});
