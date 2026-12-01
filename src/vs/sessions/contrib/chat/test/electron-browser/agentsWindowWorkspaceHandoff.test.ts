/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITelemetryData, ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { AgentsWindowOpenSource, IAgentsWindowDraft } from '../../../../../platform/window/common/window.js';
import { LifecyclePhase, ShutdownReason } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { TestLifecycleService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { ISessionsWindowOpenContext, SessionsWindowOpenTelemetry } from '../../../sessions/browser/sessionsWindowOpenTelemetry.js';
import { AgentsWindowRequestActivity, SelectAgentsFolderContribution } from '../../electron-browser/chat.contribution.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IChat, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAgentsWindowWorkspaceFolders, IAgentsWindowWorkspaceHandoff } from '../../browser/agentsWindowWorkspaceHandoff.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { DevContainerAgentHostEnabledSettingId } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { IOpenNewSessionOptions } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionsManagementService } from '../../../../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { createTestSession } from '../../../sessions/test/browser/sessionsListTestUtils.js';
import { IChatRequestAcceptedEvent, IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { INativeHostService } from '../../../../../platform/native/common/native.js';
import { AgentHostEditorUpdate } from '../../../../../platform/chat/common/agentsWindowInvitation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { extUri } from '../../../../../base/common/resources.js';
import { remoteAgentHostSessionTypeId } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { RemoteAgentHostHandoffResult } from '../../../../common/remoteWorkspaceHandoff.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IChatWindow, IChatWindowOpenOptions } from '../../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { CHAT_WINDOWS_ENABLED_SETTING } from '../../../chatWindow/common/chatWindows.js';
import { IAgentHostSessionResolution } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import type { IAgentSessionMetadata } from '../../../../../platform/agentHost/common/agent.js';
import { createFileSystemProviderError, FileOperationError, FileOperationResult, FileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';

const getSessionForResource = Reflect.get(SelectAgentsFolderContribution.prototype, 'getSessionForResource') as (
	chatResource: URI,
) => ISession | undefined;

const startWindowOpenTelemetry = Reflect.get(SelectAgentsFolderContribution.prototype, '_startWindowOpenTelemetry') as (
	source: AgentsWindowOpenSource,
	context: ISessionsWindowOpenContext,
) => SessionsWindowOpenTelemetry | undefined;

suite('Agents Window workspace handoff telemetry', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports accepted Agents Window requests without editor status or usage initialization', async () => {
		const accepted = disposables.add(new Emitter<IChatRequestAcceptedEvent>());
		const updates: AgentHostEditorUpdate[] = [];
		disposables.add(new AgentsWindowRequestActivity(
			upcastPartial<IChatService>({ onDidAcceptRequest: accepted.event }),
			upcastPartial<INativeHostService>({ updateAgentHostEditorState: async update => { updates.push(update); } }),
			disposables.add(new TestLifecycleService()), new NullLogService(),
		));
		const resource = URI.parse('agent-host-copilotcli:/session');
		accepted.fire({ chatSessionResource: resource, isNewSession: false });
		accepted.fire({ chatSessionResource: URI.parse('vscode-local-chat:/session'), isNewSession: true });
		await timeout(0);
		assert.deepStrictEqual(updates, [{ kind: 'request', resource: resource.toJSON(), isNewSession: false }]);
	});

	test('resolves an additional chat to its containing session and opens that exact chat', async () => {
		const session = createTestSession('Session').session;
		const chatResource = session.mainChat.get().resource.with({ fragment: 'additional-chat' });
		const chat = { ...session.mainChat.get(), resource: chatResource };
		const sessions = [{ ...session, chats: constObservable([session.mainChat.get(), chat]) }];
		const management = {
			_getMergedSessions: () => sessions,
			_getAllSessions: () => sessions,
			getInFlightNewSessionRequests: () => [],
			uriIdentityService: { extUri },
			getSession: () => undefined,
			getSessionForChatResource: Reflect.get(SessionsManagementService.prototype, 'getSessionForChatResource') as (resource: URI) => { session: ISession } | undefined,
		};
		const opens: { resource: URI; chatResource?: URI }[] = [];
		const harness = {
			sessionsManagementService: management,
			getSessionForResource,
			waitForSessionAvailable: Reflect.get(SelectAgentsFolderContribution.prototype, 'waitForSessionAvailable') as (resource: URI, token: CancellationToken) => Promise<boolean>,
			resolveAndOpenSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'resolveAndOpenSession') as (resource: URI, token: CancellationToken) => Promise<void>,
			sessionsService: { openChat: async (session: ISession, chatResource: URI) => { opens.push({ resource: session.resource, chatResource }); } },
			logService: new NullLogService(),
		};
		await harness.resolveAndOpenSession(chatResource, CancellationToken.None);
		assert.deepStrictEqual({ parent: harness.getSessionForResource(chatResource)?.resource, opens }, {
			parent: session.resource, opens: [{ resource: session.resource, chatResource }],
		});
	});

	test('routes a typed draft without a workspace and preserves existing-session precedence', async () => {
		const draft: IAgentsWindowDraft = { inputText: 'Incoming', attachments: '[]' };
		const drafts: IAgentsWindowWorkspaceHandoff[] = [];
		const sessions: URI[] = [];
		const handleOpenIntent = Reflect.get(SelectAgentsFolderContribution.prototype, 'handleOpenIntent') as (
			this: typeof harness, folder: URI | undefined, session: URI | undefined,
			isDefault: boolean, token: CancellationToken, telemetry: undefined, draft: IAgentsWindowDraft, noWorkspace?: boolean, showNewSession?: boolean
		) => Promise<void>;
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const harness = {
			configurationService,
			_workspaceHandoff: { selectWorkspace: async (intent: IAgentsWindowWorkspaceHandoff) => { drafts.push(intent); } },
			openExistingSession: async (resource: URI) => { sessions.push(resource); },
		};
		await handleOpenIntent.call(harness, undefined, undefined, true, CancellationToken.None, undefined, draft);
		const persisted = URI.parse('agent-host-copilot:/persisted');
		await handleOpenIntent.call(harness, URI.file('/source'), persisted, false, CancellationToken.None, undefined, draft, false, true);
		assert.deepStrictEqual({ drafts, sessions }, {
			drafts: [{ folderUri: undefined, preferDevContainer: false, isDefault: true, draft, noWorkspace: false, revealNewSession: false }],
			sessions: [persisted],
		});
	});

	for (const cancelBeforeRestore of [false, true]) {
		test(`reveals the new-session composer after restore starts (cancelled: ${cancelBeforeRestore})`, async () => {
			const lifecycleService = disposables.add(new TestLifecycleService());
			lifecycleService.usePhases = true;
			const cancellation = disposables.add(new CancellationTokenSource());
			const events: string[] = [];
			const calls: { options: IOpenNewSessionOptions; usesHandoffToken: boolean }[] = [];
			const harness = {
				lifecycleService,
				newSessionComposerService: { notifyUserNavigation: () => events.push('navigation') },
				sessionsService: {
					openNewSession: async (options: IOpenNewSessionOptions, token: CancellationToken) => {
						events.push('newSession');
						calls.push({ options, usesHandoffToken: token === cancellation.token });
					},
				},
				_workspaceHandoff: { selectWorkspace: () => assert.fail('The invitation must preserve the pending draft, not select a workspace') },
				openExistingSession: () => assert.fail('A spotlight-only invitation must not open the invited chat'),
			};
			const handleOpenIntent = Reflect.get(SelectAgentsFolderContribution.prototype, 'handleOpenIntent') as (
				this: typeof harness, workspace: URI | undefined, session: URI | undefined, isDefault: boolean,
				token: CancellationToken, telemetry: undefined, draft: undefined, noWorkspace: boolean, showNewSession: boolean
			) => Promise<void>;
			const running = handleOpenIntent.call(harness, undefined, undefined, false, cancellation.token, undefined, undefined, false, true);
			await timeout(0);
			const beforeRestore = [...events];
			if (cancelBeforeRestore) {
				cancellation.cancel();
			} else {
				lifecycleService.phase = LifecyclePhase.Restored;
			}
			await running;
			assert.deepStrictEqual({ beforeRestore, events, calls }, {
				beforeRestore: [],
				events: cancelBeforeRestore ? [] : ['navigation', 'newSession'],
				calls: cancelBeforeRestore ? [] : [{ options: { cancelRestore: true }, usesHandoffToken: true }],
			});
		});
	}

	test('explicit new-session reveal retains workspace and draft intent', async () => {
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const intents: IAgentsWindowWorkspaceHandoff[] = [];
		let navigations = 0;
		const harness = {
			configurationService,
			newSessionComposerService: { notifyUserNavigation: () => navigations++ },
			_workspaceHandoff: { selectWorkspace: async (intent: IAgentsWindowWorkspaceHandoff) => { intents.push(intent); } },
			handleOpenIntent: Reflect.get(SelectAgentsFolderContribution.prototype, 'handleOpenIntent') as (
				workspace: URI | undefined, session: URI | undefined, isDefault: boolean,
				token: CancellationToken, telemetry: undefined, draft: IAgentsWindowDraft | undefined, noWorkspace: boolean, showNewSession: boolean
			) => Promise<void>,
		};
		const folder = URI.file('/source');
		const draft = { inputText: 'Incoming', attachments: '[]' };
		await harness.handleOpenIntent(folder, undefined, true, CancellationToken.None, undefined, undefined, false, true);
		await harness.handleOpenIntent(undefined, undefined, false, CancellationToken.None, undefined, draft, false, true);
		assert.deepStrictEqual({ navigations, intents }, {
			navigations: 2,
			intents: [
				{ folderUri: folder, preferDevContainer: false, isDefault: true, draft: undefined, noWorkspace: false, revealNewSession: true },
				{ folderUri: undefined, preferDevContainer: false, isDefault: false, draft, noWorkspace: false, revealNewSession: true },
			],
		});
	});

	test('revives the editor window\'s multi-root workspace and hands it to the handoff, rejecting a malformed one', async () => {
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const intents: IAgentsWindowWorkspaceHandoff[] = [];
		const harness = {
			configurationService,
			_workspaceHandoff: { selectWorkspace: async (intent: IAgentsWindowWorkspaceHandoff) => { intents.push(intent); } },
			handleOpenIntent: Reflect.get(SelectAgentsFolderContribution.prototype, 'handleOpenIntent') as (
				workspace: URI | undefined, session: URI | undefined, isDefault: boolean, token: CancellationToken, telemetry: undefined,
				draft: IAgentsWindowDraft | undefined, noWorkspace: boolean, showNewSession: boolean, revealRemoteAuthority: string | undefined, handedOff: IAgentsWindowWorkspaceFolders | undefined
			) => Promise<void>,
			reviveWorkspace: Reflect.get(SelectAgentsFolderContribution.prototype, '_reviveWorkspace') as (value: unknown) => IAgentsWindowWorkspaceFolders | undefined,
		};
		const file = URI.file('/work/app.code-workspace');
		const folders = [URI.file('/work/client'), URI.file('/work/server')];
		const revived = [
			harness.reviveWorkspace({ file: file.toJSON(), folders: folders.map(folder => folder.toJSON()) }),
			harness.reviveWorkspace({ folders: folders.map(folder => folder.toJSON()) }),
			harness.reviveWorkspace({ file: file.toJSON(), folders: [] }),
			harness.reviveWorkspace({ file: 'app.code-workspace', folders: folders.map(folder => folder.toJSON()) }),
			harness.reviveWorkspace(undefined),
		];
		await harness.handleOpenIntent(folders[0], undefined, true, CancellationToken.None, undefined, undefined, false, false, undefined, revived[0]);
		assert.deepStrictEqual({
			revived: revived.map(workspace => workspace && { file: workspace.file?.toString(), folders: workspace.folders.map(folder => folder.toString()) }),
			workspace: intents.map(intent => intent.workspace?.file?.toString()),
		}, {
			revived: [
				{ file: file.toString(), folders: folders.map(folder => folder.toString()) },
				{ file: undefined, folders: folders.map(folder => folder.toString()) },
				undefined,
				undefined,
				undefined,
			],
			workspace: [file.toString()],
		});
	});

	test('hands remote workspaces to the handoff instead of treating them as absent', async () => {
		const configurationService = new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const calls: IAgentsWindowWorkspaceHandoff[] = [];
		const harness = {
			configurationService,
			_workspaceHandoff: { selectWorkspace: async (intent: IAgentsWindowWorkspaceHandoff) => { calls.push(intent); } },
			openExistingSession: async () => assert.fail('A draft must not open an existing session'),
		};
		const handleOpenIntent = Reflect.get(SelectAgentsFolderContribution.prototype, 'handleOpenIntent') as (
			this: typeof harness, workspace: URI | undefined, session: URI | undefined, isDefault: boolean,
			token: CancellationToken, telemetry: undefined, draft?: IAgentsWindowDraft
		) => Promise<void>;
		const hostFolder = URI.file('/host/project');
		const remoteWorkspaces = [
			URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path: '/project' }),
			URI.from({ scheme: Schemas.vscodeRemote, authority: 'tunnel+host', path: '/project' }),
			URI.from({ scheme: Schemas.vscodeRemote, authority: `dev-container+${encodeHex(VSBuffer.fromString('/host/project'))}@ssh-remote+host`, path: '/project' }),
			URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'remote-host', path: '/project' }),
			URI.from({ scheme: 'unavailable-workspace', path: '/project' }),
		];
		const draft = { inputText: 'Work in the source project', attachments: '[]' };
		for (const workspace of remoteWorkspaces) {
			await handleOpenIntent.call(harness, workspace, undefined, false, CancellationToken.None, undefined, draft);
		}
		const localContainer = URI.from({ scheme: Schemas.vscodeRemote, authority: `dev-container+${encodeHex(VSBuffer.fromString(hostFolder.fsPath))}`, path: '/project' });
		await handleOpenIntent.call(harness, localContainer, undefined, false, CancellationToken.None, undefined, draft);
		await handleOpenIntent.call(harness, remoteWorkspaces[0], undefined, false, CancellationToken.None, undefined);
		await handleOpenIntent.call(harness, URI.from({ scheme: Schemas.vscodeRemote, authority: 'codespaces+name', path: '/workspaces/project' }), undefined, true, CancellationToken.None, undefined);
		const sshRemote = { kind: 'ssh', folder: { remoteAuthority: 'ssh-remote+host', path: '/project' } };
		assert.deepStrictEqual(calls.map(intent => ({
			folder: intent.folderUri?.toString(), remote: intent.remote, preferDevContainer: intent.preferDevContainer, isDefault: intent.isDefault, draft: intent.draft,
		})), [
			{ folder: remoteWorkspaces[0].toString(), remote: sshRemote, preferDevContainer: false, isDefault: false, draft },
			{ folder: remoteWorkspaces[1].toString(), remote: { kind: 'tunnel', folder: { remoteAuthority: 'tunnel+host', path: '/project' } }, preferDevContainer: false, isDefault: false, draft },
			{ folder: remoteWorkspaces[2].toString(), remote: { kind: 'ssh', folder: { remoteAuthority: 'ssh-remote+host', path: '/host/project' } }, preferDevContainer: true, isDefault: false, draft },
			{ folder: remoteWorkspaces[3].toString(), remote: undefined, preferDevContainer: false, isDefault: false, draft },
			{ folder: remoteWorkspaces[4].toString(), remote: undefined, preferDevContainer: false, isDefault: false, draft },
			{ folder: hostFolder.toString(), remote: undefined, preferDevContainer: true, isDefault: false, draft },
			{ folder: undefined, remote: sshRemote, preferDevContainer: false, isDefault: false, draft: undefined },
			{ folder: undefined, remote: { kind: 'codespaces', folder: undefined }, preferDevContainer: false, isDefault: true, draft: undefined },
		]);
	});

	test('opens sessions of a remote editor window\'s own agent host on its machine, or else its folder', async () => {
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const sessions: { resource: string; remoteAuthority: string | undefined }[] = [];
		const folders: IAgentsWindowWorkspaceHandoff['remote'][] = [];
		const harness = {
			configurationService,
			logService: new NullLogService(),
			_workspaceHandoff: { selectWorkspace: async (intent: IAgentsWindowWorkspaceHandoff) => { folders.push(intent.remote); } },
			openExistingSession: async (resource: URI, _token: CancellationToken, remoteAuthority?: string) => {
				sessions.push({ resource: resource.toString(), remoteAuthority });
				return remoteAuthority?.startsWith('ssh-remote+') ? 'unsupported' as const : remoteAuthority ? resource.with({ scheme: 'remote-session' }) : undefined;
			},
		};
		const handleOpenIntent = Reflect.get(SelectAgentsFolderContribution.prototype, 'handleOpenIntent') as (
			this: typeof harness, workspace: URI | undefined, session: URI | undefined, isDefault: boolean, token: CancellationToken, telemetry: undefined,
			draft: undefined, noWorkspace: boolean, showNewSession: boolean, revealRemoteAuthority: string | undefined
		) => Promise<URI | undefined>;
		const opened: (string | undefined)[] = [];
		const tunnelFolder = URI.from({ scheme: Schemas.vscodeRemote, authority: 'tunnel+box', path: '/project' });
		const sshFolder = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path: '/project' });
		for (const [workspace, session, remoteAuthority] of [
			[tunnelFolder, 'agent-host-copilotcli:/session', 'tunnel+box'],
			[URI.file('/project'), 'agent-host-copilotcli:/session', undefined],
			[tunnelFolder, 'copilotcli:/session', 'tunnel+box'],
			[sshFolder, 'agent-host-copilotcli:/session', 'ssh-remote+host'],
			[undefined, 'agent-host-copilotcli:/session', 'ssh-remote+host'],
		] as const) {
			opened.push((await handleOpenIntent.call(harness, workspace, URI.parse(session), false, CancellationToken.None, undefined, undefined, false, false, remoteAuthority))?.toString());
		}
		assert.deepStrictEqual({ sessions, folders, opened }, {
			sessions: [
				{ resource: 'agent-host-copilotcli:/session', remoteAuthority: 'tunnel+box' },
				{ resource: 'agent-host-copilotcli:/session', remoteAuthority: undefined },
				{ resource: 'copilotcli:/session', remoteAuthority: undefined },
				{ resource: 'agent-host-copilotcli:/session', remoteAuthority: 'ssh-remote+host' },
				{ resource: 'agent-host-copilotcli:/session', remoteAuthority: 'ssh-remote+host' },
			],
			folders: [{ kind: 'ssh', folder: { remoteAuthority: 'ssh-remote+host', path: '/project' } }],
			opened: ['remote-session:/session', undefined, undefined, undefined, undefined],
		});
	});

	test('opens shared SSH, WSL and tunnel sessions and silently falls back for unsupported remotes', async () => {
		const sessionType = remoteAgentHostSessionTypeId('tunnel-box', 'copilotcli');
		const known = URI.parse(`${sessionType}:/known#chat`);
		const ssh = URI.parse(`${remoteAgentHostSessionTypeId('ssh-host', 'copilotcli')}:/known#chat`);
		const wsl = URI.parse(`${remoteAgentHostSessionTypeId('wsl-Ubuntu', 'copilotcli')}:/known#chat`);
		const knownResources = [known, ssh, wsl];
		const hosts: Record<string, RemoteAgentHostHandoffResult> = {
			'ssh-remote+host': { connectionAuthority: 'ssh-host', connected: Promise.resolve(true), sharesEditorWindowAgentHost: () => true },
			'ssh-remote+editor': { connectionAuthority: 'ssh-editor', connected: Promise.resolve(true), sharesEditorWindowAgentHost: () => false },
			'wsl+Ubuntu': { connectionAuthority: 'wsl-Ubuntu', connected: Promise.resolve(true), sharesEditorWindowAgentHost: () => true },
			'tunnel+box': { connectionAuthority: 'tunnel-box', connected: Promise.resolve(true), sharesEditorWindowAgentHost: () => true },
			'tunnel+editor': { connectionAuthority: 'tunnel-box', connected: Promise.resolve(true), sharesEditorWindowAgentHost: () => false },
			'tunnel+offline': { connectionAuthority: 'tunnel-offline', connected: Promise.resolve(false), sharesEditorWindowAgentHost: () => true },
			'tunnel+unknown': { unavailableReason: 'Tunnel \'unknown\' was not found for the signed-in accounts.' },
		};
		const resolved: string[] = [];
		const opened: string[] = [];
		const notifications: string[] = [];
		const results: (string | undefined)[] = [];
		const harness = {
			resolveAndOpenRemoteSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'resolveAndOpenRemoteSession') as (resource: URI, remoteAuthority: string, token: CancellationToken) => Promise<URI | 'unsupported' | undefined>,
			openRemoteWindowSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'openRemoteWindowSession'),
			remoteWorkspaceHandoffService: { resolveHost: async (remoteAuthority: string) => { resolved.push(remoteAuthority); return hosts[remoteAuthority]; } },
			notificationService: { warn: (message: string) => { notifications.push(message); } },
			logService: new NullLogService(),
			// Another chat of the same session is focused.
			_focusedSessionHostService: { focusedHost: { get: () => ({ chatResource: { get: () => URI.parse(`${sessionType}:/known#focused`) } }) } },
			waitForSessionAvailable: async (resource: URI) => knownResources.some(known => extUri.isEqual(resource, known)),
			getSessionForResource: (resource: URI) => knownResources.some(known => extUri.isEqual(resource, known)) ? upcastPartial<ISession>({ resource }) : undefined,
			sessionsService: { openChat: async (_session: ISession, chatResource: URI) => { opened.push(chatResource.toString()); } },
		};
		for (const [remoteAuthority, resource] of [
			['tunnel+box', 'agent-host-copilotcli:/known#chat'],
			['tunnel+box', 'agent-host-copilotcli:/known#focused'],
			['tunnel+box', 'agent-host-copilotcli:/missing'],
			['tunnel+editor', 'agent-host-copilotcli:/known#chat'],
			['tunnel+offline', 'agent-host-copilotcli:/known#chat'],
			['tunnel+unknown', 'agent-host-copilotcli:/known#chat'],
			['ssh-remote+host', 'agent-host-copilotcli:/known#chat'],
			['ssh-remote+editor', 'agent-host-copilotcli:/known#chat'],
			['wsl+Ubuntu', 'agent-host-copilotcli:/known#chat'],
			['codespaces+host', 'agent-host-copilotcli:/known#chat'],
		]) {
			const result = await harness.resolveAndOpenRemoteSession(URI.parse(resource), remoteAuthority, CancellationToken.None);
			results.push(URI.isUri(result) ? result.toString() : result);
		}
		assert.deepStrictEqual({ resolved, opened, notifications, results }, {
			resolved: ['tunnel+box', 'tunnel+box', 'tunnel+box', 'tunnel+editor', 'tunnel+offline', 'tunnel+unknown', 'ssh-remote+host', 'ssh-remote+editor', 'wsl+Ubuntu'],
			opened: [known.toString(), ssh.toString(), wsl.toString()],
			notifications: [
				'The session of your remote window could not be found on the remote agent host.',
				'The session of your remote window can\'t be opened in the Agents Window, because the Agents Window is connected to a different agent host on the remote machine than your remote window.',
				'The session of your remote window could not be opened in the Agents Window. Tunnel \'unknown\' was not found for the signed-in accounts.',
				'The session of your remote window can\'t be opened in the Agents Window, because the Agents Window is connected to a different agent host on the remote machine than your remote window.',
			],
			results: [known.toString(), `${sessionType}:/known#focused`, undefined, 'unsupported', undefined, undefined, ssh.toString(), 'unsupported', wsl.toString(), 'unsupported'],
		});
	});

	test('opens sessions of a Dev Container window through its folder\'s running container, or else falls back to its folder', async () => {
		const configurationService = new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const source = URI.file('/source');
		const containerAuthority = agentHostAuthority('devcontainer:source');
		const known = URI.parse(`${remoteAgentHostSessionTypeId(containerAuthority, 'copilotcli')}:/known#chat`);
		const connects: { readonly folder: string; readonly requireRunning: boolean | undefined }[] = [];
		const released: string[] = [];
		const opened: string[] = [];
		let running = true;
		// The other default configuration file, which the Dev Containers CLI selects for the folder if it exists.
		let nestedConfiguration: 'missing' | 'exists' | 'unavailable' = 'missing';
		// A remote host's files are unavailable until it connects.
		let hostConnected = true;
		const wslFolder = URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority('wsl:Ubuntu'), path: '/file/-/source' });
		const harness = {
			resolveAndOpenRemoteSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'resolveAndOpenRemoteSession') as (resource: URI, remoteAuthority: string, token: CancellationToken) => Promise<URI | 'unsupported' | undefined>,
			resolveAndOpenDevContainerSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'resolveAndOpenDevContainerSession'),
			openRemoteWindowSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'openRemoteWindowSession'),
			hasFile: Reflect.get(SelectAgentsFolderContribution.prototype, 'hasFile'),
			configurationService,
			fileService: {
				resolve: async (resource: URI) => {
					if (!hostConnected || nestedConfiguration === 'unavailable') {
						throw createFileSystemProviderError('No connection', FileSystemProviderErrorCode.Unavailable);
					}
					if (nestedConfiguration === 'exists' && resource.path.endsWith('/.devcontainer/devcontainer.json')) {
						return { resource };
					}
					throw new FileOperationError('Not found', FileOperationResult.FILE_NOT_FOUND);
				},
			},
			remoteWorkspaceHandoffService: {
				resolveFolder: async () => ({ folderUri: wslFolder, connected: timeout(0).then(() => hostConnected = true) }),
			},
			workspaceTrustRequestService: { requestResourcesTrust: async () => true },
			devContainerAgentHostService: {
				connect: async (folder: URI, _token: CancellationToken, options?: { readonly requireRunning?: boolean }) => {
					connects.push({ folder: folder.toString(), requireRunning: options?.requireRunning });
					if (!running) {
						throw new Error('The Dev Container of \'source\' is not running.');
					}
					return { providerId: 'container', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: containerAuthority, path: '/workspaces/source' }), release: async () => { released.push(folder.toString()); } };
				},
			},
			notificationService: { warn: () => assert.fail('no notification') },
			logService: new NullLogService(),
			_focusedSessionHostService: { focusedHost: { get: () => ({ chatResource: { get: () => undefined } }) } },
			waitForSessionAvailable: async (resource: URI) => extUri.isEqual(resource, known),
			getSessionForResource: (resource: URI) => extUri.isEqual(resource, known) ? upcastPartial<ISession>({ resource }) : undefined,
			sessionsService: { openChat: async (_session: ISession, chatResource: URI) => { opened.push(chatResource.toString()); } },
		};
		const devContainerAuthority = (config: string) => `dev-container+${encodeHex(VSBuffer.fromString(config))}`;
		const open = async (remoteAuthority: string, chat = 'known') => {
			const result = await harness.resolveAndOpenRemoteSession(URI.parse(`agent-host-copilotcli:/${chat}#chat`), remoteAuthority, CancellationToken.None);
			return URI.isUri(result) ? result.toString() : result;
		};
		const results = [await open(devContainerAuthority(JSON.stringify({ hostPath: source.fsPath })))];
		// The container this window uses doesn't have it, for example when the window uses another agent host in it.
		results.push(await open(devContainerAuthority(source.fsPath), 'unknown'));
		// Reopen in Container names the configuration file it opened, which the CLI doesn't select if the other default one exists.
		const reopenedRoot = devContainerAuthority(JSON.stringify({ hostPath: source.fsPath, localDocker: false, configFile: URI.file('/source/.devcontainer.json').toJSON() }));
		results.push(await open(reopenedRoot));
		nestedConfiguration = 'exists';
		results.push(await open(reopenedRoot));
		// Without knowing whether it exists, the window may use another container.
		nestedConfiguration = 'unavailable';
		results.push(await open(reopenedRoot));
		// A WSL folder's files are checked once its host connects.
		nestedConfiguration = 'missing';
		hostConnected = false;
		results.push(await open(devContainerAuthority(JSON.stringify({ hostPath: '\\\\wsl.localhost\\Ubuntu\\source', localDocker: false, configFile: { $mid: 1, path: '/source/.devcontainer.json', scheme: 'vscode-fileHost' } }))));
		// Another configuration file may select another container of the folder.
		results.push(await open(devContainerAuthority(JSON.stringify({ hostPath: source.fsPath, configFile: URI.file('/source/.devcontainer/other/devcontainer.json').toJSON() }))));
		// Unless configured otherwise, Dev Containers names the Docker CLI's active context, which this window uses too.
		results.push(await open(devContainerAuthority(JSON.stringify({ hostPath: source.fsPath, settings: { context: 'desktop-linux' } }))));
		running = false;
		results.push(await open(devContainerAuthority(source.fsPath)));
		// A volume's container has no source folder.
		results.push(await open(devContainerAuthority(JSON.stringify({ volumeName: 'project', folder: 'project' }))));
		const connected = { folder: source.toString(), requireRunning: true };
		assert.deepStrictEqual({ results, connects, released, opened }, {
			results: [known.toString(), 'unsupported', known.toString(), 'unsupported', 'unsupported', known.toString(), 'unsupported', known.toString(), 'unsupported', 'unsupported'],
			connects: [connected, connected, connected, { folder: wslFolder.toString(), requireRunning: true }, connected, connected],
			released: [source.toString(), source.toString(), source.toString(), wslFolder.toString(), source.toString()],
			opened: [known.toString(), known.toString(), known.toString(), known.toString()],
		});
	});

	test('later opening requests cannot change the initial opening context or handoff tracker', () => {
		const lifecycleService = disposables.add(new TestLifecycleService());
		const events: { name: string; data?: ITelemetryData }[] = [];
		const harness = {
			startWindowOpenTelemetry,
			_didHandleInitialWindowOpen: false,
			_windowOpenTelemetry: disposables.add(new MutableDisposable<SessionsWindowOpenTelemetry>()),
			_workspaceSelectionTelemetry: disposables.add(new MutableDisposable()),
			instantiationService: { createInstance: () => Disposable.None },
			storageService: disposables.add(new InMemoryStorageService()),
			telemetryService: upcastPartial<ITelemetryService>({ publicLog2: (name, data) => { events.push({ name, data }); } }),
			sessionsManagementService: { getSessions: () => [] },
			sessionsSetUpService: { initialSignInDialogShown: false },
			_getWindowOpenViewState: () => ({ workspacePreselected: false, workspacePreselectionSource: 'none', viewKind: 'noComposer' }),
			lifecycleService,
		};
		const initialTracker = harness.startWindowOpenTelemetry(AgentsWindowOpenSource.TitleBar, { workspaceArgumentKind: 'local', hasSessionArgument: false, workspaceArgumentIsDefault: true });
		initialTracker?.recordWorkspaceHandoffState('waitingForProvider');
		const subsequentTracker = harness.startWindowOpenTelemetry(AgentsWindowOpenSource.CommandPalette, { workspaceArgumentKind: 'none', hasSessionArgument: true });
		subsequentTracker?.recordWorkspaceHandoffState('applied');
		lifecycleService.fireShutdown(ShutdownReason.CLOSE);

		const data = events.find(event => event.name === 'agents/firstTimeWindowOpen')?.data;
		assert.deepStrictEqual({
			eventNames: events.map(event => event.name),
			hasInitialTracker: initialTracker !== undefined,
			hasSubsequentTracker: subsequentTracker !== undefined,
			source: data?.source,
			argument: data?.workspaceArgumentKind,
			isDefault: data?.workspaceArgumentIsDefault,
			hasSessionArgument: data?.hasSessionArgument,
			handoff: data?.workspaceHandoffStateAtEmission,
			nonArchivedSessionListCount: data?.nonArchivedSessionListCount,
		}, {
			eventNames: ['agents/windowSessionStart', 'agents/firstTimeWindowOpen'],
			hasInitialTracker: true,
			hasSubsequentTracker: false,
			source: 'titleBar',
			argument: 'local',
			isDefault: true,
			hasSessionArgument: false,
			handoff: 'waitingForProvider',
			nonArchivedSessionListCount: 0,
		});
	});

	test('a superseded existing-session lookup cannot navigate after a newer opening', async () => {
		const found = new DeferredPromise<boolean>();
		const cancellation = disposables.add(new CancellationTokenSource());
		let opened = false;
		const harness = {
			resolveAndOpenSession: Reflect.get(SelectAgentsFolderContribution.prototype, 'resolveAndOpenSession') as (resource: URI, token: CancellationTokenSource['token']) => Promise<void>,
			waitForSessionAvailable: () => found.p,
			sessionsService: { openSession: async () => { opened = true; } },
			logService: { info: () => { }, warn: () => { } },
		};
		const opening = harness.resolveAndOpenSession(URI.file('/private/session'), cancellation.token);
		cancellation.cancel();
		await found.complete(true);
		await opening;
		assert.strictEqual(opened, false);
	});

	for (const kind of ['session', 'link'] as const) {
		for (const alreadyCancelled of [false, true]) {
			test(`disposes ${kind} lookup listeners on ${alreadyCancelled ? 'immediate' : 'pending'} cancellation`, async () => {
				const changed = disposables.add(new Emitter<void>());
				const resolved = disposables.add(new Emitter<void>());
				const cancellation = disposables.add(new CancellationTokenSource());
				const harness = {
					waitForSessionAvailable: Reflect.get(SelectAgentsFolderContribution.prototype, 'waitForSessionAvailable') as (resource: URI, token: CancellationToken) => Promise<boolean>,
					getSessionForResource,
					waitForSessionLinkAvailable: Reflect.get(SelectAgentsFolderContribution.prototype, 'waitForSessionLinkAvailable') as (resource: URI, token: CancellationToken) => Promise<ISession | undefined>,
					sessionsManagementService: { getSession: () => undefined, getSessionForChatResource: () => undefined, getSessions: () => [], onDidChangeSessions: changed.event },
					agentHostConnectionsService: { onDidChangeSessionResolution: resolved.event },
				};
				if (alreadyCancelled) {
					cancellation.cancel();
				}
				const resource = URI.parse('agent-host-copilot:/session');
				const opening = kind === 'link'
					? harness.waitForSessionLinkAvailable(resource, cancellation.token)
					: harness.waitForSessionAvailable(resource, cancellation.token);
				const listening = changed.hasListeners();
				cancellation.cancel();
				const result = await opening;
				assert.deepStrictEqual({ listening, result, listenersRemain: changed.hasListeners() || resolved.hasListeners() }, {
					listening: !alreadyCancelled, result: kind === 'link' ? undefined : false, listenersRemain: false,
				});
			});
		}
	}

	test('a session link that arrives while a chat window has focus, such as from its canvas, opens in that window as a click there does', async () => {
		const lifecycleService = disposables.add(new TestLifecycleService());
		lifecycleService.usePhases = true;
		const configurationService = new TestConfigurationService({ [CHAT_WINDOWS_ENABLED_SETTING]: true });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const sessionResource = URI.parse('agent-host-copilotcli:/session-1');
		const chatResource = sessionResource.with({ fragment: 'chat-2' });
		const mainChat = upcastPartial<IChat>({ resource: sessionResource, isArchived: observableValue('archived', false) });
		const chat = upcastPartial<IChat>({ resource: chatResource, isArchived: observableValue('archived', false) });
		const session = upcastPartial<ISession>({ resource: sessionResource, mainChat: observableValue('mainChat', mainChat), chats: observableValue('chats', [mainChat, chat]), loading: observableValue('loading', false) });
		const activatedChat = URI.parse('agent-host-copilotcli:/session-0');
		const activeChat = observableValue('activeChat', activatedChat);
		const chatWindow = upcastPartial<IChatWindow>({ windowId: 42, chat: activeChat });
		let activeWindow: IChatWindow | undefined;
		let resolvesInWindow = true;
		let pendingWindowOpen: DeferredPromise<IChatWindow | undefined> | undefined;
		let resolution: IAgentHostSessionResolution | undefined;
		const log: string[] = [];
		const harness = {
			lifecycleService,
			configurationService,
			logService: new NullLogService(),
			sessionsPartService: { getProgressIndicator: () => ({ showWhile: (promise: Promise<void>) => promise }) },
			resolveAndOpenSessionLink: Reflect.get(SelectAgentsFolderContribution.prototype, 'resolveAndOpenSessionLink'),
			waitForSessionLinkAvailable: async () => session,
			sessionsProvidersService: { getProvider: () => undefined },
			agentHostConnectionsService: { resolveSessionResource: () => resolution },
			chatWindowService: {
				get activeWindow() { return activeWindow; },
				open: async (resource: URI, options?: IChatWindowOpenOptions) => {
					log.push(`window:${resource}:tabOf=${options?.tabOf}:beside=${options?.beside}:in=${options?.window === chatWindow}:exact=${options?.exactChat}`);
					return pendingWindowOpen ? pendingWindowOpen.p : resolvesInWindow ? chatWindow : undefined;
				},
			},
			sessionsService: { openChat: async (_session: ISession, resource: URI) => { log.push(`main:${resource}`); } },
		};
		const openExistingSession = Reflect.get(SelectAgentsFolderContribution.prototype, 'openExistingSession') as (this: typeof harness, resource: URI, token: CancellationToken) => Promise<'unsupported' | undefined>;
		const link = URI.parse(buildOpenSessionLinkUri(URI.parse('copilotcli:/session-1'), 'chat-2'));

		// Focus and the active chat of the window change while the window restores: the link opens where it arrived.
		activeWindow = chatWindow;
		const restoring = openExistingSession.call(harness, link, CancellationToken.None);
		activeWindow = undefined;
		activeChat.set(URI.parse('agent-host-copilotcli:/session-9'), undefined);
		lifecycleService.phase = LifecyclePhase.Restored;
		await restoring;
		activeChat.set(activatedChat, undefined);
		// No chat window has focus: a canvas of the main window, or a link from another app while this one has no focus.
		await openExistingSession.call(harness, link, CancellationToken.None);
		// A chat the chat window cannot resolve
		activeWindow = chatWindow;
		resolvesInWindow = false;
		await openExistingSession.call(harness, link, CancellationToken.None);
		resolvesInWindow = true;
		// A chat id that names the session's advertised default chat opens its main chat, as a click on the link does
		const backendSession = URI.parse('copilotcli:/session-1');
		resolution = upcastPartial<IAgentHostSessionResolution>({
			backendSession,
			connection: upcastPartial<IAgentConnection>({
				getSubscriptionUnmanaged: () => undefined,
				listSessions: async () => [upcastPartial<IAgentSessionMetadata>({ session: backendSession, chats: [{ chat: URI.parse('ahp-chat:/11111111-1111-4111-8111-111111111111'), kind: 'default' }] })],
			}),
		});
		await openExistingSession.call(harness, URI.parse(buildOpenSessionLinkUri(backendSession, '11111111-1111-4111-8111-111111111111')), CancellationToken.None);
		resolution = undefined;
		// A newer opening supersedes the link while the chat window opens it, which then fails
		const superseded = disposables.add(new CancellationTokenSource());
		pendingWindowOpen = new DeferredPromise<IChatWindow | undefined>();
		const opening = openExistingSession.call(harness, link, superseded.token);
		await timeout(0);
		superseded.cancel();
		await pendingWindowOpen.complete(undefined);
		await opening;
		pendingWindowOpen = undefined;
		// Chat windows are off
		await configurationService.setUserConfiguration(CHAT_WINDOWS_ENABLED_SETTING, false);
		await openExistingSession.call(harness, link, CancellationToken.None);

		assert.deepStrictEqual(log, [
			`window:${chatResource}:tabOf=${activatedChat}:beside=undefined:in=true:exact=true`,
			`main:${chatResource}`,
			`window:${chatResource}:tabOf=${activatedChat}:beside=undefined:in=true:exact=true`,
			`main:${chatResource}`,
			`window:${sessionResource}:tabOf=${activatedChat}:beside=undefined:in=true:exact=true`,
			`window:${chatResource}:tabOf=${activatedChat}:beside=undefined:in=true:exact=true`,
			`main:${chatResource}`,
		]);
	});
});
