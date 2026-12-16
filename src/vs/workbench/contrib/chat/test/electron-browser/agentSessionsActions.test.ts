/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CONTEXT_ACCESSIBILITY_MODE_ENABLED } from '../../../../../platform/accessibility/common/accessibility.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContext, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INativeHostService, IOpenAgentsWindowOptions } from '../../../../../platform/native/common/native.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { AgentsWindowOpenSource } from '../../../../../platform/window/common/window.js';
import { IWorkspaceContextService, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { extUri } from '../../../../../base/common/resources.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IsSessionsWindowContext, RemoteNameContext, WorkbenchStateContext } from '../../../../common/contextkeys.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { IExtensionService, NullExtensionService } from '../../../../services/extensions/common/extensions.js';
import { InWindowStackContext } from '../../../../services/windowStack/common/windowStack.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ChatViewId, IChatWidget, IChatWidgetService } from '../../browser/chat.js';
import { ChatViewPane } from '../../browser/widgetHosts/viewPane/chatViewPane.js';
import { ChatWidget } from '../../browser/widget/chatWidget.js';
import { IChatViewTitleActionContext } from '../../common/actions/chatActions.js';
import { AgentsModeActive } from '../../browser/agentSessions/agentsModeActions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, ChatAgentLocation, ChatConfiguration, OPEN_AGENTS_WINDOW_COMMAND_ID, OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID, SWITCH_TO_AGENTS_LAYOUT_COMMAND_ID } from '../../common/constants.js';
import { ChatViewModel, IChatViewModel } from '../../common/model/chatViewModel.js';
import { IChatModel, IChatRequestModel } from '../../common/model/chatModel.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { OpenAgentsWindowAction, OpenChatSessionInAgentsWindowAction, OpenWorkspaceInAgentsContribution, OpenWorkspaceInAgentsWindowAction, OpenWorkspaceInAgentsWindowChatTitleAction, OpenWorkspaceInAgentsWindowTitleBarAction, registerSwitchToAgentsLayoutCommand, SwitchToAgentsLayoutAction } from '../../electron-browser/agentSessions/agentSessionsActions.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

class TestCommandService extends mock<ICommandService>() {
	readonly calls: { readonly commandId: string; readonly args: readonly unknown[] }[] = [];

	override async executeCommand<T = unknown>(commandId: string, ...args: unknown[]): Promise<T | undefined> {
		this.calls.push({ commandId, args });
		return undefined;
	}
}

suite('Agents window launch enablement', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const actions: Action2[] = [
		new OpenWorkspaceInAgentsWindowAction(),
		new OpenAgentsWindowAction(),
		new OpenChatSessionInAgentsWindowAction(),
		new OpenWorkspaceInAgentsWindowChatTitleAction(),
		new OpenWorkspaceInAgentsWindowTitleBarAction(),
	];
	const explicitTargets: IOpenAgentsWindowOptions[] = [
		{ folderUri: URI.file('/explicit') },
		{ reveal: URI.parse('agent-host-copilot:/session') },
		{ reveal: 'new', draft: { inputText: 'Keep this prompt', attachments: '[]' } },
	];
	const scenarios = [
		...actions.map(action => ({ name: action.desc.id, command: action.desc.id, args: [] })),
		...explicitTargets.map(target => ({ name: `explicit ${Object.keys(target)[0]}`, command: OPEN_AGENTS_WINDOW_COMMAND_ID, args: [target] })),
	];

	function createContribution(sessionCount?: number) {
		const instantiationService = disposables.add(new TestInstantiationService());
		const storageService = disposables.add(new InMemoryStorageService());
		if (sessionCount !== undefined) {
			storageService.store(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, sessionCount, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		const contextKeyService = disposables.add(new MockContextKeyService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IProductService, upcastPartial<IProductService>({}));
		instantiationService.stub(IActionViewItemService, upcastPartial<IActionViewItemService>({ register: () => Disposable.None }));
		disposables.add(instantiationService.createInstance(OpenWorkspaceInAgentsContribution));
		return { storageService, contextKeyService };
	}

	test('restores whether a session has been created in the Agents Window', () => {
		assert.deepStrictEqual([undefined, 0, 1, 2].map(count => {
			const { contextKeyService } = createContribution(count);
			return contextKeyService.getContextKeyValue(ChatContextKeys.hasCreatedSessionInAgentsWindow.key);
		}), [false, false, true, true]);
	});

	test('enables both default keybindings only after the first Agents Window session without gating the command', () => {
		const { storageService, contextKeyService } = createContribution();
		const screenReaderMode = CONTEXT_ACCESSIBILITY_MODE_ENABLED.bindTo(contextKeyService);
		const isSessionsWindow = IsSessionsWindowContext.bindTo(contextKeyService);
		contextKeyService.createKey(`config.${ChatConfiguration.AgentEnabled}`, true);
		const context: IContext = { getValue: key => contextKeyService.getContextKeyValue(key) };
		const action = new OpenAgentsWindowAction();
		const keybindings = action.desc.keybinding;
		assert.ok(Array.isArray(keybindings));
		const matches = () => keybindings.map(keybinding => keybinding.when?.evaluate(context));

		screenReaderMode.set(false);
		const beforeFirstSession = matches();
		const commandAvailableBeforeFirstSession = action.desc.precondition?.evaluate(context);
		screenReaderMode.set(true);
		const screenReaderBeforeFirstSession = matches();

		storageService.store(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, 1, StorageScope.APPLICATION, StorageTarget.MACHINE);
		const screenReaderAfterFirstSession = matches();
		screenReaderMode.set(false);
		const afterFirstSession = matches();
		isSessionsWindow.set(true);
		const inAgentsWindow = matches();

		assert.deepStrictEqual({
			beforeFirstSession,
			commandAvailableBeforeFirstSession,
			screenReaderBeforeFirstSession,
			screenReaderAfterFirstSession,
			afterFirstSession,
			inAgentsWindow,
		}, {
			beforeFirstSession: [false, false],
			commandAvailableBeforeFirstSession: true,
			screenReaderBeforeFirstSession: [false, false],
			screenReaderAfterFirstSession: [false, true],
			afterFirstSession: [true, false],
			inAgentsWindow: [false, false],
		});
	});

	test('layout switch command does not add a separate toolbar action', () => {
		assert.strictEqual(new SwitchToAgentsLayoutAction().desc.menu, undefined);
	});

	test('layout switch command reuses the expanded Chat control for a saved or empty chat', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		ChatContextKeys.inputHasSendableContent.bindTo(contextKeyService).set(false);
		InWindowStackContext.bindTo(contextKeyService).set(true);
		WorkbenchStateContext.bindTo(contextKeyService).set('folder');
		RemoteNameContext.bindTo(contextKeyService).set('');
		const sessionResource = URI.parse(`${SessionType.AgentHostCopilot}:/session`);
		let requests = [upcastPartial<IChatRequestModel>({ id: 'existing-request' })];
		const viewModel = upcastPartial<ChatViewModel>({
			sessionResource,
			model: upcastPartial<IChatModel>({ getRequests: () => requests }),
		});
		const widget = upcastPartial<ChatWidget>({
			location: ChatAgentLocation.Chat,
			viewContext: {},
			viewModel,
			scopedContextKeyService: contextKeyService,
		});
		const workspaceFolder = new WorkspaceFolder({ uri: URI.file('/workspace'), name: 'workspace', index: 0 });
		const calls: (boolean | string)[] = [];
		let rejectHandoff = false;
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.AgentEnabled]: true }));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			getWidgetBySessionResource: () => widget,
		}));
		instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({
			openAgentsWindow: async options => {
				calls.push(`handoff ${options?.switchToAgentsLayout} ${typeof options?.reveal === 'string' ? options.reveal : 'session'} ${URI.revive(options?.folderUri)?.path}`);
				if (rejectHandoff) {
					throw new Error('Editor window is no longer available');
				}
			},
		}));
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({
			isAuxiliaryBarMaximized: () => false,
			setAuxiliaryBarMaximized: maximized => { calls.push(maximized); return true; },
		}));
		instantiationService.stub(IViewDescriptorService, upcastPartial<IViewDescriptorService>({ getViewLocationById: () => ViewContainerLocation.AuxiliaryBar }));
		instantiationService.stub(IViewsService, {}, 'getActiveViewWithId', () => upcastPartial<ChatViewPane>({ widget, isBodyVisible: () => true }));
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			getWorkspace: () => testIWorkspace({ id: 'workspace', folders: [workspaceFolder] }),
		}));
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({
			remoteAuthority: undefined,
		}));
		const registration = CommandsRegistry.getCommand(SWITCH_TO_AGENTS_LAYOUT_COMMAND_ID) ? undefined : registerSwitchToAgentsLayoutCommand();
		try {
			const switchLayout = async () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(SWITCH_TO_AGENTS_LAYOUT_COMMAND_ID)!.handler(accessor));
			const handled = await switchLayout();
			requests = [];
			const handledEmpty = await switchLayout();
			rejectHandoff = true;
			await assert.rejects(switchLayout, /Editor window is no longer available/);
			assert.deepStrictEqual({ handled, handledEmpty, calls }, {
				handled: true,
				handledEmpty: true,
				calls: [true, 'handoff true session undefined', false, true, 'handoff true new /workspace', false, true, 'handoff true new /workspace', false],
			});
		} finally {
			registration?.dispose();
		}
	});

	for (const scenario of scenarios) {
		test(`direct command respects effective agent enablement: ${scenario.name}`, async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			const configurationService = new TestConfigurationService({ [ChatConfiguration.AgentEnabled]: false });
			disposables.add(configurationService.onDidChangeConfigurationEmitter);
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(IExtensionService, new NullExtensionService());
			instantiationService.stub(ILogService, disposables.add(new NullLogService()));
			instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
				getWorkspace: () => (testIWorkspace({ id: 'empty', folders: [] })),
			}));
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
			const calls: IOpenAgentsWindowOptions[] = [];
			instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({
				openAgentsWindow: async options => { calls.push(options ?? {}); },
			}));
			for (const action of actions) {
				disposables.add(CommandsRegistry.registerCommand(action.desc.id, (accessor, ...args) => action.run(accessor, ...args)));
			}
			const commandService = disposables.add(instantiationService.createInstance(CommandService));
			instantiationService.stub(ICommandService, commandService);
			const execute = () => commandService.executeCommand(scenario.command, ...scenario.args);
			const disabledError = { message: 'The Agents window is unavailable because agent mode is disabled.' };

			await assert.rejects(execute(), disabledError);
			const initiallyDisabledCalls = calls.length;
			await configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, true);
			await execute();
			const enabledCalls = calls.length;
			await configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);
			await assert.rejects(execute(), disabledError);

			assert.deepStrictEqual({
				initiallyDisabledCalls,
				enabledCalls,
				disabledAgainCalls: calls.length,
			}, { initiallyDisabledCalls: 0, enabledCalls: 1, disabledAgainCalls: 1 });
		});
	}
});

suite('OpenWorkspaceInAgentsWindowAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const activeFile of ['/second/file.ts', undefined]) {
		test(`explicit Open in Agents prefers the active root with a first-root fallback (${activeFile ?? 'no editor'})`, async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
			const folders = ['/first', '/second'].map((path, index) => new WorkspaceFolder({ uri: URI.file(path), name: path, index }));
			const calls: IOpenAgentsWindowOptions[] = [];
			instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
				getWorkspace: () => (testIWorkspace({ id: 'multi-root', folders })),
				getWorkspaceFolder: uri => folders.find(folder => extUri.isEqualOrParent(uri, folder.uri)) ?? null,
			}));
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				activeEditor: activeFile ? upcastPartial<EditorInput>({ resource: URI.file(activeFile) }) : undefined,
			}));
			instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({
				openAgentsWindow: async options => { calls.push(options ?? {}); },
			}));
			await instantiationService.invokeFunction(accessor => new OpenWorkspaceInAgentsWindowAction().run(accessor));
			assert.deepStrictEqual(calls.map(call => ({ folder: URI.revive(call.folderUri)?.path, isDefault: call.folderUriIsDefault })), [{
				folder: activeFile ? '/second' : '/first', isDefault: undefined,
			}]);
		});
	}

	test('opens the Agents Window with the local folder and Dev Container preference', async () => {
		const store = disposables.add(new DisposableStore());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
		let workspaceFolderUri = URI.file('/workspace');
		const calls: IOpenAgentsWindowOptions[] = [];
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			getWorkspace: () => (testIWorkspace({
				id: 'workspace',
				folders: [{
					uri: workspaceFolderUri,
					name: 'workspace',
					index: 0,
					toResource: relativePath => URI.joinPath(workspaceFolderUri, relativePath),
				}],
			})),
		}));
		instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({
			openAgentsWindow: async options => { calls.push(options ?? {}); },
		}));

		await instantiationService.invokeFunction(accessor => new OpenWorkspaceInAgentsWindowAction().run(accessor, {
			source: AgentsWindowOpenSource.TitleBar,
		}));
		const hostFolderUri = URI.file('/host/workspace');
		workspaceFolderUri = URI.from({
			scheme: Schemas.vscodeRemote,
			authority: `dev-container+${encodeHex(VSBuffer.fromString(hostFolderUri.fsPath))}`,
			path: '/workspaces/project',
		});
		await instantiationService.invokeFunction(accessor => new OpenWorkspaceInAgentsWindowAction().run(accessor, {
			source: AgentsWindowOpenSource.ChatTitleBar,
		}));

		assert.deepStrictEqual(calls.map(call => ({
			folderUri: URI.revive(call.folderUri)?.toString(),
			source: call.source,
		})), [{
			folderUri: URI.file('/workspace').toString(),
			source: AgentsWindowOpenSource.TitleBar,
		}, {
			folderUri: workspaceFolderUri.toString(),
			source: AgentsWindowOpenSource.ChatTitleBar,
		}]);
	});
});

suite('OpenChatSessionInAgentsWindowAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('names the remote machine of a remote window\'s own agent host sessions and passes its folder for a fallback', async () => {
		const calls: { folder: string | undefined; reveal: string | undefined; revealRemoteAuthority: string | undefined }[] = [];
		const run = async (remoteAuthority: string | undefined, folders: URI[], session: string) => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
			instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority }));
			instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
				getWorkspace: () => (testIWorkspace({ id: 'workspace', folders: folders.map((uri, index) => new WorkspaceFolder({ uri, name: uri.path, index })) })),
			}));
			instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({
				openAgentsWindow: async options => { calls.push({ folder: URI.revive(options?.folderUri)?.toString(), reveal: options?.reveal === 'new' ? 'new' : URI.revive(options?.reveal)?.toString(), revealRemoteAuthority: options?.revealRemoteAuthority }); },
			}));
			await instantiationService.invokeFunction(accessor => new OpenChatSessionInAgentsWindowAction().run(accessor, URI.parse(session)));
		};
		const remoteFolder = URI.from({ scheme: Schemas.vscodeRemote, authority: 'tunnel+box', path: '/project' });
		await run('tunnel+box', [remoteFolder], 'agent-host-copilotcli:/session');
		await run('tunnel+box', [], 'agent-host-copilotcli:/session');
		await run('tunnel+box', [remoteFolder], 'copilotcli:/session');
		await run(undefined, [URI.file('/project')], 'agent-host-copilotcli:/session');
		assert.deepStrictEqual(calls, [
			{ folder: remoteFolder.toString(), reveal: 'agent-host-copilotcli:/session', revealRemoteAuthority: 'tunnel+box' },
			{ folder: undefined, reveal: 'agent-host-copilotcli:/session', revealRemoteAuthority: 'tunnel+box' },
			{ folder: undefined, reveal: 'copilotcli:/session', revealRemoteAuthority: undefined },
			{ folder: undefined, reveal: 'agent-host-copilotcli:/session', revealRemoteAuthority: undefined },
		]);
	});
});

suite('OpenAgentsWindowAction workspace defaults', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const scenario of [
		{ name: 'single folder', folders: ['/one'], activeFile: undefined, expected: '/one' },
		{ name: 'active file in a multi-root workspace', folders: ['/one', '/two'], activeFile: '/two/file.ts', expected: '/two' },
		{ name: 'no active file in a multi-root workspace', folders: ['/one', '/two'], activeFile: undefined, expected: undefined },
		{ name: 'active file outside the workspace', folders: ['/one', '/two'], activeFile: '/elsewhere/file.ts', expected: undefined },
		{ name: 'empty editor window', folders: [], activeFile: '/elsewhere/file.ts', expected: undefined },
	]) {
		test(`infers ${scenario.name} without turning it into an explicit selection`, async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
			const folders = scenario.folders.map((path, index) => new WorkspaceFolder({ uri: URI.file(path), name: path, index }));
			const calls: IOpenAgentsWindowOptions[] = [];
			instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
				getWorkspace: () => (testIWorkspace({ id: 'workspace', folders })),
				getWorkspaceFolder: resource => folders.find(folder => extUri.isEqualOrParent(resource, folder.uri)) ?? null,
			}));
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				activeEditor: scenario.activeFile ? upcastPartial<EditorInput>({ resource: URI.file(scenario.activeFile) }) : undefined,
			}));
			instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({
				openAgentsWindow: async options => { calls.push(options ?? {}); },
			}));

			await instantiationService.invokeFunction(accessor => new OpenAgentsWindowAction().run(accessor, { source: AgentsWindowOpenSource.KeyboardShortcut }));
			assert.deepStrictEqual(calls.map(call => ({
				folder: URI.revive(call.folderUri)?.path,
				isDefault: call.folderUriIsDefault,
				source: call.source,
			})), [{ folder: scenario.expected, isDefault: scenario.expected ? true : undefined, source: AgentsWindowOpenSource.KeyboardShortcut }]);
		});
	}

	test('preserves explicit folder and existing-session arguments without consulting editor context', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		const calls: IOpenAgentsWindowOptions[] = [];
		instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({ openAgentsWindow: async options => { calls.push(options ?? {}); } }));
		const explicit = { folderUri: URI.file('/explicit') };
		const existing = { reveal: URI.parse('agent-host-copilot:/session') };
		await instantiationService.invokeFunction(accessor => new OpenAgentsWindowAction().run(accessor, explicit));
		await instantiationService.invokeFunction(accessor => new OpenAgentsWindowAction().run(accessor, existing));
		assert.deepStrictEqual(calls, [
			{ ...explicit, source: AgentsWindowOpenSource.CommandPalette },
			{ ...existing, source: AgentsWindowOpenSource.CommandPalette },
		]);
	});
});

suite('OpenWorkspaceInAgentsWindowTitleBarAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const setting = ChatConfiguration.TitleBarOpenInAgentsWindowRevealCurrentSession;
	const copilotCliSession = URI.from({ scheme: SessionType.CopilotCLI, path: '/session' });
	const agentHostCopilotSession = URI.from({ scheme: SessionType.AgentHostCopilot, path: '/session' });

	/**
	 * Clicks the title-bar button while `sessionResource` is the last focused chat's session.
	 * @param assigned The setting value that the experiment assigns, `undefined` for none.
	 * @param configured The setting value that the user configured, `undefined` for none.
	 */
	async function click(sessionResource: URI | undefined, assigned: boolean | undefined, options: { configured?: boolean; visible?: boolean } = {}) {
		const instantiationService = disposables.add(new TestInstantiationService());
		const commandService = new TestCommandService();
		const telemetryService = new TestExperimentTriggerTelemetryService();
		instantiationService.stub(ICommandService, commandService);
		instantiationService.stub(IConfigurationService, new TestExperimentConfigurationService(
			assigned === undefined ? {} : { [setting]: assigned },
			options.configured === undefined ? {} : { [setting]: options.configured },
		));
		instantiationService.stub(ITelemetryService, telemetryService);
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: sessionResource ? upcastPartial<IChatWidget>({
				location: ChatAgentLocation.Chat,
				viewContext: { viewId: ChatViewId },
				visible: options.visible ?? true,
				viewModel: upcastPartial<IChatViewModel>({ sessionResource }),
			}) : undefined,
		}));

		await instantiationService.invokeFunction(accessor => new OpenWorkspaceInAgentsWindowTitleBarAction().run(accessor));
		return { calls: commandService.calls, triggers: telemetryService.triggers };
	}

	const openWorkspace = [{ commandId: OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID, args: [{ source: AgentsWindowOpenSource.TitleBar }] }];
	const reveal = (sessionResource: URI) => [{ commandId: OpenChatSessionInAgentsWindowAction.ID, args: [{ agentsWindowOpenSource: AgentsWindowOpenSource.TitleBar }, sessionResource] }];
	const triggered = [`config.${setting}`];

	test('reveals the open session in treatment, opens the workspace in control, and triggers in both arms', async () => {
		assert.deepStrictEqual({
			copilotCliTreatment: await click(copilotCliSession, true),
			copilotCliControl: await click(copilotCliSession, false),
			agentHostCopilotTreatment: await click(agentHostCopilotSession, true),
			agentHostCopilotControl: await click(agentHostCopilotSession, false),
			unassigned: await click(copilotCliSession, undefined),
		}, {
			copilotCliTreatment: { calls: reveal(copilotCliSession), triggers: triggered },
			copilotCliControl: { calls: openWorkspace, triggers: triggered },
			agentHostCopilotTreatment: { calls: reveal(agentHostCopilotSession), triggers: triggered },
			agentHostCopilotControl: { calls: openWorkspace, triggers: triggered },
			unassigned: { calls: openWorkspace, triggers: triggered },
		});
	});

	test('opens the workspace without a trigger when no revealable session is open', async () => {
		const notTriggered = { calls: openWorkspace, triggers: [] };
		assert.deepStrictEqual({
			untitledSession: await click(URI.from({ scheme: SessionType.CopilotCLI, path: '/untitled-session' }), true),
			claudeSession: await click(URI.from({ scheme: SessionType.AgentHostClaude, path: '/session' }), true),
			remoteSession: await click(URI.from({ scheme: 'remote-host-copilotcli', path: '/session' }), true),
			localChat: await click(URI.from({ scheme: 'vscode-chat-session', path: '/session' }), true),
			hiddenChat: await click(copilotCliSession, true, { visible: false }),
			noChat: await click(undefined, true),
		}, {
			untitledSession: notTriggered,
			claudeSession: notTriggered,
			remoteSession: notTriggered,
			localChat: notTriggered,
			hiddenChat: notTriggered,
			noChat: notTriggered,
		});
	});

	test('follows a configured setting without a trigger', async () => {
		assert.deepStrictEqual({
			configuredOn: await click(copilotCliSession, false, { configured: true }),
			configuredOff: await click(copilotCliSession, true, { configured: false }),
		}, {
			configuredOn: { calls: reveal(copilotCliSession), triggers: [] },
			configuredOff: { calls: openWorkspace, triggers: [] },
		});
	});

	test('shows the title-bar button also in Agents mode', () => {
		const menu = new OpenWorkspaceInAgentsWindowTitleBarAction().desc.menu;
		assert.ok(menu && !Array.isArray(menu));
		const isShown = (keys: string[]) => {
			const contextKeyService = disposables.add(new MockContextKeyService());
			for (const key of [`config.${ChatConfiguration.AgentEnabled}`, `config.${ChatConfiguration.TitleBarOpenInAgentsWindowEnabled}`, ChatContextKeys.enabled.key, ...keys]) {
				contextKeyService.createKey(key, true);
			}
			return menu.when?.evaluate({ getValue: key => contextKeyService.getContextKeyValue(key) });
		};

		assert.deepStrictEqual({ outsideMode: isShown([]), inMode: isShown([AgentsModeActive.key]) }, { outsideMode: true, inMode: true });
	});

	test('opens the workspace for the chat title session without logging an experiment trigger', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const commandService = new TestCommandService();
		const telemetryService = new TestExperimentTriggerTelemetryService();
		const sessionResource = URI.from({ scheme: 'agent-host-claude', path: '/session' });
		const context = upcastPartial<IChatViewTitleActionContext>({ sessionResource });
		instantiationService.stub(ICommandService, commandService);
		instantiationService.stub(ITelemetryService, telemetryService);

		await instantiationService.invokeFunction(accessor => new OpenWorkspaceInAgentsWindowChatTitleAction().run(accessor, context));

		assert.deepStrictEqual({
			triggers: telemetryService.triggers,
			calls: commandService.calls,
		}, {
			triggers: [],
			calls: [{
				commandId: OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID,
				args: [{ source: AgentsWindowOpenSource.ChatTitleBar, sessionResource }],
			}],
		});
	});
});

suite('Agents window multi-root workspace handoff', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const untitledWorkspacesHome = URI.file('/user-data/Workspaces');

	async function open(action: 'openWorkspace' | 'openAgentsWindow', configuration: URI | undefined, folders: readonly URI[], remoteAuthority?: string) {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority, untitledWorkspacesHome }));
		const workspaceFolders = folders.map((uri, index) => new WorkspaceFolder({ uri, name: uri.path, index }));
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			getWorkspace: () => testIWorkspace({ id: 'workspace', folders: workspaceFolders, configuration }),
			getWorkspaceFolder: () => null,
		}));
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({ activeEditor: undefined }));
		const calls: IOpenAgentsWindowOptions[] = [];
		instantiationService.stub(INativeHostService, upcastPartial<INativeHostService>({ openAgentsWindow: async options => { calls.push(options ?? {}); } }));
		await instantiationService.invokeFunction(accessor => action === 'openWorkspace'
			? new OpenWorkspaceInAgentsWindowAction().run(accessor)
			: new OpenAgentsWindowAction().run(accessor, { source: AgentsWindowOpenSource.KeyboardShortcut }));
		return calls.map(call => ({
			folder: URI.revive(call.folderUri)?.path,
			file: URI.revive(call.workspace?.file)?.path,
			folders: call.workspace?.folders.map(folder => URI.revive(folder).path),
		}));
	}

	test('sends a local multi-root workspace with its file, or its folders alone when untitled', async () => {
		const file = URI.file('/work/app.code-workspace');
		const folders = [URI.file('/work/client'), URI.file('/work/server')];
		const remoteFolders = folders.map(folder => folder.with({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+box' }));
		const results = {
			saved: await open('openWorkspace', file, folders),
			keyboardShortcut: await open('openAgentsWindow', file, folders),
			untitled: await open('openWorkspace', URI.joinPath(untitledWorkspacesHome, '1234/workspace.json'), folders),
			remoteWindow: await open('openWorkspace', file, folders, 'ssh-remote+box'),
			remoteFolders: await open('openWorkspace', file, remoteFolders),
			singleFolder: await open('openWorkspace', undefined, [folders[0]]),
		};
		assert.deepStrictEqual(results, {
			saved: [{ folder: '/work/client', file: '/work/app.code-workspace', folders: ['/work/client', '/work/server'] }],
			keyboardShortcut: [{ folder: '/work/client', file: '/work/app.code-workspace', folders: ['/work/client', '/work/server'] }],
			untitled: [{ folder: '/work/client', file: undefined, folders: ['/work/client', '/work/server'] }],
			remoteWindow: [{ folder: '/work/client', file: undefined, folders: undefined }],
			remoteFolders: [{ folder: '/work/client', file: undefined, folders: undefined }],
			singleFolder: [{ folder: '/work/client', file: undefined, folders: undefined }],
		});
	});
});
