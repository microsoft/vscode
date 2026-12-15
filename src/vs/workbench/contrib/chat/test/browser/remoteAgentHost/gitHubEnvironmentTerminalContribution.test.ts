/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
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
const workspace = folderOn(devbox, '/C:/Users/me/repo');

function folderOn(address: string, path: string): URI {
	return URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path });
}

suite('GitHubEnvironmentTerminalContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('instantiates the workspace connector but not terminal services in a local editor window', () => {
		let created = false;
		class TrackingWorkspaceService extends mock<IGitHubEnvironmentWorkspaceService>() {
			override readonly enabled = true;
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
				return { id: 'test', uri: undefined, folders: [toWorkspaceFolder(URI.file('/local/repo'))] };
			}
		});

		store.add(instantiation.createInstance(GitHubEnvironmentTerminalContribution));

		assert.strictEqual(created, true);
	});

	test('does not claim environment folders in the Agents window', () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IGitHubEnvironmentWorkspaceService, new class extends mock<IGitHubEnvironmentWorkspaceService>() {
			override readonly enabled = false;
		});
		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkspace(): IWorkspace {
				return { id: 'test', uri: undefined, folders: [toWorkspaceFolder(workspace)] };
			}
		});
		store.add(instantiation.createInstance(GitHubEnvironmentTerminalContribution));
	});

	function fixture(options: { folders?: URI[]; connections?: IRemoteAgentHostConnectionInfo[]; hostLabels?: Record<string, string> } = {}) {
		const log: string[] = [];
		const entries = new Map<string, IAgentHostEntry>();
		const profiles = observableValue<readonly IAgentHostTerminalProfileInfo[]>('profiles', []);
		const connectionsChanged = store.add(new Emitter<void>());
		const displayNameChanged = store.add(new Emitter<string>());
		const foldersChanged = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const admitted = new Set<string>();
		const connection = new class extends mock<IAgentConnection>() { };
		let admission: DeferredPromise<boolean>;
		let transport: DeferredPromise<IRemoteAgentHostConnectionInfo>;
		let folders = (options.folders ?? [workspace]).map(toWorkspaceFolder);
		let connections = options.connections ?? [];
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
				return connections.some(info => info.address === address && RemoteAgentHostConnectionStatus.isConnected(info.status)) ? connection : undefined;
			}
			override waitForConnection(address: string) {
				log.push(`wait ${address}`);
				transport = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
				return transport.p;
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
			override readonly enabled = true;
			override connect(authority: string) {
				log.push(`connect ${authority}`);
				admission = new DeferredPromise<boolean>();
				return admission.p;
			}
			override isConnected(authority: string) {
				return admitted.has(authority);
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
			entry: entries.get(devbox)!,
			admitted,
			connection,
			get admission() { return admission; },
			get transport() { return transport; },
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
			folders: [folderOn(offline, '/home/me/offline'), workspace],
			connections: [
				connected(devbox, 'Harbor environment'),
				connected(other, 'Not in this window'),
				connected('ssh://buildbox', 'buildbox'),
				{ address: offline, name: 'Offline', status: RemoteAgentHostConnectionStatus.disconnected },
			],
			hostLabels: { [agentHostAuthority(offline)]: 'Offline', [agentHostAuthority(devbox)]: 'Harbor environment' },
		});
		context.setConnections([connected(devbox, 'Harbor environment'), connected(offline, 'Offline')]);
		context.setConnections([connected(devbox, 'Harbor environment')]);
		context.rename(devbox, 'Other environment');
		context.setConnections([]);
		context.setFolders([]);

		assert.deepStrictEqual(context.log, [
			'register Offline in /home/me/offline',
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Offline',
			'rename Harbor environment to Other environment',
			'rename Other environment to Harbor environment',
			'unregister Offline',
			'unregister Harbor environment',
			'default profile no longer Offline',
		]);
	});

	test('keeps the configured terminal default in a workspace with local folders', () => {
		const context = fixture({ folders: [workspace, URI.file('/local/repo')] });

		assert.deepStrictEqual(context.log, ['register GitHub Environment in /C:/Users/me/repo']);
	});

	test('uses the environment as the default terminal profile when its workspace authority differs in case', () => {
		const authority = agentHostAuthority(devbox);
		const context = fixture({
			folders: [workspace.with({ authority: authority.toUpperCase() })],
			hostLabels: { [authority]: 'Harbor environment' },
		});

		assert.deepStrictEqual(context.log, [
			'register Harbor environment in /C:/Users/me/repo',
			'default profile Harbor environment',
		]);
	});

	test('waits for admission and retries after a failed connection', async () => {
		const context = fixture();
		const info = connected(devbox, 'Harbor environment');
		const open = async (succeeds: boolean) => {
			const pending = context.entry.waitForConnection!();
			if (succeeds) {
				context.setConnections([info]);
				context.admitted.add(workspace.authority);
			}
			await context.admission.complete(succeeds);
			return pending;
		};
		assert.strictEqual(await open(true), context.connection);
		context.setConnections([{ ...info, status: RemoteAgentHostConnectionStatus.connecting }]);
		assert.strictEqual(await open(false), undefined);
		context.setConnections([{ ...info, status: RemoteAgentHostConnectionStatus.disconnected }]);
		context.admitted.clear();
		assert.strictEqual(await open(true), context.connection);
	});

	test('does not use another connection until Mission Control admits the window', async () => {
		const context = fixture({ connections: [connected(devbox, 'Harbor environment')] });
		assert.strictEqual(context.entry.getConnection(), undefined);
		const pending = context.entry.waitForConnection!();
		await context.admission.complete(false);
		assert.strictEqual(await pending, undefined);
		context.admitted.add(workspace.authority);
		assert.strictEqual(context.entry.getConnection(), context.connection);
	});

	test('waits for the transport to recover and abandons the terminal if recovery fails', async () => {
		const info = connected(devbox, 'Harbor environment');
		const reconnecting = { ...info, status: RemoteAgentHostConnectionStatus.reconnecting };
		const context = fixture({ connections: [reconnecting] });
		context.admitted.add(workspace.authority);

		const pending = context.entry.waitForConnection!();
		await context.admission.complete(true);
		context.setConnections([info]);
		await context.transport.complete(info);
		assert.strictEqual(await pending, context.connection);

		context.setConnections([reconnecting]);
		const failed = context.entry.waitForConnection!();
		await context.admission.complete(true);
		await context.transport.error(new Error('Connection closed'));
		assert.strictEqual(await failed, undefined);
		assert.deepStrictEqual(context.log.slice(-4), [
			`connect ${workspace.authority}`, `wait ${devbox}`,
			`connect ${workspace.authority}`, `wait ${devbox}`,
		]);
	});

});
