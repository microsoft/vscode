/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { AgentHostDevTunnelError, IAgentHostDevTunnelSharingHandler, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotification, INotificationHandle, INotificationService, IPromptChoice, IPromptOptions, NotificationMessage, Severity } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelStates, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { AuthenticationSession, AuthenticationSessionAccount, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { GitHubEnvironmentDevTunnelContribution } from '../../electron-browser/gitHubEnvironmentDevTunnel.js';

suite('GitHubEnvironmentDevTunnelContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHandler(remoteTunnelService: Partial<IRemoteTunnelService>, authenticationService: Partial<IAuthenticationService>, notificationService: INotificationService = new TestNotificationService()): IAgentHostDevTunnelSharingHandler {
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
				...remoteTunnelService,
			}),
			upcastPartial<IAuthenticationService>(authenticationService),
			upcastPartial<IProductService>({
				tunnelApplicationConfig: upcastPartial<NonNullable<IProductService['tunnelApplicationConfig']>>({ authenticationProviders: { github: { scopes: ['read:user'] } } }),
			}),
			notificationService,
			new NullLogService(),
		));
		return handler!;
	}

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
			const handler = createHandler({
				startSecondaryTunnel: async session => {
					calls.push(`start: ${session.accountLabel}`);
					await timeout(startDelay);
					return started;
				},
				stopSecondaryTunnel: async options => {
					calls.push(options?.unlessConnected ? 'stop secondary unless connected' : 'stop secondary');
				},
			}, {
				getSessions: async () => {
					await timeout(setupDelay);
					return [{ id: 'session', accessToken: 'token', account: { id: 'account', label: 'octocat' }, scopes: ['read:user'] }];
				},
			});

			const start = Date.now();
			try {
				calls.push(`tunnel: ${(await handler.share('account')).name}`);
			} catch (error) {
				calls.push(error instanceof AgentHostDevTunnelError ? `${error.reason}: ${error.message}` : String(error));
			}
			calls.push(`after ${Date.now() - start} ms`);

			assert.deepStrictEqual(calls, expected);
		}));
	}

	test('asks the user of this computer to sign in to Dev Tunnels for a client of its GitHub environment', async () => {
		const shown: string[] = [];
		const prompts: { readonly choices: IPromptChoice[]; readonly options?: IPromptOptions }[] = [];
		const notificationService = new class extends TestNotificationService {
			override notify(notification: INotification): INotificationHandle {
				shown.push(`${Severity[notification.severity]}: ${notification.message}`);
				return super.notify(notification);
			}
			override prompt(severity: Severity, message: NotificationMessage, choices: IPromptChoice[], options?: IPromptOptions): INotificationHandle {
				shown.push(`${Severity[severity]}${options?.sticky ? ' (sticky)' : ''}: ${message} [${choices.map(choice => choice.label).join(', ')}]`);
				prompts.push({ choices, options });
				return super.prompt(severity, message, choices, options);
			}
		};
		let sessions: AuthenticationSession[] = [{ id: 'session', accessToken: 'token', account: { id: 'account', label: 'octocat' }, scopes: ['repo'] }];
		const signIns: (AuthenticationSessionAccount | Error)[] = [{ id: 'other', label: 'hubot' }, { id: 'account', label: 'octocat' }, new CancellationError(), new Error('Network down'), { id: 'other', label: 'hubot' }];
		const handler = createHandler({}, {
			getSessions: async () => sessions,
			createSession: async (providerId, scopes, options) => {
				shown.push(`sign in to ${providerId} as ${options?.account?.label ?? 'any account'} for ${JSON.stringify(scopes)}`);
				const next = signIns.shift()!;
				if (next instanceof Error) {
					throw next;
				}
				return { id: 'signed-in', accessToken: 'token', account: next, scopes: ['read:user'] };
			},
		}, notificationService);
		const choose = async (prompt: number) => {
			prompts[prompt].choices[0].run();
			await timeout(0);
		};

		await handler.requestSignIn('account');
		// Requests while one is shown don't stack up.
		await handler.requestSignIn('account');
		// Signs in with another account first, and is asked to sign in again: that request is still pending.
		await choose(0);
		await handler.requestSignIn('account');
		await choose(1);
		await handler.requestSignIn('account');
		prompts[2].options?.onCancel?.();
		await handler.requestSignIn('account');
		// The user cancels the sign-in.
		await choose(3);
		await handler.requestSignIn('account');
		await choose(4);
		sessions = [];
		await handler.requestSignIn('account');
		// Closing the warning about another account ends the request.
		await choose(5);
		prompts[6].options?.onCancel?.();
		await handler.requestSignIn('account');

		const request = `Info (sticky): VS Code on another computer asked to share this computer through a Dev Tunnel, so that its editor windows can open folders on this computer. Sign in to Dev Tunnels with the GitHub account 'octocat', which this computer is shared with? [Sign In]`;
		const requestNoAccount = `Info (sticky): VS Code on another computer asked to share this computer through a Dev Tunnel, so that its editor windows can open folders on this computer. Sign in to Dev Tunnels with the GitHub account that this computer is shared with? [Sign In]`;
		const signIn = 'sign in to github as octocat for ["read:user"]';
		assert.deepStrictEqual(shown, [
			request,
			signIn,
			`Warning (sticky): You signed in to Dev Tunnels with the GitHub account 'hubot', but this computer is shared with the GitHub account 'octocat'. Sign in with 'octocat' instead. [Sign In Again]`,
			signIn,
			`Info: VS Code on this computer is now signed in to Dev Tunnels with the GitHub account 'octocat'. You can try again on the other computer.`,
			request,
			request,
			signIn,
			request,
			signIn,
			`Error: Couldn't sign in to Dev Tunnels: Network down`,
			requestNoAccount,
			'sign in to github as any account for ["read:user"]',
			`Warning (sticky): You signed in to Dev Tunnels with the GitHub account 'hubot', but this computer is shared with a different GitHub account. Sign in with that account instead. [Sign In Again]`,
			requestNoAccount,
		]);
	});
});
