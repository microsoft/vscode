/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { SyncDescriptor } from '../../../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentHostEntry, IAgentHostTerminalProfileInfo, IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalProfileService } from '../../../../terminal/common/terminal.js';
import { GitHubEnvironmentTerminalContribution } from '../../../browser/remoteAgentHost/gitHubEnvironmentTerminalContribution.js';
import { IGitHubEnvironmentWorkspaceService } from '../../../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';

const devbox = cloudSandboxAddress('devbox-id');
const other = cloudSandboxAddress('other-id');
const offline = cloudSandboxAddress('offline-id');
type EnvironmentConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

function folderOn(address: string, path: string): URI {
	return URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path });
}

suite('GitHubEnvironmentTerminalContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('instantiates the workspace connector before a GitHub Environment folder is added', () => {
		let created = false;
		class TrackingWorkspaceService extends mock<IGitHubEnvironmentWorkspaceService>() {
			constructor() {
				super();
				created = true;
			}
		}
		const instantiation = store.add(new TestInstantiationService(new ServiceCollection([
			IGitHubEnvironmentWorkspaceService,
			new SyncDescriptor(TrackingWorkspaceService),
		])));
		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkspace(): IWorkspace {
				return { id: 'test', uri: undefined, folders: [] };
			}
		});

		store.add(instantiation.createInstance(GitHubEnvironmentTerminalContribution));

		assert.strictEqual(created, true);
	});

	test('a normal editor window does not initialize terminal services', () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IGitHubEnvironmentWorkspaceService, new class extends mock<IGitHubEnvironmentWorkspaceService>() { });
		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkspace(): IWorkspace {
				return { id: 'test', uri: undefined, folders: [toWorkspaceFolder(URI.file('/local/repo'))] };
			}
		});
		store.add(instantiation.createInstance(GitHubEnvironmentTerminalContribution));
	});

	function fixture(options: { folders: URI[]; connections: IRemoteAgentHostConnectionInfo[]; statuses?: Record<string, EnvironmentConnectionState>; hostLabels?: Record<string, string> }) {
		const log: string[] = [];
		const entries = new Map<string, IAgentHostEntry>();
		const profiles = observableValue<readonly IAgentHostTerminalProfileInfo[]>('profiles', []);
		const connectionsChanged = store.add(new Emitter<void>());
		const displayNameChanged = store.add(new Emitter<string>());
		const foldersChanged = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const statuses = new Map(Object.entries(options.statuses ?? {}));
		let finishConnecting: ((connected: boolean) => void) | undefined;
		let finishReconnecting: ((connected: boolean) => void) | undefined;
		let folders = options.folders.map(toWorkspaceFolder);
		let connections = options.connections;
		const instantiation = store.add(new TestInstantiationService());

		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = foldersChanged.event;
			override getWorkspace(): IWorkspace {
				return { id: 'test', uri: undefined, folders };
			}
		});
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = connectionsChanged.event;
			override readonly onDidChangeConfiguredEntries = Event.None;
			override readonly onDidChangeDisplayName = displayNameChanged.event;
			override get configuredEntries() { return []; }
			override get connections() { return connections; }
			override getConnection(address: string) {
				return connections.some(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status)) ? new class extends mock<IAgentConnection>() { } : undefined;
			}
			override waitForConnection(address: string) {
				log.push(`wait for the connection to ${address === devbox ? 'the GitHub Environment' : address}`);
				return new Promise<IRemoteAgentHostConnectionInfo>((resolve, reject) => finishReconnecting = connected => connected ? resolve(connections[0]) : reject(new Error('Connection closed')));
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
			// Like the connector, whose state the status shows.
			override isConnected(authority: string) {
				const state = statuses.get(authority);
				return state === 'connected' || state === 'reconnecting';
			}
		});
		instantiation.stub(ILabelService, new class extends mock<ILabelService>() {
			override getHostLabel(_scheme: string, authority?: string): string {
				return options.hostLabels?.[authority ?? ''] ?? authority ?? '';
			}
		});

		store.add(instantiation.createInstance(GitHubEnvironmentTerminalContribution));
		return {
			log,
			entries,
			setStatus(address: string, state: EnvironmentConnectionState): void {
				const authority = agentHostAuthority(address);
				statuses.set(authority, state);
			},
			finishConnecting(connected: boolean): void {
				finishConnecting?.(connected);
			},
			finishReconnecting(connected: boolean): void {
				finishReconnecting?.(connected);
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

	test('an editor window opens terminals on the GitHub Environments of its folders, in their folder, and by default on the first folder', () => {
		const context = fixture({
			folders: [folderOn(offline, '/home/me/offline'), folderOn(devbox, '/C:/Users/me/repo')],
			connections: [
				connected(devbox, 'Harbor environment'),
				connected(other, 'Not in this window'),
				connected('ssh://buildbox', 'buildbox'),
				{ address: offline, name: 'Offline', status: RemoteAgentHostConnectionStatus.disconnected },
			],
			hostLabels: { [agentHostAuthority(offline)]: 'Offline', [agentHostAuthority(devbox)]: 'Harbor environment' },
		});
		context.log.push('-- the first folder\'s environment connects');
		context.setConnections([connected(devbox, 'Harbor environment'), connected(offline, 'Offline')]);
		context.setStatus(offline, 'connected');
		context.log.push('-- it disconnects');
		context.setConnections([connected(devbox, 'Harbor environment')]);
		context.setStatus(offline, 'disconnected');
		context.log.push('-- the GitHub Environment is renamed');
		context.rename(devbox, 'Other environment');
		context.log.push('-- the GitHub Environment disconnects too');
		context.setConnections([]);
		context.setStatus(devbox, 'disconnected');
		context.log.push('-- the GitHub Environment folders leave the window');
		context.setFolders([]);

		assert.deepStrictEqual(context.log, [
			'register Offline in /home/me/offline',
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Offline',
			'-- the first folder\'s environment connects',
			'-- it disconnects',
			'-- the GitHub Environment is renamed',
			'rename Harbor environment to Other environment',
			'-- the GitHub Environment disconnects too',
			'rename Other environment to Harbor environment',
			'-- the GitHub Environment folders leave the window',
			'unregister Offline',
			'unregister Harbor environment',
			'default profile no longer Offline',
		]);
	});

	test('keeps the configured terminal default in a workspace with local folders', () => {
		const context = fixture({
			folders: [folderOn(devbox, '/C:/Users/me/repo'), URI.file('/local/repo')],
			connections: [],
		});

		assert.deepStrictEqual(context.log, ['register GitHub Environment in /C:/Users/me/repo']);
	});

	test('uses the environment as the default terminal profile when its workspace authority differs in case', () => {
		const authority = agentHostAuthority(devbox);
		const context = fixture({
			folders: [folderOn(devbox, '/C:/Users/me/repo').with({ authority: authority.toUpperCase() })],
			connections: [],
			hostLabels: { [authority]: 'Harbor environment' },
		});

		assert.deepStrictEqual(context.log, [
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Harbor environment',
		]);
	});

	test('an editor window opens terminals on the GitHub Environment of its folder while it connects, waiting for the connection, and connects again for a terminal once it disconnects', async () => {
		const context = fixture({
			folders: [folderOn(devbox, '/C:/Users/me/repo')],
			connections: [],
			statuses: { [agentHostAuthority(devbox)]: 'connecting' },
			hostLabels: { [agentHostAuthority(devbox)]: 'Harbor environment' },
		});
		const waitForTerminal = async () => context.log.push(`terminal ${await context.entries.get(devbox)?.waitForConnection?.() ? 'opens' : 'does not open'}`);

		context.log.push('-- a terminal is requested and the environment connects');
		const terminal = waitForTerminal();
		context.setConnections([connected(devbox, 'Harbor environment')]);
		context.setStatus(devbox, 'connected');
		context.finishConnecting(true);
		await terminal;
		context.log.push('-- it reconnects');
		context.setConnections([{ address: devbox, name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.connecting }]);
		context.setStatus(devbox, 'reconnecting');
		context.log.push('-- a terminal is requested and the environment does not connect');
		const failedTerminal = waitForTerminal();
		context.finishConnecting(false);
		await failedTerminal;
		context.log.push('-- it disconnects');
		context.setConnections([{ address: devbox, name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.disconnected }]);
		context.setStatus(devbox, 'disconnected');
		context.log.push('-- a terminal is requested and the environment connects again');
		const reconnectedTerminal = waitForTerminal();
		context.setConnections([connected(devbox, 'Harbor environment')]);
		context.setStatus(devbox, 'connected');
		context.finishConnecting(true);
		await reconnectedTerminal;

		assert.deepStrictEqual(context.log, [
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Harbor environment',
			'-- a terminal is requested and the environment connects',
			`connect ${agentHostAuthority(devbox)}`,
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

	test('an editor window opens no terminal on the GitHub Environment of its folder through a connection that another part of the window made, until Mission Control admits the window', async () => {
		const context = fixture({
			folders: [folderOn(devbox, '/C:/Users/me/repo')],
			connections: [connected(devbox, 'Harbor environment')],
			statuses: { [agentHostAuthority(devbox)]: 'disconnected' },
		});
		const entry = context.entries.get(devbox)!;
		const openTerminal = () => context.log.push(`terminal ${entry.getConnection() ? 'opens' : 'does not open'} at once`);

		context.log.push('-- Mission Control turned the window down');
		openTerminal();
		const terminal = entry.waitForConnection!();
		context.finishConnecting(false);
		context.log.push(`terminal ${await terminal ? 'opens' : 'does not open'} after connecting again`);
		context.log.push('-- Mission Control admits the window');
		context.setStatus(devbox, 'connected');
		openTerminal();

		assert.deepStrictEqual(context.log, [
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Harbor environment',
			'-- Mission Control turned the window down',
			'terminal does not open at once',
			`connect ${agentHostAuthority(devbox)}`,
			'terminal does not open after connecting again',
			'-- Mission Control admits the window',
			'terminal opens at once',
		]);
	});

	test('a terminal requested while the connection to the GitHub Environment of its folder comes back opens once it is back', async () => {
		const reconnecting = { address: devbox, name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.reconnecting };
		const context = fixture({
			folders: [folderOn(devbox, '/C:/Users/me/repo')],
			connections: [reconnecting],
			statuses: { [agentHostAuthority(devbox)]: 'reconnecting' },
		});
		const waitForTerminal = async () => context.log.push(`terminal ${await context.entries.get(devbox)?.waitForConnection?.() ? 'opens' : 'does not open'}`);

		context.log.push('-- the connection comes back');
		const terminal = waitForTerminal();
		context.finishConnecting(true);
		await timeout(0);
		context.setConnections([connected(devbox, 'Harbor environment')]);
		context.finishReconnecting(true);
		await terminal;
		context.log.push('-- the connection drops again and does not come back');
		context.setConnections([reconnecting]);
		const failedTerminal = waitForTerminal();
		context.finishConnecting(true);
		await timeout(0);
		context.finishReconnecting(false);
		await failedTerminal;

		assert.deepStrictEqual(context.log, [
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Harbor environment',
			'-- the connection comes back',
			`connect ${agentHostAuthority(devbox)}`,
			'wait for the connection to the GitHub Environment',
			'terminal opens',
			'-- the connection drops again and does not come back',
			`connect ${agentHostAuthority(devbox)}`,
			'wait for the connection to the GitHub Environment',
			'terminal does not open',
		]);
	});

});
