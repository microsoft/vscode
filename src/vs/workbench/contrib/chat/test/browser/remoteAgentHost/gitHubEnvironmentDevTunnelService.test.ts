/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxAddress } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import type { IAgentHostDevTunnelStatus } from '../../../../../../platform/agentHost/common/meta/agentHostDevTunnelMeta.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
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
				calls.push('stop');
				devTunnel.set({}, undefined);
			}
		}();
		let connected = true;
		// Label of the button the user picks when asked, `undefined` to cancel.
		let promptAnswer: string | undefined;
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
				}(),
				new class extends mock<IMissionControlEnvironmentService>() { override readonly hosts = hosts; }(),
				storage,
				new class extends mock<IDialogService>() {
					override async prompt<T>(prompt: IPrompt<T>) {
						calls.push(`prompt: ${prompt.message}`);
						const button = prompt.buttons?.find(button => button.label.replace('&&', '') === promptAnswer);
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
			setPromptAnswer(answer: string | undefined) { promptAnswer = answer; },
			setStatus(status: IAgentHostDevTunnelStatus) { devTunnel.set(status, undefined); },
			disconnect() {
				connected = false;
				connectionsChanged.fire();
			},
		};
	}

	test('lists a Dev Tunnel shared next to a GitHub environment by the environment, also after a reload, until the user keeps it on disconnect', async () => {
		const { calls, create, setPromptAnswer, disconnect } = fixture();
		const service = create();
		const before = { canShare: service.canShare(address), tunnel: service.getTunnel(address), tunnelIds: [...service.tunnelIds.get()] };
		const shared = await service.share(address);
		const reloaded = [...create().tunnelIds.get()];
		setPromptAnswer(undefined);
		const canceled = await service.confirmDisconnect(address, 'Laptop');
		setPromptAnswer('Keep Dev Tunnel');
		const kept = await service.confirmDisconnect(address, 'Laptop');
		// The connection reports the tunnel until it closes, which must not list it by the environment again.
		const whileDisconnecting = [...service.tunnelIds.get()];
		disconnect();

		assert.deepStrictEqual({ before, shared, reloaded, canceled, kept, whileDisconnecting, after: [...service.tunnelIds.get()], calls }, {
			before: { canShare: true, tunnel: undefined, tunnelIds: [] },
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
		const { calls, create, setPromptAnswer, setStatus } = fixture();
		const service = create();
		await service.share(address);
		setStatus({ shared: true });
		const whileReconnecting = { tunnelIds: [...service.tunnelIds.get()], tunnel: service.getTunnel(address) };
		setStatus({});
		const afterSharingStops = [...service.tunnelIds.get()];
		await service.share(address);
		setStatus({ shared: true });
		setPromptAnswer('Keep Dev Tunnel');
		const kept = await service.confirmDisconnect(address, 'Laptop');

		assert.deepStrictEqual({ whileReconnecting, afterSharingStops, kept, calls }, {
			whileReconnecting: { tunnelIds: ['tunnel'], tunnel: undefined },
			afterSharingStops: [],
			kept: true,
			calls: ['share', 'share', 'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?', `keep ${address} tunnel`],
		});
	});

	test('stops the Dev Tunnel when the user stops it on disconnect, and does not ask without one', async () => {
		const { calls, create, setPromptAnswer } = fixture();
		const service = create();
		const withoutTunnel = await service.confirmDisconnect(address, 'Laptop');
		await service.share(address);
		setPromptAnswer('Stop Dev Tunnel');
		const stopped = await service.confirmDisconnect(address, 'Laptop');

		assert.deepStrictEqual({ withoutTunnel, stopped, tunnelIds: [...service.tunnelIds.get()], calls }, {
			withoutTunnel: true,
			stopped: true,
			tunnelIds: [],
			calls: ['share', 'prompt: Keep sharing \'Laptop\' through a Dev Tunnel?', 'stop'],
		});
	});
});
