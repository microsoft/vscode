/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getWindowId } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { mock, upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { INativeHostService } from '../../../platform/native/common/native.js';
import { IOpenedMainWindow, IOpenEmptyWindowOptions, IOpenWindowOptions, IWindowOpenable, isFolderToOpen, isWorkspaceToOpen } from '../../../platform/window/common/window.js';
import { constObservable } from '../../../base/common/observable.js';
import { isEqual } from '../../../base/common/resources.js';
import { hasKey } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { getChatSessionToOpenInEditor, OpenSessionInVSCodeAction, openSessionInVSCode, returnToVSCodeEditor, shouldShowReturnToVSCodeEditor } from '../../electron-browser/actions/vscodeActions.js';
import { IChat, ISession, ISessionFolder, SessionStatus } from '../../../workbench/services/sessions/common/session.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../../../workbench/contrib/sessions/test/browser/testSessionWorkspacesService.js';
import { ISessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { getEntryAddress, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostEntryType } from '../../../platform/agentHost/common/remoteAgentHostService.js';
import { Codicon } from '../../../base/common/codicons.js';
import { agentHostAuthority, agentHostConnectionLabelFormatter, agentHostLabelFormatter, toAgentHostUri } from '../../../platform/agentHost/common/agentHostUri.js';
import { IAgentHostSessionsProvider } from '../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvider } from '../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { LabelService } from '../../../workbench/services/label/common/labelService.js';
import { workbenchInstantiationService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { splitRecentLabel } from '../../../base/common/labels.js';
import { ILabelService } from '../../../platform/label/common/label.js';
import { TestInstantiationService } from '../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IAgentHostConnectionsService } from '../../../platform/agentHost/common/agentHostConnectionsService.js';
import { remoteAgentHostSessionTypeId } from '../../../platform/agentHost/common/agentHostSessionType.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IRemoteAgentHostLocationPreferenceService, RemoteAgentHostLocationPreference } from '../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { PathStyle } from '../../../platform/agentHost/common/state/protocol/common/commands.js';
import { ISSHAgentHostConnection, ISSHRemoteAgentHostService } from '../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { ITunnelAgentHostService, TunnelGatewayServerType } from '../../../platform/agentHost/common/tunnelAgentHost.js';
import { IGitHubEnvironmentDevTunnelService } from '../../../platform/agentHost/common/missionControlEnvironment.js';
import { NullGitHubEnvironmentDevTunnelService } from '../../../platform/agentHost/test/common/testGitHubEnvironmentDevTunnelService.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IProgressService } from '../../../platform/progress/common/progress.js';
import { JSON_RPC_INTERNAL_ERROR, ProtocolError } from '../../../platform/agentHost/common/state/sessionProtocol.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';

suite('VS Code Actions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let labelService: LabelService;
	let notifications: string[];
	let handoffEvents: unknown[];

	setup(() => {
		instantiationService = workbenchInstantiationService(undefined, disposables);
		labelService = disposables.add(instantiationService.createInstance(LabelService));
		instantiationService.stub(ILabelService, labelService);
		instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({ getProvider: () => undefined }));
		instantiationService.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() { }());
		instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({ resolveSessionResourceIdentity: () => undefined }));
		instantiationService.stub(IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference: () => undefined }));
		instantiationService.stub(ISSHRemoteAgentHostService, upcastPartial<ISSHRemoteAgentHostService>({ connections: [] }));
		instantiationService.stub(ITunnelAgentHostService, upcastPartial<ITunnelAgentHostService>({ getSelectedServerType: () => undefined }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IGitHubEnvironmentDevTunnelService, new NullGitHubEnvironmentDevTunnelService());
		notifications = [];
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ info: message => { notifications.push(String(message)); } }));
		handoffEvents = [];
		instantiationService.stub(ITelemetryService, upcastPartial<ITelemetryService>({
			publicLog2: (eventName, data) => {
				if (eventName === 'missionControlEditorHandoff') {
					handoffEvents.push(data);
				}
			},
		}));
	});

	test('shows return action only when there is no other main window', () => {
		const currentWindow = createWindow(1);
		const otherWindow = createWindow(2);

		assert.deepStrictEqual({
			onlyAgentsWindow: shouldShowReturnToVSCodeEditor([currentWindow], currentWindow.id),
			agentsWindowNotListed: shouldShowReturnToVSCodeEditor([], currentWindow.id),
			otherWindowOpen: shouldShowReturnToVSCodeEditor([currentWindow, otherWindow], currentWindow.id),
			onlyOtherWindowListed: shouldShowReturnToVSCodeEditor([otherWindow], currentWindow.id),
		}, {
			onlyAgentsWindow: true,
			agentsWindowNotListed: true,
			otherWindowOpen: false,
			onlyOtherWindowListed: false,
		});
	});

	test('opens an editor window before closing the Agents window', async () => {
		const calls: string[] = [];
		const nativeHostService = new class extends mock<INativeHostService>() {
			override async openWindow(): Promise<void> {
				calls.push('open');
			}
			override async closeWindow(options?: { targetWindowId?: number }): Promise<void> {
				calls.push(`close:${options?.targetWindowId}`);
			}
		}();

		await returnToVSCodeEditor(nativeHostService, 7);

		assert.deepStrictEqual(calls, ['open', 'close:7']);
	});

	test('only transfers materialized sessions to the editor window', () => {
		const provisional = createSession('provisional', false);
		const materialized = createSession('materialized', true);

		// Created per the provider's status: a draft carries no flag that says it is one.
		assert.deepStrictEqual({
			provisional: getChatSessionToOpenInEditor(provisional)?.toString(),
			provisionalChat: getChatSessionToOpenInEditor(provisional, provisional.mainChat.get())?.toString(),
			materialized: getChatSessionToOpenInEditor(materialized)?.toString(),
			materializedChat: getChatSessionToOpenInEditor(materialized, materialized.mainChat.get())?.toString(),
			missing: getChatSessionToOpenInEditor(undefined),
		}, {
			provisional: undefined,
			provisionalChat: undefined,
			materialized: 'test:/materialized',
			materializedChat: 'test:/materialized/chat',
			missing: undefined,
		});
	});

	test('opens every active chat workspace folder in one editor window', async () => {
		const calls: { folders?: { uri: string; label: string | undefined }[]; forceNewWindow?: boolean; chatSessionToOpen?: string }[] = [];
		const nativeHostService = new class extends mock<INativeHostService>() {
			override async getWindows(): Promise<IOpenedMainWindow[]> {
				return [];
			}
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
				calls.push({
					folders: Array.isArray(toOpen) ? toOpen.filter(isFolderToOpen).map(openable => ({ uri: openable.folderUri.toString(), label: openable.label })) : undefined,
					forceNewWindow: options?.forceNewWindow,
					chatSessionToOpen: options?.chatSessionToOpen?.toString(),
				});
			}
		}();
		const session = createSession('multi-folder', true, [URI.file('/repo-b'), URI.file('/repo-c')]);

		instantiationService.stub(INativeHostService, nativeHostService);
		await instantiationService.invokeFunction(openSessionInVSCode, session);

		assert.deepStrictEqual(calls, [{
			folders: [{ uri: 'file:///repo-b', label: undefined }, { uri: 'file:///repo-c', label: undefined }],
			forceNewWindow: true,
			chatSessionToOpen: 'test:/multi-folder',
		}]);
	});

	test('opens the workspace file a session was created in while it has the session\'s folders', async () => {
		const alpha = URI.file('/work/alpha');
		const beta = URI.file('/work/beta');
		const gamma = URI.file('/work/gamma');
		const workspaceFile = (name: string) => URI.file(`/work/${name}.code-workspace`);
		// The catalogue as the Agents window last read it, which can be behind the files
		const workspaces: IRecentSessionWorkspace[] = ['ab', 'renamed', 'edited', 'deleted', 'partial'].map(name => ({ uri: workspaceFile(name), name, folders: [alpha, beta], owned: true, ...(name === 'renamed' ? { previousUris: [workspaceFile('old')] } : {}) }));
		workspaces.push({ uri: workspaceFile('a'), name: 'a', folders: [alpha], owned: true });
		// The folders read from each file, and whether folder entries in it, such as paths on a remote, were not read
		const files: [URI, URI[], boolean?][] = [[workspaceFile('ab'), [alpha, beta]], [workspaceFile('a'), [alpha]], [workspaceFile('renamed'), [alpha, beta]], [workspaceFile('edited'), [alpha, beta, gamma]], [workspaceFile('removed'), [alpha, beta]], [workspaceFile('partial'), [alpha, beta], true]];
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService(workspaces, true, {
			resolveWorkspaceFile: async uri => {
				const [, folders, skippedFolders] = files.find(([file]) => isEqual(file, uri)) ?? [];
				if (!folders) {
					throw new Error('File not found');
				}
				return { uri, name: uri.path, folders, owned: true, skippedFolders: !!skippedFolders };
			},
		}));
		const calls: { open: string[]; forceNewWindow?: boolean; chat?: string }[] = [];
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async getWindows(): Promise<IOpenedMainWindow[]> {
				return [];
			}
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
				calls.push({
					open: Array.isArray(toOpen) ? toOpen.map(openable => isWorkspaceToOpen(openable) ? `workspace ${openable.workspaceUri.path}` : isFolderToOpen(openable) ? `folder ${openable.folderUri.path}` : 'other') : [],
					forceNewWindow: options?.forceNewWindow,
					chat: options?.chatSessionToOpen?.toString(),
				});
			}
		}());
		const folder = (root: URI, workingDirectory = root): ISessionFolder => ({ root, workingDirectory, name: root.path, description: undefined });
		const session = createSession('session', true, [alpha]);

		const results: Record<string, { open: string[]; forceNewWindow?: boolean; chat?: string }> = {};
		for (const [name, file, folders] of [
			['same folders', 'ab', [folder(alpha), folder(beta)]],
			['same folders in another order', 'ab', [folder(beta), folder(alpha)]],
			['one folder', 'a', [folder(alpha)]],
			['renamed workspace', 'old', [folder(alpha), folder(beta)]],
			['chat added a folder', 'ab', [folder(alpha), folder(beta), folder(gamma)]],
			['workspace file has another folder now', 'edited', [folder(alpha), folder(beta)]],
			['workspace file deleted', 'deleted', [folder(alpha), folder(beta)]],
			['workspace file has a folder that was not read', 'partial', [folder(alpha), folder(beta)]],
			['workspace no longer known', 'removed', [folder(alpha), folder(beta)]],
			['worktree', 'ab', [folder(alpha, URI.file('/work/alpha.worktrees/session')), folder(beta)]],
		] satisfies [string, string, ISessionFolder[]][]) {
			const chat = upcastPartial<IChat>({
				resource: URI.parse('test:/chat'),
				workspace: constObservable({
					...session.mainChat.get().workspace.get()!,
					folders,
					workspaceConfig: { uri: workspaceFile(file), name: file, folders: [alpha, beta] },
				}),
			});
			await instantiationService.invokeFunction(openSessionInVSCode, session, chat);
			results[name] = calls.pop()!;
		}

		const workspace = (name: string) => ({ open: [`workspace /work/${name}.code-workspace`], forceNewWindow: true, chat: 'test:/chat' });
		const folders = (...paths: string[]) => ({ open: paths.map(path => `folder ${path}`), forceNewWindow: true, chat: 'test:/chat' });
		assert.deepStrictEqual(results, {
			'same folders': workspace('ab'),
			'same folders in another order': workspace('ab'),
			'one folder': workspace('a'),
			'renamed workspace': workspace('renamed'),
			'chat added a folder': folders('/work/alpha', '/work/beta', '/work/gamma'),
			'workspace file has another folder now': folders('/work/alpha', '/work/beta'),
			'workspace file deleted': folders('/work/alpha', '/work/beta'),
			'workspace file has a folder that was not read': folders('/work/alpha', '/work/beta'),
			'workspace no longer known': folders('/work/alpha', '/work/beta'),
			'worktree': folders('/work/alpha.worktrees/session', '/work/beta'),
		});
	});

	test('focuses an editor window whose workspace has exactly the session\'s folders', async () => {
		const alpha = URI.file('/work/alpha');
		const beta = URI.file('/work/beta');
		const gamma = URI.file('/work/gamma');
		const untitled = (id: string) => URI.file(`/user-data/Workspaces/${id}/workspace.json`);
		const saved = URI.file('/work/ab.code-workspace');
		const files: [URI, URI[], boolean?][] = [[untitled('ab'), [alpha, beta]], [untitled('abg'), [alpha, beta, gamma]], [untitled('ag'), [alpha, gamma]], [untitled('bg-and-remote'), [beta, gamma], true], [saved, [alpha, beta]]];
		const workspaceWindow = (id: number, workspace: string): IOpenedMainWindow => ({ ...createWindow(id), workspace: { id: workspace, configPath: untitled(workspace) } });
		const windows: IOpenedMainWindow[] = [
			workspaceWindow(getWindowId(mainWindow), 'ag'),
			workspaceWindow(2, 'abg'),
			workspaceWindow(3, 'unreadable'),
			workspaceWindow(4, 'ab'),
			workspaceWindow(6, 'bg-and-remote'),
			{ ...createWindow(5), workspace: { id: 'alpha', uri: alpha } },
		];
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([{ uri: saved, name: 'ab', folders: [alpha, beta], owned: true }], true, {
			resolveWorkspaceFile: async uri => {
				const [, folders, skippedFolders] = files.find(([file]) => isEqual(file, uri)) ?? [];
				if (!folders) {
					throw new Error('File not found');
				}
				return { uri, name: uri.path, folders, owned: true, skippedFolders: !!skippedFolders };
			},
		}));
		const calls: { open: string[]; forceNewWindow?: boolean; chat?: string }[] = [];
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async getWindows(): Promise<IOpenedMainWindow[]> {
				return windows;
			}
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
				calls.push({
					open: Array.isArray(toOpen) ? toOpen.map(openable => isWorkspaceToOpen(openable) ? `workspace ${openable.workspaceUri.path}` : isFolderToOpen(openable) ? `folder ${openable.folderUri.path}` : 'other') : [],
					forceNewWindow: options?.forceNewWindow,
					chat: options?.chatSessionToOpen?.toString(),
				});
			}
		}());
		const session = createSession('session', true, [alpha]);

		const results: Record<string, { open: string[]; forceNewWindow?: boolean; chat?: string }> = {};
		for (const [name, folders, workspaceFile] of [
			['same folders in another order', [beta, alpha], undefined],
			['three folders', [alpha, beta, gamma], undefined],
			['only the Agents window has the folders', [alpha, gamma], undefined],
			['a window has the folders and one that was not read', [beta, gamma], undefined],
			['one folder', [alpha], undefined],
			['workspace file the session was created in', [alpha, beta], saved],
		] satisfies [string, URI[], URI | undefined][]) {
			const chat = upcastPartial<IChat>({
				resource: URI.parse('test:/chat'),
				workspace: constObservable({
					...session.mainChat.get().workspace.get()!,
					folders: folders.map(folder => ({ root: folder, workingDirectory: folder, name: folder.path, description: undefined })),
					workspaceConfig: workspaceFile && { uri: workspaceFile, name: 'ab', folders: [alpha, beta] },
				}),
			});
			await instantiationService.invokeFunction(openSessionInVSCode, session, chat);
			results[name] = calls.pop()!;
		}

		const open = (...open: string[]) => ({ open, forceNewWindow: true, chat: 'test:/chat' });
		assert.deepStrictEqual(results, {
			'same folders in another order': open('workspace /user-data/Workspaces/ab/workspace.json'),
			'three folders': open('workspace /user-data/Workspaces/abg/workspace.json'),
			'only the Agents window has the folders': open('folder /work/alpha', 'folder /work/gamma'),
			'a window has the folders and one that was not read': open('folder /work/beta', 'folder /work/gamma'),
			'one folder': open('folder /work/alpha'),
			'workspace file the session was created in': open('workspace /work/ab.code-workspace'),
		});
	});

	test('opens an empty local editor window without a remote session workspace', async () => {
		const calls: (IOpenEmptyWindowOptions | IWindowOpenable[] | undefined)[] = [];
		const nativeHostService = new class extends mock<INativeHostService>() {
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]): Promise<void> {
				calls.push(toOpen);
			}
		}();

		instantiationService.stub(INativeHostService, nativeHostService);
		await instantiationService.invokeFunction(openSessionInVSCode, undefined);
		await instantiationService.invokeFunction(openSessionInVSCode, createSession('no-workspace', true));
		await instantiationService.invokeFunction(openSessionInVSCode, createSession('empty-workspace', true, []));

		assert.deepStrictEqual(calls, [undefined, undefined, undefined]);
	});

	for (const [connection, remoteAuthority] of [
		[{ type: RemoteAgentHostEntryType.SSH, address: 'test:host', hostName: 'host', sshConfigHost: 'my-ssh-host' }, 'ssh-remote+my-ssh-host'],
		[{ type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'host', clusterId: 'region' }, 'tunnel+host.region'],
		[{ type: RemoteAgentHostEntryType.WSL, address: 'test:host', distro: 'Ubuntu' }, 'wsl+Ubuntu'],
		[{ type: RemoteAgentHostEntryType.CloudSandbox, address: 'test:host', environmentId: 'environment' }, undefined],
		[{ type: RemoteAgentHostEntryType.WebSocket, address: 'test:host' }, undefined],
	] satisfies [IRemoteAgentHostEntry['connection'], string | undefined][]) {
		test(`opens an empty ${remoteAuthority ? 'remote' : 'local'} editor for a folderless ${connection.type} chat`, async () => {
			const calls: { toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]; options?: IOpenWindowOptions }[] = [];
			const provider: ISessionsProvider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-test', remoteAddress: 'test:host' });
			instantiationService.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>() => provider as T });
			instantiationService.stub(IRemoteAgentHostService, { getEntryByAddress: () => ({ name: 'Remote host', connection }) });
			instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
				override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
					calls.push({ toOpen, options });
				}
			}());

			await instantiationService.invokeFunction(openSessionInVSCode, createSession('no-workspace', true));
			await instantiationService.invokeFunction(openSessionInVSCode, createSession('empty-workspace', true, []));
			await instantiationService.invokeFunction(
				openSessionInVSCode,
				createSession('parent', true, [toAgentHostUri(URI.file('/remote/project'), agentHostAuthority('test:host'))]),
				createSession('nested', true).mainChat.get(),
			);

			const toOpen = remoteAuthority ? { remoteAuthority } : undefined;
			assert.deepStrictEqual(calls, [
				{ toOpen, options: undefined },
				{ toOpen, options: undefined },
				{ toOpen, options: undefined },
			]);
		});
	}

	test('opens the clicked nested chat and its workspace instead of the active chat', async () => {
		const calls: { folders: string[]; chat: string | undefined }[] = [];
		const session = createSession('parent', true, [URI.file('/active')]);
		const folder = URI.file('/nested');
		const chat = upcastPartial<IChat>({
			resource: URI.parse('test:/nested-chat'),
			workspace: constObservable({
				...session.mainChat.get().workspace.get()!,
				folders: [{ root: folder, workingDirectory: folder, name: 'nested', description: undefined }],
			}),
		});
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
				calls.push({
					folders: Array.isArray(toOpen) ? toOpen.filter(isFolderToOpen).map(folder => folder.folderUri.toString()) : [],
					chat: options?.chatSessionToOpen?.toString(),
				});
			}
		}());

		await instantiationService.invokeFunction(openSessionInVSCode, session, chat);

		assert.deepStrictEqual(calls, [{ folders: ['file:///nested'], chat: 'test:/nested-chat' }]);
	});

	for (const folders of [
		[toAgentHostUri(URI.file('C:\\Users\\test\\project'), agentHostAuthority('cloudsandbox:environment'))],
		[URI.file('/local/project'), toAgentHostUri(URI.file('/remote/project'), agentHostAuthority('ws:host'))],
	]) {
		test(`opens only an empty new Editor for unsupported remote folders (${folders.length} folders)`, async () => {
			const calls: { toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]; options?: IOpenWindowOptions }[] = [];
			const session = createSession('unsupported', true, folders);
			const provider: ISessionsProvider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-test', remoteAddress: 'cloudsandbox:environment' });
			instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
				override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
					calls.push({ toOpen, options });
				}
			}());
			instantiationService.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>() => provider as T });
			instantiationService.stub(IRemoteAgentHostService, {
				getEntryByAddress: () => ({
					name: 'Windows dev box',
					connection: { type: RemoteAgentHostEntryType.CloudSandbox, address: 'cloudsandbox:environment', environmentId: 'environment', environmentKind: 'user-local' },
				}),
			});
			await instantiationService.invokeFunction(openSessionInVSCode, session);
			assert.deepStrictEqual({
				calls,
				session: session.resource.toString(),
				folders: session.mainChat.get().workspace.get()?.folders.map(folder => folder.workingDirectory.toString()),
			}, {
				calls: [{ toOpen: { remoteAuthority: null }, options: undefined }],
				session: 'test:/unsupported',
				folders: folders.map(folder => folder.toString()),
			});
		});
	}

	function stubGitHubEnvironment(): { authority: string; calls: { toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]; options?: IOpenWindowOptions }[] } {
		const address = 'cloudsandbox:environment';
		const calls: { toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]; options?: IOpenWindowOptions }[] = [];
		const provider: ISessionsProvider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-test', remoteAddress: address });
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async getWindows(): Promise<IOpenedMainWindow[]> {
				return [];
			}
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
				calls.push({ toOpen, options });
			}
		}());
		instantiationService.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>() => provider as T });
		instantiationService.stub(IRemoteAgentHostService, {
			getEntryByAddress: () => ({
				name: 'Windows dev box',
				connection: { type: RemoteAgentHostEntryType.CloudSandbox, address, environmentId: 'environment', environmentKind: 'user-local' },
			}),
		});
		return { authority: agentHostAuthority(address), calls };
	}

	function openThroughAction(session: ISession, chat = session.mainChat.get()): Promise<void> {
		return instantiationService.invokeFunction(accessor => new OpenSessionInVSCodeAction().run(accessor, { session, chat }));
	}

	test('explains instead of opening an empty editor window for a folderless GitHub Environment chat', async () => {
		const { authority, calls } = stubGitHubEnvironment();

		await openThroughAction(createSession('no-workspace', true));
		await openThroughAction(createSession('parent', true, [toAgentHostUri(URI.file('/remote/project'), authority)]), createSession('nested', true, []).mainChat.get());

		const noFolder = { outcome: 'noFolder', folderCount: 0, openedWorkspaceFile: false, sessionIncluded: false };
		assert.deepStrictEqual({ calls, notifications, handoffEvents }, {
			calls: [],
			notifications: ['This chat has no folder to open in an editor window.', 'This chat has no folder to open in an editor window.'],
			handoffEvents: [noFolder, noFolder],
		});
	});

	test('opens a GitHub Environment chat with its folder in an editor window that connects to the environment', async () => {
		const { authority, calls } = stubGitHubEnvironment();
		const folder = toAgentHostUri(URI.from({ scheme: 'file', path: '/c:/Users/test/project' }), authority.toUpperCase());
		const resource = URI.from({ scheme: remoteAgentHostSessionTypeId(authority, 'copilotcli'), path: '/remote', fragment: 'chat' });
		disposables.add(labelService.registerFormatter(agentHostConnectionLabelFormatter(authority, 'Windows dev box', PathStyle.Windows)));
		instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({
			resolveSessionResourceIdentity: () => ({ connectionAuthority: authority, backendSession: resource.with({ scheme: 'copilotcli', fragment: '' }) }),
		}));
		const session = createSession('environment', true, [folder]);

		await openThroughAction(session, upcastPartial<IChat>({ resource, workspace: session.mainChat.get().workspace }));

		assert.deepStrictEqual({
			calls: calls.map(call => ({
				folders: Array.isArray(call.toOpen) ? call.toOpen.filter(isFolderToOpen).map(openable => ({ uri: openable.folderUri.toString(), label: openable.label })) : call.toOpen,
				forceNewWindow: call.options?.forceNewWindow,
				chatSessionToOpen: call.options?.chatSessionToOpen?.toString(),
			})),
			notifications,
			handoffEvents,
		}, {
			calls: [{
				folders: [{ uri: folder.toString(), label: 'C:\\Users\\test\\project [Windows dev box]' }],
				forceNewWindow: true,
				chatSessionToOpen: resource.toString(),
			}],
			notifications: [],
			handoffEvents: [{ outcome: 'opened', folderCount: 1, openedWorkspaceFile: false, sessionIncluded: true }],
		});
	});

	for (const folders of [
		[toAgentHostUri(URI.file('/remote/project'), agentHostAuthority('cloudsandbox:environment')), URI.file('/local/project')],
		[toAgentHostUri(URI.file('/remote/project'), agentHostAuthority('cloudsandbox:other'))],
	]) {
		test(`does not open a GitHub Environment chat's folders as they are when one is not on the environment (${folders.length} folders)`, async () => {
			const { calls } = stubGitHubEnvironment();

			await openThroughAction(createSession('elsewhere', true, folders));

			// The Dev Tunnel flow instead, which opens an empty editor window as the computer can't be shared through one
			assert.deepStrictEqual({ calls, notifications, handoffEvents }, {
				calls: [{ toOpen: { remoteAuthority: null }, options: undefined }],
				notifications: [],
				handoffEvents: [],
			});
		});
	}

	const askedToShare = `confirm: Share 'Laptop' through a Dev Tunnel?`;
	const askedToRequestSignIn = `confirm: Ask VS Code on 'Laptop' to sign in to Dev Tunnels?`;
	const openedThroughTunnel = 'open: vscode-remote://tunnel%2Blaptop/home/me/project';
	const signInRequired = new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'No sign-in', { reason: 'signInRequired', canRequestSignIn: true });
	for (const [name, availability, existingTunnel, confirms, shareError, requestSignInError, expected] of [
		['shares the computer through a Dev Tunnel after asking', 'available', undefined, [true], undefined, undefined, [askedToShare, 'share', openedThroughTunnel]],
		['reuses the Dev Tunnel the computer is shared through', 'available', { name: 'laptop', tunnelId: 'tunnel' }, [true], undefined, undefined, [openedThroughTunnel]],
		['opens nothing when the user declines', 'available', undefined, [false], undefined, undefined, [askedToShare]],
		['explains in its own words why the computer could not be shared', 'available', undefined, [true], new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'No window', { reason: 'noWindow' }), undefined, [
			askedToShare,
			'share',
			`error: Couldn't share 'Laptop' through a Dev Tunnel: No VS Code window is open on 'Laptop'. Open VS Code on 'Laptop', then try again.`,
		]],
		['reports an error without a known reason as is', 'available', undefined, [true], new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'Busy'), undefined, [askedToShare, 'share', `error: Couldn't share 'Laptop' through a Dev Tunnel: Busy`]],
		['asks the computer to sign in to Dev Tunnels when it has no sign-in', 'available', undefined, [true, true], signInRequired, undefined, [
			askedToShare,
			'share',
			askedToRequestSignIn,
			'request sign-in',
			`info: VS Code on 'Laptop' now asks to sign in to Dev Tunnels. After signing in on 'Laptop', try again here.`,
		]],
		['does not ask the computer to sign in when the user declines', 'available', undefined, [true, false], new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'Rejected', { reason: 'signInRejected', canRequestSignIn: true }), undefined, [
			askedToShare,
			'share',
			askedToRequestSignIn,
		]],
		['explains why the computer could not be asked to sign in', 'available', undefined, [true, true], signInRequired, new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'No window', { reason: 'noWindow' }), [
			askedToShare,
			'share',
			askedToRequestSignIn,
			'request sign-in',
			`error: Couldn't ask VS Code on 'Laptop' to sign in to Dev Tunnels: No VS Code window is open on 'Laptop'. Open VS Code on 'Laptop', then try again.`,
		]],
		['explains how to sign in on a computer whose agent host cannot be asked to', 'available', undefined, [true], new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'No sign-in', { reason: 'signInRequired' }), undefined, [
			askedToShare,
			'share',
			`error: Couldn't share 'Laptop' through a Dev Tunnel: VS Code on 'Laptop' has no Dev Tunnels sign-in for the GitHub account that 'Laptop' is shared with. On 'Laptop', run 'Remote Tunnels: Turn on Remote Tunnel Access...' from the Command Palette and sign in with that account, then try again.`,
		]],
		['explains that its agent host does not support it', 'unsupported', undefined, [true], undefined, undefined, [
			`error: Can't open folders on 'Laptop' in an editor window. Editor windows can't connect through GitHub environments, and the agent host on 'Laptop' doesn't support sharing 'Laptop' through a Dev Tunnel.`,
		]],
		['explains that it needs a connection', 'disconnected', undefined, [true], undefined, undefined, [
			`error: Can't open folders on 'Laptop' in an editor window while the Agents window isn't connected to 'Laptop'. Connect to 'Laptop', then try again.`,
		]],
	] as const) {
		test(`opens the folders of a GitHub environment's session through a Dev Tunnel: ${name}`, async () => {
			const calls: string[] = [];
			const answers = [...confirms];
			const folders = [toAgentHostUri(URI.file('/home/me/project'), agentHostAuthority('cloudsandbox:environment'))];
			const provider: ISessionsProvider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-test', label: 'Laptop', remoteAddress: 'cloudsandbox:environment' });
			instantiationService.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>() => provider as T });
			instantiationService.stub(IRemoteAgentHostService, {
				getEntryByAddress: () => ({ name: 'Laptop', connection: { type: RemoteAgentHostEntryType.CloudSandbox, address: 'cloudsandbox:environment', environmentId: 'environment', environmentKind: 'user-local' } }),
			});
			instantiationService.stub(IGitHubEnvironmentDevTunnelService, upcastPartial<IGitHubEnvironmentDevTunnelService>({
				getSharingAvailability: () => availability,
				getTunnel: () => existingTunnel,
				share: async () => {
					calls.push('share');
					if (shareError) {
						throw shareError;
					}
					return { name: 'laptop', tunnelId: 'tunnel' };
				},
				requestSignIn: async () => {
					calls.push('request sign-in');
					if (requestSignInError) {
						throw requestSignInError;
					}
				},
			}));
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({
				error: message => { calls.push(`error: ${message}`); },
				info: message => { calls.push(`info: ${message}`); },
			}));
			instantiationService.stub(IDialogService, upcastPartial<IDialogService>({
				confirm: async confirmation => {
					calls.push(`confirm: ${confirmation.message}`);
					return { confirmed: answers.shift()! };
				},
			}));
			instantiationService.stub(IProgressService, upcastPartial<IProgressService>({ withProgress: (_options, task) => task({ report: () => { } }) }));
			instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
				override async getWindows(): Promise<IOpenedMainWindow[]> {
					return [];
				}
				override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]): Promise<void> {
					calls.push(`open: ${Array.isArray(toOpen) ? toOpen.filter(isFolderToOpen).map(folder => folder.folderUri.toString()).join(', ') : 'empty'}`);
				}
			}());

			await instantiationService.invokeFunction(openSessionInVSCode, createSession('environment-session', true, folders));

			assert.deepStrictEqual(calls, expected);
		});
	}

	for (const [connection, selectedServerType, preference] of [
		[{ type: RemoteAgentHostEntryType.SSH, address: 'ssh:host', hostName: 'host', sshConfigHost: 'host' }, 'standalone', undefined],
		[{ type: RemoteAgentHostEntryType.SSH, address: 'ssh:host', hostName: 'host', sshConfigHost: 'host' }, 'editor', undefined],
		[{ type: RemoteAgentHostEntryType.SSH, address: 'ssh:host', hostName: 'host', sshConfigHost: 'host' }, 'editor', 'editor'],
		[{ type: RemoteAgentHostEntryType.SSH, address: 'ssh:host', hostName: 'host', sshConfigHost: 'host' }, 'editor', 'dedicated'],
		[{ type: RemoteAgentHostEntryType.SSH, address: 'ssh:host', hostName: 'host', sshConfigHost: 'host' }, undefined, undefined],
		[{ type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'host', clusterId: 'region' }, 'standalone', undefined],
		[{ type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'host', clusterId: 'region' }, 'editor', undefined],
		[{ type: RemoteAgentHostEntryType.WSL, address: 'wsl:Ubuntu', distro: 'Ubuntu' }, undefined, undefined],
		[{ type: RemoteAgentHostEntryType.DevContainer, address: 'devcontainer:host', hostPath: '/source/project' }, undefined, undefined],
		[{ type: RemoteAgentHostEntryType.DevContainer, address: 'devcontainer:environment', environmentId: 'environment', volume: { volumeName: 'ubuntu', folder: 'ubuntu' }, hostAuthority: 'ssh-remote+build' }, undefined, undefined],
	] satisfies [IRemoteAgentHostEntry['connection'], TunnelGatewayServerType | undefined, RemoteAgentHostLocationPreference | undefined][]) {
		test(`preserves supported ${connection.type}${hasKey(connection, { environmentId: true }) ? ' environment' : ''} workspace and hands off chats from shared hosts (${selectedServerType ?? 'unspecified'}, ${preference ?? 'no preference'})`, async () => {
			const calls: { folders?: { uri: URI; label: string | undefined }[]; options?: IOpenWindowOptions }[] = [];
			const entry: IRemoteAgentHostEntry = { name: 'Remote host', connection };
			const address = getEntryAddress(entry);
			const folder = toAgentHostUri(URI.file('/remote/project'), agentHostAuthority(address));
			const provider: ISessionsProvider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-test', remoteAddress: address });
			const formatter = agentHostLabelFormatter(folder.authority, PathStyle.Posix);
			disposables.add(labelService.registerFormatter({
				...formatter,
				formatting: { ...formatter.formatting, workspaceSuffix: entry.name },
			}));
			instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
				override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions): Promise<void> {
					calls.push({ folders: Array.isArray(toOpen) ? toOpen.filter(isFolderToOpen).map(openable => ({ uri: openable.folderUri, label: openable.label })) : undefined, options });
				}
			}());
			instantiationService.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>() => provider as T });
			instantiationService.stub(IRemoteAgentHostService, { getEntryByAddress: () => entry });
			instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({
				resolveSessionResourceIdentity: resource => ({ connectionAuthority: folder.authority, backendSession: resource.with({ scheme: 'copilotcli', fragment: '' }) }),
			}));
			instantiationService.stub(IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference: key => key === address ? preference : undefined }));
			instantiationService.stub(ISSHRemoteAgentHostService, upcastPartial<ISSHRemoteAgentHostService>({
				connections: [
					upcastPartial<ISSHAgentHostConnection>({ localAddress: 'ssh:another-host', serverType: 'editor' }),
					upcastPartial<ISSHAgentHostConnection>({ localAddress: address, serverType: selectedServerType }),
				],
			}));
			instantiationService.stub(ITunnelAgentHostService, upcastPartial<ITunnelAgentHostService>({ getSelectedServerType: () => selectedServerType }));
			const resource = URI.from({ scheme: remoteAgentHostSessionTypeId(folder.authority, 'copilotcli'), path: '/remote', fragment: 'chat' });
			await instantiationService.invokeFunction(openSessionInVSCode, createSession('remote', true, [folder], resource));
			const sharesAgentHost = selectedServerType !== 'editor' || preference === 'editor';
			assert.deepStrictEqual({
				folders: calls[0].folders?.map(folder => ({ scheme: folder.uri.scheme, path: folder.uri.path, label: folder.label, title: folder.label && splitRecentLabel(folder.label).name })),
				options: calls[0].options,
				notifications,
			}, {
				folders: [{ scheme: 'vscode-remote', path: '/remote/project', label: '/remote/project [Remote host]', title: 'project [Remote host]' }],
				options: { forceNewWindow: true, chatSessionToOpen: sharesAgentHost ? URI.from({ scheme: 'agent-host-copilotcli', path: '/remote', fragment: 'chat' }) : undefined },
				notifications: sharesAgentHost ? [] : ['The session\'s folder was opened in a new editor window, but the session can\'t be opened there. This window is connected to a different agent host on the remote machine than the one its editor windows use.'],
			});
		});
	}

	test('preserves Windows remote labels for every folder opened through a tunnel', async () => {
		const calls: { uri: URI; label: string | undefined; title: string | undefined }[][] = [];
		const authority = agentHostAuthority('test:host');
		const folders = ['/c:/remote/project', '/d:/other/repository'].map(path => toAgentHostUri(URI.from({ scheme: 'file', path }), authority));
		const formatter = agentHostLabelFormatter(authority, PathStyle.Windows);
		disposables.add(labelService.registerFormatter({
			...formatter,
			formatting: { ...formatter.formatting, workspaceSuffix: 'Windows dev box' },
		}));
		const provider: ISessionsProvider = upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-test', remoteAddress: 'test:host' });
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]): Promise<void> {
				calls.push(Array.isArray(toOpen) ? toOpen.filter(isFolderToOpen).map(openable => ({
					uri: openable.folderUri,
					label: openable.label,
					title: openable.label && splitRecentLabel(openable.label).name,
				})) : []);
			}
		}());
		instantiationService.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>() => provider as T });
		instantiationService.stub(IRemoteAgentHostService, {
			getEntryByAddress: () => ({ name: 'Windows dev box', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'host', clusterId: 'region', label: 'my-tunnel' } }),
		});
		await instantiationService.invokeFunction(openSessionInVSCode, createSession('remote', true, folders));

		assert.deepStrictEqual(calls, [[{
			uri: URI.from({ scheme: 'vscode-remote', authority: 'tunnel+my-tunnel', path: '/c:/remote/project' }),
			label: 'C:\\remote\\project [Windows dev box]',
			title: 'project [Windows dev box]',
		}, {
			uri: URI.from({ scheme: 'vscode-remote', authority: 'tunnel+my-tunnel', path: '/d:/other/repository' }),
			label: 'D:\\other\\repository [Windows dev box]',
			title: 'repository [Windows dev box]',
		}]]);
	});

	test('propagates a failure to open the fallback Editor window', async () => {
		const error = new Error('Editor window could not be opened');
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async openWindow(): Promise<void> { throw error; }
		}());
		instantiationService.stub(ISessionsProvidersService, { getProvider: () => undefined });
		await assert.rejects(instantiationService.invokeFunction(
			openSessionInVSCode,
			createSession('unsupported', true, [toAgentHostUri(URI.file('/remote/project'), agentHostAuthority('ws:host'))]),
		), error);
	});

	test('does not replace an unexpected supported handoff failure with an empty window', async () => {
		const calls: string[] = [];
		const error = new Error('Remote resolver failed');
		instantiationService.stub(INativeHostService, new class extends mock<INativeHostService>() {
			override async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]): Promise<void> {
				calls.push(Array.isArray(toOpen) ? 'workspace' : 'empty');
				throw error;
			}
		}());
		await assert.rejects(instantiationService.invokeFunction(
			openSessionInVSCode,
			createSession('supported', true, [URI.file('/local/project')]),
		), error);
		assert.deepStrictEqual(calls, ['workspace']);
	});
});

function createWindow(id: number): IOpenedMainWindow {
	return {
		id,
		title: `Window ${id}`,
		dirty: false,
	};
}

/** A provider's session: created per its status, with no pane state; `folders` are its main chat's workspace. */
function createSession(id: string, isCreated: boolean, folders?: URI[], resource = URI.from({ scheme: 'test', path: `/${id}` })): ISession {
	const workspace = constObservable(folders ? {
		uri: URI.from({ scheme: 'test', path: `/${id}/workspace` }),
		label: id,
		icon: Codicon.folder,
		folders: folders.map((folder, index) => ({
			root: folder,
			workingDirectory: folder,
			name: `Repository ${index + 1}`,
			description: undefined,
		})),
		requiresWorkspaceTrust: false,
		isVirtualWorkspace: false,
	} : undefined);
	const mainChat = new class extends mock<IChat>() {
		override readonly resource = URI.from({ scheme: 'test', path: `/${id}/chat` });
		override readonly workspace = workspace;
	}();
	return new class extends mock<ISession>() {
		override readonly resource = resource;
		override readonly providerId = 'test';
		override readonly status = constObservable(isCreated ? SessionStatus.Completed : SessionStatus.Untitled);
		override readonly mainChat = constObservable(mainChat);
	}();
}
