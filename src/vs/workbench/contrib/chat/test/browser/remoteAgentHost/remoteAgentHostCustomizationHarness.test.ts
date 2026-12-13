/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { withRuntimePluginEnablement } from '../../../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AGENT_BUILTIN_CUSTOMIZATION_SCHEME } from '../../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { ActionType, isSessionAction, type ActionEnvelope, type INotification, type StateAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { CustomizationEnablementKind, CustomizationLoadStatus, CustomizationType, type AgentCustomization, type AgentInfo, type Customization, type RootState, type SessionState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { StateComponents, type ComponentToState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { sessionReducer } from '../../../../../../platform/agentHost/common/state/sessionReducers.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { FileOperationError, FileOperationResult, IFileService, type IFileContent, type IFileStat, type IFileStatWithMetadata } from '../../../../../../platform/files/common/files.js';
import { PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { URI } from '../../../../../../base/common/uri.js';
import { AICustomizationSources, IAICustomizationWorkspaceService } from '../../../common/aiCustomizationWorkspaceService.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../../../../services/agentHost/common/agentHostFileSystemService.js';
import { RemoteAgentPluginController } from '../../../browser/remoteAgentHost/remoteAgentHostCustomizationHarness.js';
import { CustomizationHarnessServiceBase, IHarnessDescriptor, type ICustomizationMarketplaceManagementProvider, type ICustomizationPluginInstallProvider } from '../../../common/customizationHarnessService.js';
import { type ICustomizationMarketplaceInstallProvider, type IRecordedCustomizationMarketplaceResource } from '../../../common/customizationMarketplaceInstallService.js';
import { MockPromptsService as BaseMockPromptsService } from '../../common/promptSyntax/service/mockPromptsService.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IAgentHostCustomizationService } from '../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { AgentCustomizationItemProvider } from '../../../browser/agentSessions/agentHost/agentCustomizationItemProvider.js';
import { IChatExtensionCustomizationsService } from '../../../common/promptSyntax/service/chatExtensionCustomizationsService.js';
import { NullAgenticSkillsService } from '../../../common/promptSyntax/service/agenticSkillsService.js';

const labelService = new class extends mock<ILabelService>() {
	override getUriLabel(resource: URI): string { return resource.toString(); }
}();

class MockPromptsService extends BaseMockPromptsService {
}

const extensionCustomizations = new class extends mock<IChatExtensionCustomizationsService>() {
	override async getExtensionPromptFiles() { return []; }
}();

/** Throws the file-not-found result used for absent optional plugin directories. */
function throwFileNotFound(): never {
	throw new FileOperationError('File not found', FileOperationResult.FILE_NOT_FOUND);
}

/** Adds deterministic metadata to a test file stat. */
function withMetadata(stat: IFileStat): IFileStatWithMetadata {
	return {
		...stat,
		mtime: stat.mtime ?? 0,
		ctime: stat.ctime ?? 0,
		etag: stat.etag ?? '',
		size: stat.size ?? 0,
		readonly: stat.readonly ?? false,
		locked: stat.locked ?? false,
		executable: stat.executable ?? false,
		children: stat.children?.map(withMetadata),
	};
}

class MockAgentConnection extends mock<IAgentConnection>() {
	override readonly resourceUris = createAgentHostResourceUriMapper('test-authority');

	private readonly _onDidAction = new Emitter<ActionEnvelope>();
	override readonly onDidAction = this._onDidAction.event;
	override readonly onDidNotification = Event.None as Event<INotification>;
	override readonly clientId = 'test-client';

	private _rootStateValue: RootState = { agents: [] };
	override readonly rootState;

	private readonly _sessionStates = new Map<string, SessionState>();

	readonly dispatchedActions: { channel: string; action: StateAction }[] = [];

	constructor() {
		super();
		const self = this;
		this.rootState = {
			get value(): RootState { return self._rootStateValue; },
			get verifiedValue(): RootState { return self._rootStateValue; },
			onDidChange: Event.None,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
	}

	setRootState(rootState: RootState): void {
		this._rootStateValue = rootState;
	}

	override dispatch(channel: string, action: StateAction): void {
		this.dispatchedActions.push({ channel, action });
	}

	override getSubscriptionUnmanaged<T extends StateComponents>(kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
		if (kind !== StateComponents.Session) {
			return undefined;
		}
		const self = this;
		const channel = resource.toString();
		if (!self._sessionStates.has(channel)) {
			return undefined;
		}
		const subscription: IAgentSubscription<SessionState> = {
			get value() { return self._sessionStates.get(channel); },
			get verifiedValue() { return self._sessionStates.get(channel); },
			onDidChange: Event.None,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
		return subscription as IAgentSubscription<ComponentToState[T]>;
	}

	fireAction(envelope: ActionEnvelope): void {
		if (isSessionAction(envelope.action)) {
			const current = this._sessionStates.get(envelope.channel) ?? {} as SessionState;
			this._sessionStates.set(envelope.channel, sessionReducer(current, envelope.action));
		}
		this._onDidAction.fire(envelope);
	}

	dispose(): void {
		this._onDidAction.dispose();
	}
}

function createNotificationService(): INotificationService {
	return new class extends mock<INotificationService>() {
		override error(): never {
			throw new Error('Unexpected notification error');
		}
	};
}
const testSessionResource = URI.parse('agent-host-copilotcli:/session-1');
const agentHostProviderId = 'copilotcli';
const agentHostSessionId = `${agentHostProviderId}:/session-1`;

function createAgentInfo(customizations: readonly Customization[]): AgentInfo {
	return {
		provider: agentHostProviderId,
		displayName: 'Copilot',
		description: 'Test Agent',
		models: [],
		customizations: [...customizations],
	};
}

function createTestCustomAgentsService(connection: MockAgentConnection, rootCustomizations: readonly Customization[]): IAgentHostCustomizationService {
	const onDidChangeCustomizations = Event.map(
		Event.filter(connection.onDidAction, envelope =>
			envelope.action.type === ActionType.SessionCustomizationsChanged
			|| envelope.action.type === ActionType.SessionCustomizationUpdated
		),
		() => undefined,
	);

	const onDidChangeCustomAgents = Event.map(
		Event.filter(connection.onDidAction, envelope =>
			envelope.action.type === ActionType.SessionCustomizationsChanged
			|| envelope.action.type === ActionType.SessionCustomizationUpdated
		),
		() => undefined,
	);

	return {
		_serviceBrand: undefined,
		onDidChangeCustomAgents,
		onDidChangeCustomizations,
		getCustomAgents: () => [],
		getCustomizations: (sessionResource: URI) => {
			const provider = sessionResource.scheme.replace(/^agent-host-/, '');
			const sessionChannel = `${provider}:${sessionResource.path}`;
			const sessionState = connection.getSubscriptionUnmanaged(StateComponents.Session, URI.parse(sessionChannel))?.value;
			if (!sessionState || sessionState instanceof Error) {
				return [...rootCustomizations];
			}
			return [...rootCustomizations, ...(sessionState.customizations ?? [])];
		},
		getFolderPickerDecision: () => undefined,
		whenCustomizationsReady: () => Promise.resolve(true),
		getWorkingDirectory(sessionResource: URI): string | undefined {
			return undefined;
		},
		getWorkingDirectories(_sessionResource: URI): readonly string[] {
			return [];
		},
		getClientWorkingDirectoryUris(_sessionResource: URI): readonly URI[] {
			return [];
		},
		getClientPluginUri: () => undefined,
		getHostCustomizationUri: () => undefined,
		getMcpServers(_sessionResource: URI) {
			return [];
		},
		getHostPermissions: () => undefined,
		setHostPermissions: () => { },
		addMcpServer(_sessionResource: URI, _name: string, _config) {
			// no-op
		},
		authenticateMcpServer(_sessionResource: URI, _serverId: string) {
			return Promise.resolve(false);
		},
		setCustomizationEnablement() { },
		async showMcpServerLog(_sessionResource: URI, _serverId: string, beforeShow?: () => Promise<void>) {
			await beforeShow?.();
		},
	};
}



suite('RemoteAgentHostCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const { name, resourceUris, toClient } of agentHostConnectionKinds) {
		test(`runtime plugin removal uses native inventory and never edits root configuration (${name})`, async () => {
			const connection = disposables.add(new class extends MockAgentConnection {
				override readonly resourceUris = resourceUris;
			}());
			const controller = disposables.add(new RemoteAgentPluginController(
				'Test Host', 'test-authority', connection,
				new class extends mock<IFileDialogService>() { }(),
				createNotificationService(),
				new class extends mock<IAICustomizationWorkspaceService>() { }(),
			));
			const configured: Customization = { type: CustomizationType.Plugin, id: 'opaque-plugin', uri: 'file:///plugins/shared', name: 'Shared Plugin' };
			const runtime: Customization = {
				...configured,
				_meta: withRuntimePluginEnablement(undefined, { provider: 'copilotcli', plugin: 'opaque-id', globalEnabled: true, repositorySupported: true }),
			};
			const record: IRecordedCustomizationMarketplaceResource = {
				installationId: 'native-installation',
				resource: { sourceId: 'native-marketplace', identifier: 'plugin', displayName: 'Shared Plugin', description: '', mediaType: 'application/vnd.github.copilot-plugin', tags: [], capabilities: [], representativeQueries: [] },
				state: { kind: 'installed', target: { kind: 'plugin', name: 'Shared Plugin', uri: toClient(URI.parse(configured.uri)) } },
			};
			let inventory = [record];
			const calls: unknown[] = [];
			const pluginManagement = new class extends mock<ICustomizationMarketplaceInstallProvider & ICustomizationMarketplaceManagementProvider & ICustomizationPluginInstallProvider>() {
				override async getInstallations(session: URI) {
					calls.push(['list', session]);
					return inventory;
				}
				override async uninstall(session: URI, installation: IRecordedCustomizationMarketplaceResource) {
					calls.push(['uninstall', session, installation.installationId]);
				}
			}();
			const itemProvider = disposables.add(new AgentCustomizationItemProvider(
				connection,
				(customization, clientId, sessionResource) => controller.getItemActions(customization, clientId, sessionResource, pluginManagement),
				undefined,
				new class extends mock<IFileService>() {
					override async canHandleResource() { return false; }
				}(),
				new NullLogService(),
				createTestCustomAgentsService(connection, [runtime]),
				new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
			));
			const items = await itemProvider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
			const action = items[0].actions!.find(action => action.id === 'remoteAgentHost.uninstallPlugin')!;
			await action.run();
			inventory = [];
			await assert.rejects(async () => action.run(), /installation identity is unavailable/);
			const managed = { ...runtime, _meta: withRuntimePluginEnablement(undefined, { provider: 'copilotcli', plugin: 'opaque-id', globalEnabled: true, repositorySupported: true, managedDesiredEnabled: true }) };
			assert.deepStrictEqual({
				calls,
				dispatched: connection.dispatchedActions,
				unsupported: controller.getItemActions(runtime, undefined, testSessionResource, undefined),
				synced: controller.getItemActions(runtime, 'another-client', testSessionResource, pluginManagement),
				configured: controller.getItemActions(configured, undefined, testSessionResource, pluginManagement)?.map(action => action.id),
				managed: controller.getItemActions(managed, undefined, testSessionResource, pluginManagement)?.map(action => ({ id: action.id, enabled: action.enabled })),
			}, {
				calls: [['list', testSessionResource], ['uninstall', testSessionResource, 'native-installation'], ['list', testSessionResource]],
				dispatched: [],
				unsupported: undefined,
				synced: undefined,
				configured: ['remoteAgentHost.removeConfiguredPlugin'],
				managed: [{ id: 'remoteAgentHost.uninstallPlugin', enabled: false }],
			});
		});
	}

	test('removeConfiguredPlugin keeps sibling scopes for the same URI', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const controller = disposables.add(new RemoteAgentPluginController(
			'Test Host',
			'test-authority',
			connection,
			{} as IFileDialogService,
			createNotificationService(),
			{} as IAICustomizationWorkspaceService,
		));
		const pluginA: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/shared', uri: 'file:///plugins/shared', name: 'Shared Plugin', };
		connection.setRootState({
			agents: [],
			config: {
				schema: { type: 'object', properties: {} },
				values: {
					customizations: [
						{ uri: 'file:///plugins/shared', displayName: 'Shared Plugin' },
						{ uri: 'file:///plugins/other', displayName: 'Other Plugin' },
					],
				},
			},
		});

		await controller.removeConfiguredPlugin(pluginA);

		assert.deepStrictEqual(connection.dispatchedActions, [{
			channel: 'ahp-root://',
			action: {
				type: ActionType.RootConfigChanged,
				config: {
					customizations: [{ uri: 'file:///plugins/other', displayName: 'Other Plugin' }],
				},
			},
		}]);
	});

	test('provider assigns distinct item keys to plugins with different URIs', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const pluginA: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/a', uri: 'file:///plugins/a', name: 'Plugin A', };
		const pluginB: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/b', uri: 'file:///plugins/b', name: 'Plugin B', };

		connection.setRootState({
			agents: [createAgentInfo([pluginA, pluginB])],
		});

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, [pluginA, pluginB]),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		assert.strictEqual(items.length, 2);
		assert.notStrictEqual(items[0].itemKey, items[1].itemKey);
	});

	test('provider uses draft agents before session customizations hydrate', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const fileService = new class extends mock<IFileService>() { };
		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			undefined,
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));
		provider.setDraftCustomAgents(observableValue<readonly AgentCustomization[]>('draftAgents', [{
			type: CustomizationType.Agent,
			id: 'file:///workspace/.github/agents/reviewer.agent.md',
			uri: 'file:///workspace/.github/agents/reviewer.agent.md',
			name: 'Reviewer',
			description: 'Review workspace changes',
		}]));

		const agents = await provider.provideCustomAgents(testSessionResource, CancellationToken.None);

		assert.deepStrictEqual(agents.map(agent => ({ name: agent.name, description: agent.description })), [{
			name: 'Reviewer',
			description: 'Review workspace changes',
		}]);
	});

	test('provider keeps client-synced entries distinct from host-owned entries', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const hostScoped: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/shared', uri: 'file:///plugins/shared', name: 'Shared Plugin', };
		const synced: Customization = {
			...hostScoped,
			clientId: 'test-client',
		};

		connection.setRootState({
			agents: [createAgentInfo([hostScoped])],
		});

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, [hostScoped]),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		connection.fireAction({
			channel: agentHostSessionId,
			serverSeq: 1,
			origin: undefined,
			action: {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [synced],
			},
		});

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		assert.strictEqual(items.length, 2);
		assert.notStrictEqual(items[0].itemKey, items[1].itemKey);
	});

	test('provider marks client-synced entries as delivered from the client and leaves host entries unmarked', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const hostPlugin: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/host-plugin', uri: 'file:///plugins/host-plugin', name: 'Host Plugin', };
		const clientPlugin: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/client-plugin', uri: 'file:///plugins/client-plugin', name: 'Client Plugin', };
		const synced: Customization = {
			...clientPlugin,
			clientId: 'test-client',
		};

		connection.setRootState({
			agents: [createAgentInfo([hostPlugin])],
		});

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, [hostPlugin]),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		connection.fireAction({
			channel: agentHostSessionId,
			serverSeq: 1,
			origin: undefined,
			action: {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [synced],
			},
		});

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		assert.strictEqual(items.length, 2);

		const hostItem = items.find(i => i.name === 'Host Plugin');
		const clientItem = items.find(i => i.name === 'Client Plugin');
		assert.ok(hostItem, 'should have a host item');
		assert.ok(clientItem, 'should have a client item');
		assert.deepStrictEqual(
			[{ groupKey: hostItem.groupKey, delivery: hostItem.delivery }, { groupKey: clientItem.groupKey, delivery: clientItem.delivery }],
			[{ groupKey: undefined, delivery: undefined }, { groupKey: undefined, delivery: 'syncedFromClient' }],
		);
	});

	test('provider hides synthetic bundle but still expands its contents', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const bundleUri = `${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority`;
		const bundleRef = { type: CustomizationType.Plugin as const, id: bundleUri, uri: bundleUri, name: 'VS Code Synced Data' };

		connection.setRootState({ agents: [createAgentInfo([])] });

		// Mock file service that returns a skills directory with one child
		const skillFileUri = URI.parse(`${bundleUri}/skills/my-skill`);
		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return true; }
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				if (!resource.path.endsWith('/skills')) {
					throwFileNotFound();
				}
				return withMetadata({
					resource,
					name: 'skills',
					isFile: false,
					isDirectory: true,
					isSymbolicLink: false,
					readonly: false,
					mtime: 0,
					ctime: 0,
					size: 0,
					children: [{
						name: 'my-skill',
						resource: skillFileUri,
						isFile: false,
						isDirectory: true,
						isSymbolicLink: false,
						readonly: false,
						mtime: 0,
						ctime: 0,
						size: 0,
						children: [],
					}],
				});
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				if (resource.path.endsWith('/my-skill/SKILL.md')) {
					const content = '---\n---\n';
					return { resource, name: 'SKILL.md', value: VSBuffer.fromString(content), mtime: 0, ctime: 0, etag: '', size: content.length, readonly: false, locked: false, executable: false };
				}
				throw new Error('ENOENT');
			}
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		provider.setDraftCustomizations(observableValue('draftCustomizations', [bundleRef]));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		// The synthetic bundle itself should NOT appear as a top-level item
		assert.ok(!items.some(i => i.name === 'VS Code Synced Data'), 'synthetic bundle should be hidden');
		// But its expanded child should appear
		const skillItem = items.find(i => i.name === 'my-skill');
		assert.ok(skillItem, 'expanded skill from bundle should be present');
		assert.strictEqual(skillItem.delivery, 'syncedFromClient', 'expanded children from bundle should be marked as synced from the client');
	});

	test('toRemoteUri preserves synced-customization scheme URIs', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const bundleUri = `${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority`;
		const bundleRef: Customization = { type: CustomizationType.Plugin, id: bundleUri, uri: bundleUri, name: 'VS Code Synced Data', };
		const synced: Customization = {
			...bundleRef,
			clientId: 'test-client',
		};

		connection.setRootState({ agents: [createAgentInfo([])] });

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		connection.fireAction({
			channel: agentHostSessionId,
			serverSeq: 1,
			origin: undefined,
			action: {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [synced],
			},
		});

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		// No top-level item (bundle is hidden), but check that plugin expansion
		// attempted with the original scheme — not agent-host://
		// This is verified indirectly: canHandleResource returns false so
		// no children are produced, but importantly no crash occurred
		// (toAgentHostUri would throw for this scheme).
		assert.strictEqual(items.length, 0);
	});

	test('provider propagates status and enabled from session customizations', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const pluginRef: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/my-plugin', uri: 'file:///plugins/my-plugin', name: 'My Plugin', };
		const sessionCustomization: Customization = {
			...pluginRef,
			// TODO: Step 2 selects the persisted enablement scope.
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			load: { kind: CustomizationLoadStatus.Error, message: 'something went wrong' },
		};

		connection.setRootState({ agents: [createAgentInfo([pluginRef])] });

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, [pluginRef]),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		connection.fireAction({
			channel: agentHostSessionId,
			serverSeq: 1,
			origin: undefined,
			action: {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [sessionCustomization],
			},
		});

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		// Host-scoped plugin from root + session customization → merged into one entry
		// The session customization entry updates status/statusMessage
		const sessionItem = items.find(i => i.status === 'error');
		assert.ok(sessionItem, 'should have an item with error status');
		assert.strictEqual(sessionItem.statusMessage, 'something went wrong');
	});

	test('provider fires one change event on SessionCustomizationsChanged action', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const pluginRef: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/host', uri: 'file:///plugins/host', name: 'Host Plugin', };
		connection.setRootState({ agents: [createAgentInfo([pluginRef])] });

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, [pluginRef]),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		let changeCount = 0;
		disposables.add(provider.onDidChange(() => changeCount++));

		connection.fireAction({
			channel: agentHostSessionId,
			serverSeq: 1,
			origin: undefined,
			action: {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [pluginRef],
			},
		});

		assert.strictEqual(changeCount, 1, 'should fire one change event from customization service');
	});

	test('removeConfiguredPlugin dispatches updated list without the removed plugin', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const controller = disposables.add(new RemoteAgentPluginController(
			'Test Host',
			'test-authority',
			connection,
			{} as IFileDialogService,
			createNotificationService(),
			{} as IAICustomizationWorkspaceService,
		));

		const pluginB: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/b', uri: 'file:///plugins/b', name: 'Plugin B', };

		connection.setRootState({
			agents: [],
			config: {
				schema: { type: 'object', properties: {} },
				values: {
					customizations: [
						{ uri: 'file:///plugins/a', displayName: 'Plugin A' },
						{ uri: 'file:///plugins/b', displayName: 'Plugin B' },
						{ uri: 'file:///plugins/c', displayName: 'Plugin C' },
					],
				},
			},
		});

		await controller.removeConfiguredPlugin(pluginB);

		assert.strictEqual(connection.dispatchedActions.length, 1);
		assert.deepStrictEqual(connection.dispatchedActions[0], {
			channel: 'ahp-root://',
			action: {
				type: ActionType.RootConfigChanged,
				config: {
					customizations: [
						{ uri: 'file:///plugins/a', displayName: 'Plugin A' },
						{ uri: 'file:///plugins/c', displayName: 'Plugin C' },
					],
				},
			},
		});
	});

	test('multiple client-synced entries all appear with distinct keys', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const clientA: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/client-a', uri: 'file:///plugins/client-a', name: 'Client A', };
		const clientB: Customization = { type: CustomizationType.Plugin, id: 'file:///plugins/client-b', uri: 'file:///plugins/client-b', name: 'Client B', };

		connection.setRootState({ agents: [createAgentInfo([])] });

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return false; }
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		connection.fireAction({
			channel: agentHostSessionId,
			serverSeq: 1,
			origin: undefined,
			action: {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [
					{ ...clientA, clientId: 'test-client' },
					{ ...clientB, clientId: 'test-client' },
				],
			},
		});

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		assert.strictEqual(items.length, 2);
		assert.ok(items.find(i => i.name === 'Client A'), 'should have Client A');
		assert.ok(items.find(i => i.name === 'Client B'), 'should have Client B');
		const keys = items.map(i => i.itemKey);
		assert.strictEqual(new Set(keys).size, 2, 'all item keys should be unique');
	});

	test('provider classifies agent host synthetic customizations as built-in', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const containerUri = URI.from({ scheme: AGENT_BUILTIN_CUSTOMIZATION_SCHEME, path: '/skills' }).toString();
		const skillUri = URI.from({ scheme: AGENT_BUILTIN_CUSTOMIZATION_SCHEME, path: '/skill/code-review' }).toString();
		const container: Customization = {
			type: CustomizationType.Directory,
			id: containerUri,
			uri: containerUri,
			name: 'builtin',
			enabled: true,
			contents: CustomizationType.Skill,
			writable: false,
			load: { kind: CustomizationLoadStatus.Loaded },
			children: [{
				type: CustomizationType.Skill,
				id: skillUri,
				uri: skillUri,
				name: 'code-review',
				description: 'Review the current diff.',
			}],
		};
		connection.setRootState({ agents: [createAgentInfo([container])] });

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			new class extends mock<IFileService>() { }(),
			new NullLogService(),
			createTestCustomAgentsService(connection, [container]),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);

		assert.deepStrictEqual(items.map(item => ({
			name: item.name,
			source: item.source,
			uri: item.uri.toString(),
		})), [{
			name: 'code-review',
			source: AICustomizationSources.builtin,
			uri: 'vscode-agent-host://test-authority/skill/code-review?_ah%3DeyJzY2hlbWUiOiJhZ2VudC1idWlsdGluIn0',
		}]);
	});

	test('provider parses skill metadata, rewrites folder URIs to SKILL.md, and skips unreadable folder skills', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const plugin = { type: CustomizationType.Plugin as const, id: 'file:///plugins/skills-bundle', uri: 'file:///plugins/skills-bundle', name: 'Skills Bundle' };

		// Build a synthetic plugin that contains a `skills/` directory with:
		//  - `valid-skill/` folder (SKILL.md parses with name + description)
		//  - `broken-skill/` folder (SKILL.md read fails — entry should be skipped)
		//  - `legacy.skill.md` flat file (kept as-is, name from filename)
		const skillsDirChildren: IFileStat[] = [
			{ name: 'valid-skill', resource: URI.parse('vscode-agent-host://test/plugins/skills-bundle/skills/valid-skill'), isFile: false, isDirectory: true, isSymbolicLink: false, children: undefined },
			{ name: 'broken-skill', resource: URI.parse('vscode-agent-host://test/plugins/skills-bundle/skills/broken-skill'), isFile: false, isDirectory: true, isSymbolicLink: false, children: undefined },
			{ name: 'legacy.skill.md', resource: URI.parse('vscode-agent-host://test/plugins/skills-bundle/skills/legacy.skill.md'), isFile: true, isDirectory: false, isSymbolicLink: false, children: undefined },
		];

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return true; }
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				if (!resource.path.endsWith('/skills')) {
					throwFileNotFound();
				}
				return withMetadata({ name: 'skills', resource, isFile: false, isDirectory: true, isSymbolicLink: false, children: skillsDirChildren });
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				if (resource.path.endsWith('/valid-skill/SKILL.md')) {
					const content = '---\nname: Pretty Name\ndescription: A friendly skill description\n---\n\n# Body\n';
					return { resource, name: 'SKILL.md', value: VSBuffer.fromString(content), mtime: 0, ctime: 0, etag: '', size: content.length, readonly: false, locked: false, executable: false };
				}
				throw new Error('ENOENT');
			}
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));
		provider.setDraftCustomizations(observableValue('draftCustomizations', [plugin]));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);

		const skillItems = items.filter(i => i.type === PromptsType.skill);
		assert.deepStrictEqual(
			skillItems.map(i => ({ name: i.name, description: i.description, uri: i.uri.toString() })).sort((a, b) => a.name.localeCompare(b.name)),
			[
				{ name: 'Pretty Name', description: 'A friendly skill description', uri: 'vscode-agent-host://test/plugins/skills-bundle/skills/valid-skill/SKILL.md' },
			].sort((a, b) => a.name.localeCompare(b.name)),
		);

		// Each expanded (non-bundle) item must carry a `pluginUri` so that
		// downstream slash-command resolution can build a `plugin:`-prefixed
		// command id via `getCanonicalPluginCommandId`.
		const expectedPluginUri = plugin.uri;
		for (const skillItem of skillItems) {
			assert.strictEqual(skillItem.pluginUri?.toString(), expectedPluginUri, `skill ${skillItem.name} should carry pluginUri`);
		}
	});

	test('provider recovers original provenance for synthetic-bundle children via the origin resolver', async () => {
		const connection = disposables.add(new MockAgentConnection());

		// The synthetic "VS Code Synced Data" bundle lives under the synced scheme.
		const bundleUri = `${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority`;
		const bundle: Customization = { type: CustomizationType.Plugin, id: bundleUri, uri: bundleUri, name: 'VS Code Synced Data', };

		connection.setRootState({ agents: [createAgentInfo([])] });

		const ruleResource = URI.parse(`${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority/rules/my-rule.md`);
		const rulesDirChildren: IFileStat[] = [
			{ name: 'my-rule.md', resource: ruleResource, isFile: true, isDirectory: false, isSymbolicLink: false, children: undefined },
		];

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return true; }
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				if (!resource.path.endsWith('/rules')) {
					throwFileNotFound();
				}
				return withMetadata({ name: 'rules', resource, isFile: false, isDirectory: true, isSymbolicLink: false, children: rulesDirChildren });
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				const content = '---\nname: My Rule\ndescription: A synced rule\n---\n';
				return { resource, name: 'my-rule.md', value: VSBuffer.fromString(content), mtime: 0, ctime: 0, etag: '', size: content.length, readonly: false, locked: false, executable: false };
			}
		};

		const originUri = URI.parse('file:///home/user/.config/rules/my-rule.md');
		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			syncedUri => syncedUri.toString() === ruleResource.toString()
				? { uri: originUri, source: 'extension', extensionId: 'pub.ext', pluginUri: undefined }
				: undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		provider.setDraftCustomizations(observableValue('draftCustomizations', [bundle]));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		const rule = items.find(i => i.type === PromptsType.instructions);
		assert.ok(rule, 'the synced rule should be expanded');
		assert.deepStrictEqual(
			{ uri: rule.uri.toString(), source: rule.source, extensionId: rule.extensionId, groupKey: rule.groupKey },
			{ uri: originUri.toString(), source: 'extension', extensionId: 'pub.ext', groupKey: undefined },
		);
	});

	test('provider keeps client delivery for recovered user provenance', async () => {
		const connection = disposables.add(new MockAgentConnection());
		const bundleUri = `${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority`;
		const bundle: Customization = { type: CustomizationType.Plugin, id: bundleUri, uri: bundleUri, name: 'VS Code Synced Data', };
		connection.setRootState({ agents: [createAgentInfo([])] });

		const ruleResource = URI.parse(`${bundleUri}/rules/user-rule.instructions.md`);
		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return true; }
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				if (!resource.path.endsWith('/rules')) {
					throwFileNotFound();
				}
				return withMetadata({ name: 'rules', resource, isFile: false, isDirectory: true, isSymbolicLink: false, children: [{ name: 'user-rule.instructions.md', resource: ruleResource, isFile: true, isDirectory: false, isSymbolicLink: false, children: undefined }] });
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				const content = 'User rule';
				return { resource, name: 'user-rule.instructions.md', value: VSBuffer.fromString(content), mtime: 0, ctime: 0, etag: '', size: content.length, readonly: false, locked: false, executable: false };
			}
		};
		const originUri = URI.parse('file:///home/user/.copilot/instructions/user-rule.instructions.md');
		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			syncedUri => syncedUri.toString() === ruleResource.toString()
				? { uri: originUri, source: 'user', extensionId: undefined, pluginUri: undefined }
				: undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));
		provider.setDraftCustomizations(observableValue('draftCustomizations', [bundle]));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		const rule = items.find(item => item.type === PromptsType.instructions);
		assert.ok(rule);
		assert.deepStrictEqual({
			uri: rule.uri.toString(),
			source: rule.source,
			delivery: rule.delivery,
		}, {
			uri: originUri.toString(),
			source: 'user',
			delivery: 'syncedFromClient',
		});
	});

	test('provider leaves synthetic-bundle children unchanged when no origin is known', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const bundleUri = `${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority`;
		const bundle: Customization = { type: CustomizationType.Plugin, id: bundleUri, uri: bundleUri, name: 'VS Code Synced Data', };

		connection.setRootState({ agents: [createAgentInfo([])] });

		const ruleResource = URI.parse(`${SYNCED_CUSTOMIZATION_SCHEME}:///test-authority/rules/my-rule.md`);
		const rulesDirChildren: IFileStat[] = [
			{ name: 'my-rule.md', resource: ruleResource, isFile: true, isDirectory: false, isSymbolicLink: false, children: undefined },
		];

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return true; }
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				if (!resource.path.endsWith('/rules')) {
					throwFileNotFound();
				}
				return withMetadata({ name: 'rules', resource, isFile: false, isDirectory: true, isSymbolicLink: false, children: rulesDirChildren });
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				const content = '---\nname: My Rule\n---\n';
				return { resource, name: 'my-rule.md', value: VSBuffer.fromString(content), mtime: 0, ctime: 0, etag: '', size: content.length, readonly: false, locked: false, executable: false };
			}
		};

		// No resolver wired: children keep their synced URI and default source.
		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));

		provider.setDraftCustomizations(observableValue('draftCustomizations', [bundle]));

		const items = await provider.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
		const rule = items.find(i => i.type === PromptsType.instructions);
		assert.ok(rule, 'the synced rule should be expanded');
		assert.strictEqual(rule.uri.toString(), ruleResource.toString());
	});

	test('CustomizationHarnessService.getSlashCommands prefixes discovered skill names with the plugin id', async () => {
		const connection = disposables.add(new MockAgentConnection());

		const plugin = { type: CustomizationType.Plugin as const, id: 'file:///plugins/skills-bundle', uri: 'file:///plugins/skills-bundle', name: 'Skills Bundle' };

		const skillsDirChildren: IFileStat[] = [
			{ name: 'lint', resource: URI.parse('vscode-agent-host://test/plugins/skills-bundle/skills/lint'), isFile: false, isDirectory: true, isSymbolicLink: false, children: undefined },
		];

		const fileService = new class extends mock<IFileService>() {
			override async canHandleResource() { return true; }
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				if (!resource.path.endsWith('/skills')) {
					throwFileNotFound();
				}
				return withMetadata({ name: 'skills', resource, isFile: false, isDirectory: true, isSymbolicLink: false, children: skillsDirChildren });
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				if (resource.path.endsWith('/lint/SKILL.md')) {
					const content = '---\nname: Lint\ndescription: A lint skill\n---\n';
					return { resource, name: 'SKILL.md', value: VSBuffer.fromString(content), mtime: 0, ctime: 0, etag: '', size: content.length, readonly: false, locked: false, executable: false };
				}
				throw new Error('ENOENT');
			}
		};

		const provider = disposables.add(new AgentCustomizationItemProvider(
			{ clientId: 'test-client', resourceUris: createAgentHostResourceUriMapper('test-authority') },
			() => { },
			undefined,
			fileService,
			new NullLogService(),
			createTestCustomAgentsService(connection, []),
			new MockPromptsService(), extensionCustomizations, new NullAgenticSkillsService(), labelService,
		));
		provider.setDraftCustomizations(observableValue('draftCustomizations', [plugin]));

		const harnessId = 'remote-agent-host-test';
		const testSessionResource = URI.parse('remote-agent-host-test:///test-session');
		const descriptor: IHarnessDescriptor = {
			id: harnessId,
			label: 'Remote Agent Host (test)',
			icon: ThemeIcon.fromId(Codicon.remote.id),
			itemProvider: provider,
		};
		const harnessService = disposables.add(new CustomizationHarnessServiceBase([descriptor], harnessId, new MockPromptsService()));

		const commands = await harnessService.getSlashCommands(testSessionResource, CancellationToken.None);
		const skillCommand = commands.find(c => c.type === PromptsType.skill);
		assert.ok(skillCommand, 'should have a skill slash command');
		assert.strictEqual(skillCommand.name, 'skills-bundle:lint', 'skill command name should be plugin-prefixed');
	});
});
