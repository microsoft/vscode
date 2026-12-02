/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../workspace/common/workspaceTrust.js';
import { AgentHostWorkspaceTrustForwarder } from '../../browser/agentHostWorkspaceTrustForwarder.js';
import { LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../../common/agentHostResourceService.js';
import type { IAgentHostWorkspaceTrust } from '../../common/agentHostSchema.js';
import { agentHostAuthority, createAgentHostResourceUriMapper, createEditorRemoteAgentHostResourceUriMapper, toAgentHostUri } from '../../common/agentHostUri.js';

suite('AgentHostWorkspaceTrustForwarder', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('ignores stale async candidate evaluations and forces dispatch on reconnect', async () => {
		const authority = 'dev-container+2f55736572732f616c65782f7265706f';
		const identity = `vscode-remote://${authority}`;
		const folder = URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/workspaces/repo' });
		const firstCheck = new DeferredPromise<boolean>();
		let checkCount = 0;
		const dispatched: IAgentHostWorkspaceTrust[] = [];
		const trustManagement = new class extends mock<IWorkspaceTrustManagementService>() {
			override onDidChangeTrust = Event.None;
			override onDidChangeTrustedFolders = Event.None;
			override getTrustedUris() { return []; }
			override async getUriTrustInfo(uri: URI) {
				checkCount++;
				const trusted = checkCount === 1 ? await firstCheck.p : true;
				return { uri, trusted };
			}
		};
		const enablement: IWorkspaceTrustEnablementService = { _serviceBrand: undefined, isWorkspaceTrustEnabled: () => true };

		const forwarder = disposables.add(new AgentHostWorkspaceTrustForwarder(
			{
				resourceIdentity: identity,
				address: identity,
				connectionAuthority: agentHostAuthority(identity),
				resourceUris: createEditorRemoteAgentHostResourceUriMapper(authority, agentHostAuthority(identity)),
				candidates: { getUris: () => [folder] },
				isConnected: () => true,
				isClosed: () => false,
				dispatch: trust => dispatched.push(trust),
			},
			enablement,
			trustManagement,
			new NullLogService(),
		));

		const firstUpdate = forwarder.update(true);
		const secondUpdate = forwarder.update();
		await secondUpdate;
		// Resolving the superseded check with `false` must not overwrite the newer result.
		firstCheck.complete(false);
		await firstUpdate;

		// Non-forced update with identical result is deduplicated; forced update (reconnect) dispatches again.
		await forwarder.update();
		await forwarder.update(true);

		assert.deepStrictEqual(dispatched, [
			{ enabled: true, trustedUris: [URI.file('/workspaces/repo').toString()] },
			{ enabled: true, trustedUris: [URI.file('/workspaces/repo').toString()] },
		]);
	});

	test('re-evaluates once workspaceTrustInitialized settles and when remote trust authorities change', async () => {
		const initialized = new DeferredPromise<void>();
		let connected = true;
		const authority = 'codespaces+space1';
		const identity = `vscode-remote://${authority}`;
		const folder = URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/workspaces/app' });
		let ready = false;
		const dispatched: IAgentHostWorkspaceTrust[] = [];
		const trustManagement = new class extends mock<IWorkspaceTrustManagementService>() {
			override onDidChangeTrust = Event.None;
			override onDidChangeTrustedFolders = Event.None;
			override workspaceTrustInitialized = initialized.p;
			override getTrustedUris() { return []; }
			override async getUriTrustInfo(uri: URI) { return { uri, trusted: ready }; }
		};
		const enablement: IWorkspaceTrustEnablementService = { _serviceBrand: undefined, isWorkspaceTrustEnabled: () => true };

		const forwarder = disposables.add(new AgentHostWorkspaceTrustForwarder(
			{
				resourceIdentity: identity,
				address: identity,
				connectionAuthority: agentHostAuthority(identity),
				resourceUris: createEditorRemoteAgentHostResourceUriMapper(authority, agentHostAuthority(identity)),
				candidates: { getUris: () => [folder] },
				isConnected: () => connected,
				isClosed: () => false,
				dispatch: trust => dispatched.push(trust),
			},
			enablement,
			trustManagement,
			new NullLogService(),
		));

		await forwarder.update(true);
		ready = true;
		initialized.complete();
		await Promise.resolve();
		await Promise.resolve();

		// Remote agent host updates forwarded roots when setRemoteTrustAuthorities changes while connected.
		const sshDispatched: IAgentHostWorkspaceTrust[] = [];
		const sshChanged = disposables.add(new Emitter<void>());
		const sshConnectionAuthority = agentHostAuthority('ssh://mybox');
		const sshTrust = new class extends mock<IWorkspaceTrustManagementService>() {
			override onDidChangeTrust = Event.None;
			override onDidChangeTrustedFolders = sshChanged.event;
			override getTrustedUris() {
				return [
					toAgentHostUri(URI.file('/home/dev/legacy'), sshConnectionAuthority),
					URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+mybox', path: '/home/dev/mapped' }),
					URI.file('/local/only'),
				];
			}
		};
		const sshForwarder = disposables.add(new AgentHostWorkspaceTrustForwarder(
			{
				resourceIdentity: 'ssh://mybox',
				address: 'ssh://mybox',
				connectionAuthority: sshConnectionAuthority,
				resourceUris: createAgentHostResourceUriMapper(sshConnectionAuthority),
				isConnected: () => connected,
				isClosed: () => false,
				dispatch: trust => sshDispatched.push(trust),
			},
			enablement,
			sshTrust,
			new NullLogService(),
		));
		await sshForwarder.update(true);
		sshForwarder.setRemoteTrustAuthorities(['ssh-remote+mybox']);
		sshForwarder.setRemoteTrustAuthorities(['ssh-remote+mybox']); // no-op when unchanged
		connected = false;
		sshForwarder.setRemoteTrustAuthorities([]);

		// Local host ignores non-file entries.
		const localDispatched: IAgentHostWorkspaceTrust[] = [];
		const localForwarder = disposables.add(new AgentHostWorkspaceTrustForwarder(
			{
				resourceIdentity: LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				address: 'local',
				connectionAuthority: 'local',
				resourceUris: createAgentHostResourceUriMapper('local'),
				isConnected: () => true,
				isClosed: () => false,
				dispatch: trust => localDispatched.push(trust),
			},
			enablement,
			sshTrust,
			new NullLogService(),
		));
		await localForwarder.update(true);

		assert.deepStrictEqual({ dispatched, sshDispatched, localDispatched }, {
			dispatched: [
				{ enabled: true, trustedUris: [] },
				{ enabled: true, trustedUris: [URI.file('/workspaces/app').toString()] },
			],
			sshDispatched: [
				{ enabled: true, trustedUris: [URI.file('/home/dev/legacy').toString()] },
				{ enabled: true, trustedUris: [URI.file('/home/dev/legacy').toString(), URI.file('/home/dev/mapped').toString()] },
			],
			localDispatched: [
				{ enabled: true, trustedUris: [URI.file('/local/only').toString()] },
			],
		});
	});
});
