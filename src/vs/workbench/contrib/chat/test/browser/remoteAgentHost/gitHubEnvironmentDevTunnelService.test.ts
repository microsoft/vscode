/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxAddress } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import type { IAgentHostDevTunnelStatus } from '../../../../../../platform/agentHost/common/meta/agentHostDevTunnelMeta.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IDialogService, IPrompt } from '../../../../../../platform/dialogs/common/dialogs.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { GitHubEnvironmentDevTunnelService } from '../../../browser/remoteAgentHost/gitHubEnvironmentDevTunnelService.js';

suite('GitHubEnvironmentDevTunnelService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const address = cloudSandboxAddress('environment');

	function fixture() {
		const calls: string[] = [];
		const connectionsChanged = store.add(new Emitter<void>());
		const devTunnel = observableValue<IAgentHostDevTunnelStatus | undefined>('devTunnel', {});
		const connection = new class extends mock<IAgentConnection>() {
			override readonly devTunnel = devTunnel;
			override async shareDevTunnel() {
				calls.push('share');
				devTunnel.set({ shared: true, tunnel: { name: 'laptop', tunnelId: 'tunnel' } }, undefined);
				return { name: 'laptop', tunnelId: 'tunnel' };
			}
			override async stopDevTunnel() {
				if (stopFailures) {
					stopFailures--;
					calls.push('stop failed');
					throw new Error('Busy');
				}
				calls.push('stop');
				devTunnel.set({}, undefined);
			}
			override async requestDevTunnelSignIn() {
				calls.push('request sign-in');
			}
		}();
		let connected = true;
		let stopFailures = 0;
		// Labels of the buttons the user picks when asked, in order, `undefined` to cancel.
		let promptAnswers: (string | undefined)[] = [];
		let autoConnectExclusion: IObservable<(entry: IRemoteAgentHostEntry) => boolean> | undefined;
		const storage = store.add(new InMemoryStorageService());
		const hosts = observableValue<readonly IMissionControlHost[]>('hosts', [{ id: 'environment', status: 'online', kind: 'user-local', name: 'Laptop' }]);
		const create = () => {
			const service = store.add(new GitHubEnvironmentDevTunnelService(
				new class extends mock<IRemoteAgentHostService>() {
					override readonly onDidChangeConnections = connectionsChanged.event;
					override get connections(): readonly IRemoteAgentHostConnectionInfo[] {
						return connected ? [{ address, name: 'Laptop', status: RemoteAgentHostConnectionStatus.connected }] : [];
					}
					override getConnection(candidate: string) { return connected && candidate === address ? connection : undefined; }
					override registerAutoConnectExclusion(excludes: IObservable<(entry: IRemoteAgentHostEntry) => boolean>) {
						autoConnectExclusion = excludes;
						return toDisposable(() => autoConnectExclusion = undefined);
					}
				}(),
				new class extends mock<IMissionControlEnvironmentService>() { override readonly hosts = hosts; }(),
				storage,
				new class extends mock<IDialogService>() {
					override async prompt<T>(prompt: IPrompt<T>) {
						calls.push(`prompt: ${prompt.message}`);
						const answer = promptAnswers.shift();
						const button = prompt.buttons?.find(button => button.label.replace('&&', '') === answer);
						return { result: await button?.run({ checkboxChecked: false }) };
					}
				}(),
				new NullLogService(),
			));
			store.add(service.registerKeepTunnelHandler((keptAddress, tunnelId) => calls.push(`keep ${keptAddress} ${tunnelId}`)));
			return service;
		};
		return {
			calls, create,
			setPromptAnswers(...answers: (string | undefined)[]) { promptAnswers = answers; },
			setStatus(status: IAgentHostDevTunnelStatus | undefined) { devTunnel.set(status, undefined); },
			failStops(count: number) { stopFailures = count; },
			removeEnvironment() { hosts.set([], undefined); },
			excludesFromAutoConnect(tunnelId: string) {
				return !!autoConnectExclusion?.get()({ name: tunnelId, connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId, clusterId: 'use' } });
			},
			disconnect() {
				connected = false;
				connectionsChanged.fire();
			},
		};
	}

	test('tells whether the computer of a listed GitHub environment can be shared through a Dev Tunnel', () => {
		const { create, setStatus, disconnect, removeEnvironment } = fixture();
		const service = create();
		const available = service.getSharingAvailability(address);
		const otherAddresses = [service.getSharingAvailability(cloudSandboxAddress('other')), service.getSharingAvailability('localhost:8080')];
		// Its agent host doesn't report a Dev Tunnel status.
		setStatus(undefined);
		const unsupported = service.getSharingAvailability(address);
		disconnect();
		const disconnected = service.getSharingAvailability(address);
		removeEnvironment();

		assert.deepStrictEqual({ available, otherAddresses, unsupported, disconnected, unlisted: service.getSharingAvailability(address) }, {
			available: 'available',
			otherAddresses: [undefined, undefined],
			unsupported: 'unsupported',
			disconnected: 'disconnected',
			unlisted: undefined,
		});
	});

	test('asks the computer of a connected GitHub environment to sign in to Dev Tunnels', async () => {
		const { calls, create, disconnect } = fixture();
		const service = create();
		await service.requestSignIn(address);
		disconnect();
		const disconnected = await service.requestSignIn(address).then(() => 'requested', (error: Error) => error.message);

		assert.deepStrictEqual({ calls, disconnected }, {
			calls: ['request sign-in'],
			disconnected: `This window isn't connected to the GitHub environment, or the agent host on the environment's computer doesn't support Dev Tunnels.`,
		});
	});

	test('lists a Dev Tunnel shared next to a GitHub environment by the environment, also after a reload, until the user keeps it on disconnect', async () => {
		const { calls, create, setPromptAnswers, disconnect } = fixture();
		const service = create();
		const before = { availability: service.getSharingAvailability(address), tunnel: service.getTunnel(address), tunnelIds: [...service.tunnelIds.get()] };
		const shared = await service.share(address);
		const reloaded = [...create().tunnelIds.get()];
		setPromptAnswers(undefined);
		const canceled = await service.confirmDisconnect(address, 'Laptop');
		setPromptAnswers('Keep Dev Tunnel');
		const kept = await service.confirmDisconnect(address, 'Laptop');
		// The connection reports the tunnel until it closes, which must not list it by the environment again.
		const whileDisconnecting = [...service.tunnelIds.get()];
		disconnect();

		assert.deepStrictEqual({ before, shared, reloaded, canceled, kept, whileDisconnecting, after: [...service.tunnelIds.get()], calls }, {
			before: { availability: 'available', tunnel: undefined, tunnelIds: [] },
			shared: { name: 'laptop', tunnelId: 'tunnel' },
			reloaded: ['tunnel'],
			canceled: false,
			kept: true,
			whileDisconnecting: [],
			after: [],
			calls: [
				'share',
				'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?',
				'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?',
				`keep ${address} tunnel`,
			],
		});
	});

	test('keeps listing a reconnecting Dev Tunnel by its GitHub environment and asks about it on disconnect, until its computer stops sharing it', async () => {
		const { calls, create, setPromptAnswers, setStatus } = fixture();
		const service = create();
		await service.share(address);
		setStatus({ shared: true });
		const whileReconnecting = { tunnelIds: [...service.tunnelIds.get()], tunnel: service.getTunnel(address) };
		setStatus({});
		const afterSharingStops = [...service.tunnelIds.get()];
		await service.share(address);
		setStatus({ shared: true });
		setPromptAnswers('Keep Dev Tunnel');
		const kept = await service.confirmDisconnect(address, 'Laptop');

		assert.deepStrictEqual({ whileReconnecting, afterSharingStops, kept, calls }, {
			whileReconnecting: { tunnelIds: ['tunnel'], tunnel: undefined },
			afterSharingStops: [],
			kept: true,
			calls: ['share', 'share', 'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?', `keep ${address} tunnel`],
		});
	});

	test('stops the Dev Tunnel when the user stops it on disconnect, and does not ask without one', async () => {
		const { calls, create, setPromptAnswers } = fixture();
		const service = create();
		const withoutTunnel = await service.confirmDisconnect(address, 'Laptop');
		await service.share(address);
		setPromptAnswers('Stop Dev Tunnel');
		const stopped = await service.confirmDisconnect(address, 'Laptop');

		assert.deepStrictEqual({ withoutTunnel, stopped, tunnelIds: [...service.tunnelIds.get()], calls }, {
			withoutTunnel: true,
			stopped: true,
			tunnelIds: [],
			calls: ['share', 'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?', 'stop'],
		});
	});

	test('keeps a Dev Tunnel listed by its GitHub environment while stopping it fails, until the user tries again or disconnects without stopping it', async () => {
		const { calls, create, setPromptAnswers, failStops } = fixture();
		const service = create();
		await service.share(address);
		failStops(2);
		setPromptAnswers('Stop Dev Tunnel', 'Try Again', undefined);
		const canceled = await service.confirmDisconnect(address, 'Laptop');
		const afterCanceling = [...service.tunnelIds.get()];
		failStops(1);
		setPromptAnswers('Stop Dev Tunnel', 'Disconnect Without Stopping');
		const disconnectedWithoutStopping = await service.confirmDisconnect(address, 'Laptop');
		const afterDisconnectingWithoutStopping = [...service.tunnelIds.get()];
		failStops(1);
		setPromptAnswers('Stop Dev Tunnel', 'Try Again');
		const stopped = await service.confirmDisconnect(address, 'Laptop');

		const keep = 'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?';
		const failed = 'prompt: Couldn\'t stop sharing \'Laptop\' through a Dev Tunnel';
		assert.deepStrictEqual({ canceled, afterCanceling, disconnectedWithoutStopping, afterDisconnectingWithoutStopping, stopped, afterStopping: [...service.tunnelIds.get()], calls }, {
			canceled: false,
			afterCanceling: ['tunnel'],
			disconnectedWithoutStopping: true,
			afterDisconnectingWithoutStopping: ['tunnel'],
			stopped: true,
			afterStopping: [],
			calls: ['share', keep, 'stop failed', failed, 'stop failed', failed, keep, 'stop failed', failed, keep, 'stop failed', failed, 'stop'],
		});
	});

	test('keeps paired Dev Tunnels from connecting automatically, also once their GitHub environments are no longer listed', async () => {
		const { create, removeEnvironment, excludesFromAutoConnect } = fixture();
		const service = create();
		const before = excludesFromAutoConnect('tunnel');
		await service.share(address);
		const paired = { tunnel: excludesFromAutoConnect('tunnel'), other: excludesFromAutoConnect('other') };
		removeEnvironment();

		assert.deepStrictEqual({ before, paired, unlisted: { tunnelIds: [...service.tunnelIds.get()], excluded: excludesFromAutoConnect('tunnel') } }, {
			before: false,
			paired: { tunnel: true, other: false },
			unlisted: { tunnelIds: [], excluded: true },
		});
	});
});
