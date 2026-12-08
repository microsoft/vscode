/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IVirtualWorkspaceConnectionStatus, IVirtualWorkspaceConnectionStatusChangeEvent, IVirtualWorkspaceConnectionStatusService } from '../../../../../services/remote/common/virtualWorkspaceConnectionStatus.js';
import { IAgentHostEntry, IAgentHostTerminalProfileInfo, IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalProfileService } from '../../../../terminal/common/terminal.js';
import { IGitHubEnvironmentWorkspaceService } from '../../../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';
import { RemoteAgentHostTerminalContribution } from '../../../browser/remoteAgentHost/remoteAgentHostTerminalContribution.js';

const devbox = cloudSandboxAddress('devbox-id');
const other = cloudSandboxAddress('other-id');
const offline = cloudSandboxAddress('offline-id');

function folderOn(address: string, path: string): URI {
	return URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path });
}

suite('RemoteAgentHostTerminalContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(options: { sessionsWindow?: boolean; folders: URI[]; connections: IRemoteAgentHostConnectionInfo[]; statuses?: Record<string, IVirtualWorkspaceConnectionStatus['state']>; hostLabels?: Record<string, string> }) {
		const log: string[] = [];
		const entries = new Map<string, IAgentHostEntry>();
		const profiles = observableValue<readonly IAgentHostTerminalProfileInfo[]>('profiles', []);
		const connectionsChanged = store.add(new Emitter<void>());
		const displayNameChanged = store.add(new Emitter<string>());
		const foldersChanged = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const statusChanged = store.add(new Emitter<IVirtualWorkspaceConnectionStatusChangeEvent>());
		const statuses = new Map(Object.entries(options.statuses ?? {}));
		let finishConnecting: ((connected: boolean) => void) | undefined;
		let folders = options.folders.map(toWorkspaceFolder);
		let connections = options.connections;
		const instantiation = store.add(new TestInstantiationService());

		instantiation.stub(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() {
			override readonly isSessionsWindow = !!options.sessionsWindow;
		});
		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = foldersChanged.event;
			override getWorkspace(): IWorkspace {
				return { id: 'test', uri: undefined, folders };
			}
		});
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = connectionsChanged.event;
			override readonly onDidChangeDisplayName = displayNameChanged.event;
			override get connections() { return connections; }
			override getConnection(address: string) {
				return connections.some(connection => connection.address === address) ? new class extends mock<IAgentConnection>() { } : undefined;
			}
		});
		instantiation.stub(IAgentHostTerminalService, new class extends mock<IAgentHostTerminalService>() {
			override readonly profiles = profiles;
			override registerEntry(entry: IAgentHostEntry) {
				log.push(`register ${entry.name} in ${entry.getDefaultCwd?.()?.path ?? 'the shared default folder'}`);
				entries.set(entry.address, entry);
				let name = entry.name;
				return {
					setName: (newName: string) => {
						if (newName !== name) {
							log.push(`rename ${name} to ${newName}`);
							name = newName;
						}
					},
					dispose: () => {
						log.push(`unregister ${name}`);
						entries.delete(entry.address);
					},
				};
			}
			override getProfileForConnection(address: string): IAgentHostTerminalProfileInfo | undefined {
				const entry = entries.get(address);
				return entry && { extensionIdentifier: 'agent-host', profileId: address, title: entry.name, address };
			}
		});
		instantiation.stub(ITerminalProfileService, new class extends mock<ITerminalProfileService>() {
			override overrideDefaultProfile(_extensionIdentifier: string, id: string) {
				const name = entries.get(id)?.name;
				log.push(`default profile ${name}`);
				return toDisposable(() => log.push(`default profile no longer ${name}`));
			}
		});

		instantiation.stub(IGitHubEnvironmentWorkspaceService, new class extends mock<IGitHubEnvironmentWorkspaceService>() {
			override connect(authority: string) {
				log.push(`connect ${authority}`);
				return new Promise<boolean>(resolve => finishConnecting = resolve);
			}
		});
		instantiation.stub(IVirtualWorkspaceConnectionStatusService, new class extends mock<IVirtualWorkspaceConnectionStatusService>() {
			override readonly onDidChangeStatus = statusChanged.event;
			override getStatus(scheme: string, authority: string): IVirtualWorkspaceConnectionStatus | undefined {
				const state = scheme === AGENT_HOST_SCHEME ? statuses.get(authority) : undefined;
				return state && { state };
			}
		});
		instantiation.stub(ILabelService, new class extends mock<ILabelService>() {
			override getHostLabel(_scheme: string, authority?: string): string {
				return options.hostLabels?.[authority ?? ''] ?? authority ?? '';
			}
		});

		store.add(instantiation.createInstance(RemoteAgentHostTerminalContribution));
		return {
			log,
			entries,
			setStatus(address: string, state: IVirtualWorkspaceConnectionStatus['state']): void {
				const authority = agentHostAuthority(address);
				statuses.set(authority, state);
				statusChanged.fire({ scheme: AGENT_HOST_SCHEME, authority });
			},
			finishConnecting(connected: boolean): void {
				finishConnecting?.(connected);
			},
			setConnections(value: IRemoteAgentHostConnectionInfo[]): void {
				connections = value;
				connectionsChanged.fire();
			},
			setFolders(uris: URI[]): void {
				folders = uris.map(toWorkspaceFolder);
				foldersChanged.fire({ added: [], removed: [], changed: [] });
			},
			rename(address: string, name: string): void {
				connections = connections.map(connection => connection.address === address ? { ...connection, name } : connection);
				displayNameChanged.fire(address);
			},
		};
	}

	function connected(address: string, name: string): IRemoteAgentHostConnectionInfo {
		return { address, name, status: RemoteAgentHostConnectionStatus.connected };
	}

	test('an editor window opens terminals on the GitHub Environments of its folders, in their folder, and by default on the first that is available', () => {
		const context = fixture({
			folders: [folderOn(offline, '/home/me/offline'), folderOn(devbox, '/C:/Users/me/repo'), URI.file('/local/repo')],
			connections: [
				connected(devbox, 'DEVBOX 2'),
				connected(other, 'Not in this window'),
				connected('ssh://buildbox', 'buildbox'),
				{ address: offline, name: 'Offline', status: RemoteAgentHostConnectionStatus.disconnected },
			],
			hostLabels: { [agentHostAuthority(offline)]: 'Offline', [agentHostAuthority(devbox)]: 'DEVBOX 2' },
		});
		context.log.push('-- the first folder\'s environment connects');
		context.setConnections([connected(devbox, 'DEVBOX 2'), connected(offline, 'Offline')]);
		context.log.push('-- it disconnects');
		context.setConnections([connected(devbox, 'DEVBOX 2')]);
		context.log.push('-- the Dev Box disconnects too');
		context.setConnections([]);
		context.log.push('-- the GitHub Environment folders leave the window');
		context.setFolders([URI.file('/local/repo')]);

		assert.deepStrictEqual(context.log, [
			'register Offline in /home/me/offline',
			'register DEVBOX 2 in /C:/Users/me/repo',
			'default profile DEVBOX 2',
			'-- the first folder\'s environment connects',
			'default profile no longer DEVBOX 2',
			'default profile Offline',
			'-- it disconnects',
			'default profile no longer Offline',
			'default profile DEVBOX 2',
			'-- the Dev Box disconnects too',
			'default profile no longer DEVBOX 2',
			'default profile Offline',
			'-- the GitHub Environment folders leave the window',
			'unregister Offline',
			'unregister DEVBOX 2',
			'default profile no longer Offline',
		]);
	});

	test('an editor window opens terminals on the GitHub Environment of its folder while it connects, waiting for the connection, and connects again for a terminal once it disconnects', async () => {
		const context = fixture({
			folders: [folderOn(devbox, '/C:/Users/me/repo')],
			connections: [],
			statuses: { [agentHostAuthority(devbox)]: 'connecting' },
			hostLabels: { [agentHostAuthority(devbox)]: 'DEVBOX 2 GH ENV' },
		});
		const waitForTerminal = async () => context.log.push(`terminal ${await context.entries.get(devbox)?.waitForConnection?.() ? 'opens' : 'does not open'}`);

		context.log.push('-- a terminal is requested and the environment connects');
		const terminal = waitForTerminal();
		context.setConnections([connected(devbox, 'DEVBOX 2')]);
		context.setStatus(devbox, 'connected');
		context.finishConnecting(true);
		await terminal;
		context.log.push('-- it reconnects');
		context.setConnections([{ address: devbox, name: 'DEVBOX 2', status: RemoteAgentHostConnectionStatus.connecting }]);
		context.setStatus(devbox, 'reconnecting');
		context.log.push('-- a terminal is requested and the environment does not connect');
		const failedTerminal = waitForTerminal();
		context.finishConnecting(false);
		await failedTerminal;
		context.log.push('-- it disconnects');
		context.setConnections([{ address: devbox, name: 'DEVBOX 2', status: RemoteAgentHostConnectionStatus.disconnected }]);
		context.setStatus(devbox, 'disconnected');
		context.log.push('-- a terminal is requested and the environment connects again');
		const reconnectedTerminal = waitForTerminal();
		context.setConnections([connected(devbox, 'DEVBOX 2')]);
		context.setStatus(devbox, 'connected');
		context.finishConnecting(true);
		await reconnectedTerminal;

		assert.deepStrictEqual(context.log, [
			'register DEVBOX 2 GH ENV in /C:/Users/me/repo',
			'default profile DEVBOX 2 GH ENV',
			'-- a terminal is requested and the environment connects',
			`connect ${agentHostAuthority(devbox)}`,
			'rename DEVBOX 2 GH ENV to DEVBOX 2',
			'terminal opens',
			'-- it reconnects',
			'-- a terminal is requested and the environment does not connect',
			`connect ${agentHostAuthority(devbox)}`,
			'terminal does not open',
			'-- it disconnects',
			'-- a terminal is requested and the environment connects again',
			`connect ${agentHostAuthority(devbox)}`,
			'terminal opens',
		]);
	});

	test('the Agents window opens terminals on every connected host, in the shared default folder, and keeps this computer as the default', () => {
		const context = fixture({
			sessionsWindow: true,
			folders: [folderOn(devbox, '/C:/Users/me/repo')],
			connections: [
				connected(devbox, 'DEVBOX 2'),
				connected('ssh://buildbox', 'buildbox'),
				{ address: other, name: 'Connecting', status: RemoteAgentHostConnectionStatus.connecting },
			],
		});
		context.rename('ssh://buildbox', 'agents-3');
		context.setConnections([connected('ssh://buildbox', 'agents-3')]);

		assert.deepStrictEqual(context.log, [
			'register DEVBOX 2 in the shared default folder',
			'register buildbox in the shared default folder',
			'rename buildbox to agents-3',
			'unregister DEVBOX 2',
		]);
	});
});
