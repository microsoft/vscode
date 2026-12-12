/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { EventType as TouchEventType } from '../../../../../../base/browser/touch.js';
import { Action } from '../../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, derived, observableValue } from '../../../../../../base/common/observable.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import '../../browser/mobile/mobileChatInputConfigPicker.contribution.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService, MenuId, MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { ResolveSessionConfigResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { AgentCustomization, CustomizationType } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ClaudeSessionConfigKey } from '../../../../../../platform/agentHost/common/claudeSessionConfigKeys.js';
import { CodexSessionConfigKey } from '../../../../../../platform/agentHost/common/codexSessionConfigKeys.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IStorageService, InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryData, ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IUpdateService } from '../../../../../../platform/update/common/update.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { createServices } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IChatPetService } from '../../../../../../workbench/contrib/chat/browser/chatPetService.js';
import { IChatWidget, IChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { AgentContextValuePick } from '../../../../../../workbench/contrib/chat/browser/actions/chatContext.js';
import { OpenModePickerAction } from '../../../../../../workbench/contrib/chat/browser/actions/chatExecuteActions.js';
import { ChatInputPart } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ChatConfiguration } from '../../../../../../workbench/contrib/chat/common/constants.js';
import { resetShownWarnings } from '../../../../../../workbench/contrib/chat/common/chatPermissionWarnings.js';
import { ChatPhoneInputPresenterRequest, IChatPhoneInputPresenter, IChatPhoneInputSessionContext, IChatPhoneSessionModelPicker, MobileChatInputCombinedPickerActionItem } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatPhoneInputPresenter.js';
import { whenModelConfigValuesSaved } from '../../../../../../workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerModelConfig.js';
import { IChatMode, IChatModes } from '../../../../../../workbench/contrib/chat/common/chatModes.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, IModelConfigurationAccess } from '../../../../../../workbench/contrib/chat/common/languageModels.js';
import { IWorkbenchLayoutService } from '../../../../../../workbench/services/layout/browser/layoutService.js';
import { IWorkbenchEnvironmentService } from '../../../../../../workbench/services/environment/common/environmentService.js';
import { IPreferencesService } from '../../../../../../workbench/services/preferences/common/preferences.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { TestChatEntitlementService, TestLifecycleService, TestWorkspaceTrustManagementService } from '../../../../../../workbench/test/common/workbenchTestServices.js';
import { NullLanguageModelsService } from '../../../../../../workbench/contrib/chat/test/common/languageModels.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionModelsSnapshot } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { MobileChatPhoneInputPresenterContribution } from '../../browser/mobile/mobileChatPhoneInputPresenter.js';
import { INewChatModelPickerService, NewChatModelPickerService } from '../../../../../../workbench/contrib/sessions/browser/chat/newChatModelPicker.js';
import { ModelPicker, ModelPickerToolbarsContribution } from '../../../../../../workbench/contrib/sessions/browser/chat/modelPicker.js';
import { AgentHostModelRouterStatusService, IAgentHostModelRouterStatusService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostModelRouterStatusService.js';
import { AgentHostModelSourceStatusService, IAgentHostModelSourceStatusService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostModelSourceStatusService.js';
import { MobileChatInputConfigPickerAction, MobileChatInputConfigPickerContribution } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/mobile/mobileChatInputConfigPicker.js';
import { isChatInputPickerResponsiveState } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatInputPickerResponsiveLayout.js';
import { ISessionModelSelection } from '../../../../../../workbench/contrib/sessions/browser/chat/sessionModelSelection.js';
import { createModelSelectionState, normalizeModelPickerOptions } from '../../../../../../workbench/contrib/sessions/browser/chat/sessionModelPickerState.js';
import { IChatSessionsService } from '../../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { MockChatSessionsService } from '../../../../../../workbench/contrib/chat/test/common/mockChatSessionsService.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChat, ISession, ISessionAgentRef, SessionStatus } from '../../../../../../workbench/services/sessions/common/session.js';
import { IFocusedSessionHostService, ISessionHost, SessionHostKind, ISessionHostService } from '../../../../../../workbench/services/sessions/browser/sessionHost.js';
import { stubSessionHosts } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { MobilePermissionPicker } from '../../../../../../workbench/contrib/sessions/providers/copilotChatSessions/browser/mobilePermissionPicker.js';
import { MobileAgentHostModePicker } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/mobile/mobileAgentHostModePicker.js';
import { MobileChatPhoneInputPresenterContribution as FullSessionsPhonePresenterContribution } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/mobile/mobileChatPhoneInputPresenter.js';
import { AgentHostPermissionPickerDelegate } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostPermissionPickerDelegate.js';
import { AgentHostSessionConfigPickerContribution } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostSessionConfigPicker.js';
import { IChatViewFactory } from '../../../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { MobileChatViewFactory } from '../../../../mobile/browser/mobileChatViewFactory.js';
import { mobileNewSessionPresentation } from '../../../../mobile/browser/mobileNewSessionPresentation.js';
import { createNewChatComposerLayout } from '../../../../../../workbench/contrib/sessions/browser/chat/newChatComposerInput.js';
import { createNewSessionControlToolbar } from '../../../../../../workbench/contrib/sessions/browser/chat/newSessionConfigToolbars.js';
import { CopilotPickerActionViewItemContribution } from '../../../../../../workbench/contrib/sessions/providers/copilotChatSessions/browser/copilotSandboxPickers.js';
import { ChatTipContentPart } from '../../../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatTipContentPart.js';
import { IChatTipService } from '../../../../../../workbench/contrib/chat/browser/chatTipService.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import { ILifecycleService } from '../../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import '../../../../../../workbench/contrib/sessions/browser/chat/media/chatWidget.css';
import '../../../../../../workbench/contrib/sessions/browser/chat/media/chatInput.css';
import '../../../../../../workbench/contrib/sessions/browser/chat/media/sharedChatInputComposer.css';
import '../../../../../browser/parts/mobile/mobileChatShell.css';
import '../../../../../browser/mobile/media/mobileWorkbench.css';
import '../../../../../browser/mobile/media/mobileChat.css';

suite('Mobile workbench - MobileChatPhoneInputPresenter', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetShownWarnings());

	function createHarness(modelCount = 2, options: {
		readonly cloud?: boolean;
		readonly approvals?: boolean;
		readonly speed?: boolean;
		readonly confirmPermissions?: boolean;
		readonly customAgents?: boolean;
		readonly customAgentUri?: string;
		readonly customAgentContainer?: 'directory' | 'plugin';
		readonly selectedAgentUri?: string;
		readonly sourceAgentUri?: string;
		readonly mapAgentHostResource?: (uri: URI) => URI;
		readonly sandbox?: boolean;
		readonly worktreeFolders?: boolean;
		readonly unpublishedDraft?: boolean;
		/** The session type the models target, for a peer chat whose agent differs from its session's. */
		readonly modelTarget?: string;
		readonly inputHostKind?: SessionHostKind.Composer | SessionHostKind.AutomationDialog;
	} = {}) {
		const container = dom.append(mainWindow.document.body, dom.$('div.phone-layout'));
		store.add(toDisposable(() => container.remove()));
		const contextKeys = new class extends MockContextKeyService {
			override contextMatchesRules(rules: Parameters<MockContextKeyService['contextMatchesRules']>[0]): boolean {
				return !rules || rules.evaluate({ getValue: key => this.getContextKeyValue(key) });
			}
		}();
		contextKeys.createKey('sessionsIsPhoneLayout', true);
		const models: ILanguageModelChatMetadataAndIdentifier[] = Array.from({ length: modelCount }, (_, index) => ({
			identifier: `copilot:model-${index}`,
			metadata: {
				extension: new ExtensionIdentifier('test.models'),
				id: `model-${index}`,
				name: `Model ${index}`,
				vendor: 'copilot',
				version: '1',
				family: 'test',
				maxInputTokens: 264000,
				maxOutputTokens: 64000,
				isDefaultForLocation: {},
				targetChatSessionType: options.modelTarget,
				configurationSchema: {
					properties: {
						effort: { type: 'string', title: 'Reasoning', group: 'navigation', enum: ['low', 'high'], enumItemLabels: ['Low', 'High'], default: 'low' },
						context: { type: 'number', title: 'Context Window', group: 'tokens', enum: [264000, 1000000], enumItemLabels: ['264K', '1M'], default: 264000 },
					},
				},
			},
		}));
		if (options.speed) {
			models[1] = { ...models[0], identifier: 'copilot:model-0-fast', metadata: { ...models[0].metadata, id: 'model-0-fast', name: 'Model 0 Fast' } };
		}
		const mode = upcastPartial<IChatMode>({ id: 'agent', label: constObservable('Agent'), icon: constObservable(Codicon.copilot) });
		const currentModel = observableValue<ILanguageModelChatMetadataAndIdentifier | undefined>('model', models[0]);
		const writes: { model: string; values: Record<string, unknown> }[] = [];
		const configuration = new Map<string, Record<string, unknown>>();
		const access: IModelConfigurationAccess = {
			getModelConfiguration: model => configuration.get(model),
			getModelConfigurationActions: () => [],
			setModelConfiguration: async (model, values) => {
				writes.push({ model, values });
				configuration.set(model, { ...configuration.get(model), ...values });
			},
		};
		let context: IChatPhoneInputSessionContext = {
			providerId: options.cloud ? 'cloud-draft-creation' : LOCAL_AGENT_HOST_PROVIDER_ID,
			sessionId: 'session-one',
			sessionType: options.sandbox || options.modelTarget ? 'copilotcli' : 'test',
			chatResource: URI.parse('chat:/one'),
			modelId: models[0].identifier,
		};
		const mainChat = upcastPartial<IChat>({
			resource: context.chatResource,
			modelId: derived(reader => currentModel.read(reader)?.identifier),
		});
		const activeChat = observableValue<IChat>('chat', mainChat);
		const selectedAgent = observableValue<{ id: string; kind: string } | undefined>('agent', options.selectedAgentUri ? { id: options.selectedAgentUri, kind: 'agent' } : undefined);
		const inputSession = constObservable(upcastPartial<ISession>({
			providerId: context.providerId,
			sessionId: context.sessionId,
			sessionType: context.sessionType,
			resource: URI.parse('session:/one'),
			mainChat: constObservable(mainChat),
			chats: activeChat.map(chat => chat === mainChat ? [chat] : [mainChat, chat]),
			status: constObservable(SessionStatus.Untitled),
			mode: selectedAgent,
		}));
		const inputSource = { session: inputSession, chat: activeChat };
		const configChanged = store.add(new Emitter<string>());
		let config: ResolveSessionConfigResult | undefined = options.approvals ? {
			schema: {
				type: 'object', properties: {
					mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan', 'autopilot'], enumLabels: ['Interactive', 'Plan', 'Autopilot'], default: 'interactive', sessionMutable: true },
					approvalMode: { type: 'string', title: 'Approvals', enum: ['manual', 'assisted', 'allow-all'], default: 'manual', sessionMutable: true },
					customToggle: { type: 'boolean', title: 'Custom Toggle', default: false, sessionMutable: true },
					customChoice: { type: 'string', title: 'Custom Choice', enum: ['a', 'b'], sessionMutable: true },
					...(options.sandbox ? { [SessionConfigKey.SandboxEnabled]: { type: 'string' as const, title: 'Sandbox', enum: ['on', 'off'], default: 'off', sessionMutable: true } } : {}),
					...(options.worktreeFolders ? { [SessionConfigKey.WorktreeFolders]: { type: 'string' as const, title: 'Worktree Folders', enum: ['primary', 'all'], enumLabels: ['Main Folder', 'All Folders'], default: 'primary', sessionMutable: false } } : {}),
				}
			},
			values: { mode: 'interactive', approvalMode: 'manual', ...(options.worktreeFolders ? { [SessionConfigKey.WorktreeFolders]: 'primary' } : {}) },
		} : undefined;
		const configWrites: { key: string; value: unknown }[] = [];
		const resolving = observableValue('resolving', false);
		const agentWrites: (ISessionAgentRef | undefined)[] = [];
		let configSaveBarrier: DeferredPromise<void> | undefined;
		const configProvider = {
			getSessionConfig: () => config,
			getCreateSessionConfig: () => options.cloud || options.unpublishedDraft ? config?.values : undefined,
			isSessionConfigResolving: () => resolving,
			onDidChangeSessionConfig: configChanged.event,
			setSessionConfigValue: async (id: string, chat: URI, key: string, value: unknown) => {
				assert.strictEqual(id, context.sessionId);
				assert.ok(extUri.isEqual(chat, context.chatResource));
				if (configSaveBarrier) {
					resolving.set(true, undefined);
					try {
						await configSaveBarrier.p;
					} finally {
						resolving.set(false, undefined);
					}
				}
				configWrites.push({ key, value });
				if (config) {
					config = { ...config, values: { ...config.values, [key]: value } };
					configChanged.fire(context.sessionId);
				}
				resolving.set(false, undefined);
			},
		};
		const customAgent: AgentCustomization = {
			type: CustomizationType.Agent, id: 'planner', uri: options.customAgentUri ?? 'file:///agents/planner.agent.md',
			name: 'Planner', description: 'Plan the task',
		};
		const provider = upcastPartial<IAgentHostSessionsProvider>({
			...configProvider,
			usesCombinedNewSessionConfigPicker: !options.cloud,
			id: context.providerId,
			sessionConfig: configProvider,
			getModelsSnapshot: () => upcastPartial<ISessionModelsSnapshot>({ models }),
			getModelPickerOptions: () => ({ showAutoModel: true, useGroupedModelPicker: false, showFeatured: false, showUnavailableFeatured: false, showManageModelsAction: false }),
			getAutomationModelConfiguration: () => assert.fail('A live picker must not use automation configuration'),
			getSessions: () => options.unpublishedDraft ? [] : [inputSession.get()],
			getCustomAgents: () => [customAgent],
			getCustomizations: () => options.customAgentContainer === 'plugin'
				? [{ type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///agents', name: 'Plugin', clientId: 'foreign', children: [customAgent] }]
				: options.customAgentContainer === 'directory'
					? [{ type: CustomizationType.Directory, id: 'agents', uri: 'file:///agents', name: 'Agents', contents: CustomizationType.Agent, enabled: true, writable: true, children: [customAgent] }]
					: [],
			mapAgentHostResource: uri => options.mapAgentHostResource?.(uri) ?? uri,
			resolveCustomAgent: (_id, uri) => uri === options.sourceAgentUri ? customAgent : undefined,
			setAgent: options.customAgents ? (_sessionId, agent) => {
				agentWrites.push(agent);
				selectedAgent.set(agent && { id: agent.uri, kind: 'agent' }, undefined);
			} : undefined,
		});
		let policyRestricted = false;
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const value = super.inspect<T>(key);
				return { ...value, policyValue: policyRestricted && key === ChatConfiguration.GlobalAutoApprove ? value.value : undefined };
			}
		}({ [ChatConfiguration.GlobalAutoApprove]: false });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const dialogService = new TestDialogService(undefined, { result: options.confirmPermissions ?? true });
		const errors: unknown[] = [];
		const newChatModelPicker = new NewChatModelPickerService();
		const entitlementService = new TestChatEntitlementService();
		entitlementService.entitlement = ChatEntitlement.Pro;
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatPhoneInputPresenter)?.[1];
		assert.ok(descriptor);
		const instantiationService = createServices(store.add(new DisposableStore()), [
			[IChatPhoneInputPresenter, descriptor.ctor],
			[IChatViewFactory, new MobileChatViewFactory()],
			[IContextKeyService, contextKeys],
			[ICommandService, upcastPartial<ICommandService>({})],
			[IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({ mainContainer: container })],
			[ISessionsService, upcastPartial<ISessionsService>({ slotPanes: constObservable([]) })],
			[ISessionHostService, upcastPartial<ISessionHostService>({ hosts: constObservable([]) })],
			[ISessionsManagementService, upcastPartial<ISessionsManagementService>({
				getSessionForChatResource: resource => {
					for (const session of provider.getSessions()) {
						const chat = session.chats.get().find(chat => extUri.isEqual(resource, chat.resource));
						if (chat) {
							return { session, chat };
						}
					}
					return undefined;
				},
			})],
			[ILifecycleService, store.add(new TestLifecycleService())],
			[IManagedSettingsService, upcastPartial<IManagedSettingsService>({ onDidChangeManagedSettings: Event.None, getManagedSettings: () => ({}) })],
			[IAgentHostService, upcastPartial<IAgentHostService>({})],
			[IAgentHostModelRouterStatusService, AgentHostModelRouterStatusService],
			[IAgentHostModelSourceStatusService, AgentHostModelSourceStatusService],
			[ISessionsProvidersService, SessionsProvidersService],
			[IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri })],
			[IChatPetService, upcastPartial<IChatPetService>({})],
			[ILanguageModelsService, new class extends NullLanguageModelsService {
				override getLanguageModelIds() { return models.map(model => model.identifier); }
				override async setModelConfiguration() { assert.fail('The session-scoped model configuration must be used'); }
			}()],
			[IConfigurationService, configurationService],
			[IDialogService, dialogService],
			[IStorageService, store.add(new InMemoryStorageService())],
			[IActionWidgetService, upcastPartial<IActionWidgetService>({ isVisible: false, hide: () => { } })],
			[IHoverService, upcastPartial<IHoverService>({ setupDelayedHover: () => Disposable.None })],
			[ITelemetryService, NullTelemetryService],
			[IOpenerService, upcastPartial<IOpenerService>({ open: async () => true })],
			[IAgentHostEnablementService, upcastPartial<IAgentHostEnablementService>({
				managedSandboxEnforced: constObservable(false), managedSandboxAllowsBypass: constObservable(false),
			})],
			[IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({})],
			[INotificationService, upcastPartial<INotificationService>({ error: error => errors.push(error) })],
			[IChatWidgetService, upcastPartial<IChatWidgetService>({ getWidgetBySessionResource: () => undefined })],
			[IKeybindingService, new MockKeybindingService()],
			[IProductService, upcastPartial<IProductService>({ version: '1.142.0', quality: 'dev' })],
			[IDefaultAccountService, upcastPartial<IDefaultAccountService>({})],
			[IUpdateService, upcastPartial<IUpdateService>({})],
			[IWorkspaceTrustManagementService, store.add(new TestWorkspaceTrustManagementService())],
			[IWorkspaceTrustRequestService, upcastPartial<IWorkspaceTrustRequestService>({})],
			[IChatEntitlementService, entitlementService],
			[IPreferencesService, upcastPartial<IPreferencesService>({})],
			[IChatSessionsService, (() => {
				const chatSessions = new MockChatSessionsService();
				chatSessions.setContributions([{ type: 'agent-host-acp-CANARY', name: 'acp', displayName: 'ACP', description: '', agentHostProviderId: 'acp-CANARY' }]);
				return chatSessions;
			})()],
			[IActionViewItemService, getSingletonServiceDescriptors().find(([id]) => id === IActionViewItemService)![1].ctor],
			[ISessionModelSelection, upcastPartial<ISessionModelSelection>({
				state: derived(reader => createModelSelectionState(models, normalizeModelPickerOptions(undefined), currentModel.read(reader), undefined)),
				modelConfiguration: access,
				selectModel: identifier => {
					const model = models.find(model => model.identifier === identifier);
					if (!model) {
						return false;
					}
					currentModel.set(model, undefined);
					context = { ...context, modelId: model.identifier };
					return true;
				},
			})],
		]);
		const { mainHost, sessionHostService } = stubSessionHosts(instantiationService, store);
		const inputHost = upcastPartial<ISessionHost>({
			...inputSource,
			id: 'input-host',
			kind: options.inputHostKind ?? SessionHostKind.Composer,
			parent: mainHost,
		});
		const inputHostRegistration = store.add(sessionHostService.registerHost(inputHost));
		instantiationService.stub(ISessionHost, inputHost);
		store.add(instantiationService.get(ISessionsProvidersService).registerProvider(provider));
		const presenter = instantiationService.get(IChatPhoneInputPresenter);
		const enabledBefore = presenter.enabled.get();
		const contribution = store.add(instantiationService.createInstance(MobileChatPhoneInputPresenterContribution));
		const delegates: ChatPhoneInputPresenterRequest = {
			kind: 'delegates',
			modeDelegate: {
				currentMode: constObservable(mode),
				currentChatModes: constObservable(upcastPartial<IChatModes>({ builtin: [mode], custom: [] })),
				sessionResource: () => undefined,
			},
			modelDelegate: {
				currentModel,
				getModels: () => models,
				setModel: model => {
					currentModel.set(model, undefined);
					context = { ...context, modelId: model.identifier };
				},
				getPresentationOptions: () => ({ showFeatured: false, showAutoModel: true, showModelIcon: false, useGroupedModelPicker: false, showUnavailableFeatured: false, showManageModelsAction: false }),
				modelConfiguration: access,
			},
		};
		const session: ChatPhoneInputPresenterRequest = {
			kind: 'session',
			getSessionContext: () => context,
			modelDelegate: delegates.modelDelegate,
			selectModel: identifier => {
				context = { ...context, modelId: identifier };
				return true;
			},
		};
		const currentSheet = () => container.querySelector<HTMLElement>('.mobile-picker-sheet:not(.closing)');
		const row = (label: string) => {
			const result = Array.from(currentSheet()?.querySelectorAll<HTMLButtonElement>('.mobile-picker-sheet-item') ?? [])
				.find(item => item.querySelector('.mobile-picker-sheet-label')?.textContent === label);
			assert.ok(result, `Missing sheet row: ${label}`);
			return result;
		};
		const open = (request: ChatPhoneInputPresenterRequest) => {
			const closed = presenter.showCombinedModeAndModelSheet(container, request);
			store.add(toDisposable(() => currentSheet()?.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click()));
			return closed;
		};
		const close = () => currentSheet()?.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click();
		return {
			container, presenter, contribution, enabledBefore, delegates, session, open, close, currentSheet, row, writes, access, currentModel,
			switchChat: () => {
				context = { ...context, chatResource: URI.parse('chat:/two') };
				activeChat.set(upcastPartial<IChat>({ resource: context.chatResource, modelId: derived(reader => currentModel.read(reader)?.identifier) }), undefined);
			},
			configWrites, errors, dialogService, configurationService, newChatModelPicker, instantiationService,
			inputSession, inputSource,
			unregisterInputHost: () => inputHostRegistration.dispose(),
			models, resolving, agentWrites,
			holdConfigSave: (barrier: DeferredPromise<void> | undefined) => { configSaveBarrier = barrier; },
			updateConfig: (next: ResolveSessionConfigResult) => { config = next; configChanged.fire(context.sessionId); },
			restrictPermissions: () => { policyRestricted = true; },
			waitForSelection: async () => {
				const busy = currentSheet()?.querySelector('[aria-busy="true"]');
				if (busy) {
					await new Promise<void>(resolve => {
						const observer = new mainWindow.MutationObserver(() => {
							if (busy.getAttribute('aria-busy') !== 'true') {
								observer.disconnect();
								resolve();
							}
						});
						store.add(toDisposable(() => observer.disconnect()));
						observer.observe(busy, { attributes: true, attributeFilter: ['aria-busy'] });
					});
				}
				assert.ok(!currentSheet()?.querySelector('[aria-busy="true"]'));
			},
		};
	}

	for (const provider of ['claude', 'codex'] as const) {
		for (const running of [false, true]) {
			test(`${provider} ${running ? 'running' : 'draft'} approvals pill uses the same sheet and advertised values`, async () => {
				const harness = createHarness();
				const key = provider === 'claude' ? ClaudeSessionConfigKey.PermissionMode : CodexSessionConfigKey.PermissionsPreset;
				const value = provider === 'claude' ? 'acceptEdits' : 'auto-review';
				harness.updateConfig({
					schema: { type: 'object', properties: { [key]: { type: 'string', title: 'Approvals', enum: ['default', value], enumLabels: ['Manual', 'Selected permissions'], default: 'default', sessionMutable: true } } },
					values: { [key]: 'default' },
				});
				const { instantiationService } = harness;
				store.add(instantiationService.createInstance(AgentHostSessionConfigPickerContribution));
				const actionId = `sessions.agentHost.${running ? 'running' : 'new'}Session${provider === 'claude' ? 'PermissionMode' : 'CodexApprovals'}Picker`;
				const factory = instantiationService.get(IActionViewItemService).lookUp(running ? MenuId.ChatInputSecondary : Menus.NewSessionControl, actionId)!;
				const action = instantiationService.createInstance(MenuItemAction, { id: actionId, title: 'Approvals' }, undefined, undefined, undefined, undefined);
				const picker = store.add(factory(action, {}, instantiationService, mainWindow.vscodeWindowId)!);
				const host = dom.append(harness.container, dom.$('div'));
				picker.render(host);
				host.querySelector<HTMLElement>('.action-label')!.click();
				const title = harness.currentSheet()?.querySelector('.mobile-picker-sheet-title')?.textContent;
				harness.row('Selected permissions').click();
				await harness.waitForSelection();
				harness.close();
				await timeout(300);
				assert.deepStrictEqual({ title, writes: harness.configWrites }, { title: 'Configure Session', writes: [{ key, value }] });
			});
		}
	}

	for (const fullSessions of [false, true]) {
		test(`a stale native mode row cannot write to a replaced catalog or another chat (full=${fullSessions})`, async () => {
			const h = createHarness(2, { unpublishedDraft: true });
			if (fullSessions) {
				h.instantiationService.stub(IFocusedSessionHostService, { focusedHost: constObservable(h.instantiationService.get(ISessionHost)) });
				store.add(h.instantiationService.createInstance(FullSessionsPhonePresenterContribution));
			}
			const publish = (key: string, readOnly = false) => h.updateConfig({
				schema: {
					type: 'object', properties: {
						[key]: { type: 'string', title: 'Mode', enum: ['interactive', 'autopilot'], enumLabels: ['Read', 'Edit'], readOnly },
					}
				}, values: { [key]: 'interactive' },
			});
			for (const change of ['key', 'withdraw', 'readOnly', 'chat']) {
				publish(SessionConfigKey.AcpMode);
				const closed = h.open(h.session);
				const stale = h.row('Edit');
				assert.ok(!stale.disabled);
				assert.ok(!stale.querySelector('.codicon-rocket'), 'a native autopilot ID has no semantic icon');
				if (change === 'key') {
					publish(SessionConfigKey.Mode);
				} else if (change === 'withdraw') {
					h.updateConfig({ schema: { type: 'object', properties: {} }, values: {} });
				} else if (change === 'readOnly') {
					publish(SessionConfigKey.AcpMode, true);
				} else {
					h.switchChat();
				}
				stale.click();
				await h.waitForSelection();
				h.close();
				await closed;
				assert.deepStrictEqual(h.configWrites, [], change);
			}
		});
		for (const native of [false, true]) {
			test(`registered phone draft toolbar applies advertised modes privately (full=${fullSessions}, native=${native})`, async () => {
				const h = createHarness(2, { unpublishedDraft: true });
				const { instantiationService } = h;
				if (native) {
					h.models.length = 0; // A mode-only catalog must still make the combined toolbar button available.
				}
				const events: unknown[] = [];
				instantiationService.stub(ITelemetryService, {
					publicLog2: (_name: string, data?: ITelemetryData) => {
						if (data?.name === 'NewChatMobileChatInputConfigPicker.mode') {
							events.push(data);
						}
					}
				});
				instantiationService.stub(INewChatModelPickerService, h.newChatModelPicker);
				instantiationService.stub(IFocusedSessionHostService, { focusedHost: constObservable(instantiationService.get(ISessionHost)) });
				if (fullSessions) {
					store.add(instantiationService.createInstance(FullSessionsPhonePresenterContribution));
				}
				store.add(instantiationService.createInstance(MobileChatInputConfigPickerContribution));
				instantiationService.get(IContextKeyService).createKey('chatIsEnabled', true);
				instantiationService.set(IMenuService, store.add(instantiationService.createInstance(MenuService)));
				instantiationService.stub(IContextMenuService, {});
				const key = native ? SessionConfigKey.AcpMode : SessionConfigKey.Mode;
				const values = native ? ['read-v1', 'edit-v2'] : ['interactive', 'plan'];
				h.updateConfig({
					schema: {
						type: 'object', properties: {
							[key]: { type: 'string', title: 'Mode', enum: values, enumLabels: ['Private review', 'Edit files'], chatMutable: true, sessionMutable: true },
						}
					}, values: { [key]: values[0] }
				});
				const toolbar = dom.append(h.container, dom.$('div'));
				store.add(instantiationService.createInstance(MenuWorkbenchToolBar, toolbar, Menus.NewSessionChatInputToolbar, {}));
				const triggers = toolbar.querySelectorAll<HTMLElement>('.sessions-chat-picker-slot-mobile-config > .action-label');
				assert.strictEqual(triggers.length, 1);
				triggers[0].click();
				try {
					if (fullSessions && !native) {
						h.row('Model 1').click();
						await h.waitForSelection();
					}
					if (native) {
						h.resolving.set(true, undefined);
						assert.strictEqual(h.row('Edit files').disabled, true);
						h.resolving.set(false, undefined);
						assert.strictEqual(h.row('Edit files').disabled, false);
						const barrier = new DeferredPromise<void>();
						h.holdConfigSave(barrier);
						h.row('Edit files').click();
						assert.strictEqual(h.row('Edit files').disabled, true);
						await barrier.error(new Error('Refused mode'));
						await h.waitForSelection();
						assert.strictEqual(h.row('Private review').getAttribute('aria-current'), 'true');
						assert.match(String(h.errors.at(-1)), /Refused mode/);
						assert.deepStrictEqual(h.configWrites, []);
						h.holdConfigSave(undefined);
					}
					h.row('Edit files').click();
					await h.waitForSelection();
					if (fullSessions && !native) {
						assert.strictEqual(h.row('Model 1').getAttribute('aria-current'), 'true');
					}
				} finally {
					h.close();
					await timeout(300);
				}
				assert.deepStrictEqual(h.configWrites, [{ key, value: values[1] }]);
				triggers[0].click();
				try {
					assert.strictEqual(h.row('Edit files').getAttribute('aria-current'), 'true');
				} finally {
					h.close();
					await timeout(300);
				}
				assert.deepStrictEqual(JSON.parse(JSON.stringify(events)), [true, false].map(selectionChanged => ({
					id: 'NewChatMobileChatInputConfigPicker', name: 'NewChatMobileChatInputConfigPicker.mode', selectionChanged,
				})));
			});
		}
	}

	for (const { modelTarget, redacted } of [{ modelTarget: undefined, redacted: false }, { modelTarget: 'agent-host-acp-CANARY', redacted: true }]) {
		test(`the phone model report ${redacted ? 'omits' : 'keeps'} the ids and names of a model that targets ${modelTarget ?? 'a built-in agent'}`, async () => {
			const h = createHarness(2, { modelTarget });
			const events: ITelemetryData[] = [];
			h.instantiationService.stub(ITelemetryService, { publicLog2: (_name: string, data?: ITelemetryData) => { if (data?.name === 'NewChatMobileChatInputConfigPicker.model') { events.push(data); } } });
			h.instantiationService.stub(INewChatModelPickerService, h.newChatModelPicker);
			h.instantiationService.stub(IFocusedSessionHostService, { focusedHost: constObservable(h.instantiationService.get(ISessionHost)) });
			store.add(h.instantiationService.createInstance(FullSessionsPhonePresenterContribution));
			store.add(h.instantiationService.createInstance(MobileChatInputConfigPickerContribution));
			h.updateConfig({ schema: { type: 'object', properties: { mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan'], default: 'interactive', chatMutable: true, sessionMutable: true } } }, values: { mode: 'interactive' } });
			const factory = h.instantiationService.get(IActionViewItemService).lookUp(Menus.NewSessionChatInputToolbar, new MobileChatInputConfigPickerAction().desc.id)!;
			const action = h.instantiationService.createInstance(MenuItemAction, { id: new MobileChatInputConfigPickerAction().desc.id, title: 'Model' }, undefined, undefined, undefined, undefined);
			const item = store.add(factory(action, {}, h.instantiationService, mainWindow.vscodeWindowId)!);
			item.render(dom.append(h.container, dom.$('div')));
			h.container.querySelector<HTMLElement>('.sessions-chat-picker-slot-mobile-config > .action-label')!.click();
			h.row('Model 1').click();
			await h.waitForSelection();
			h.close();
			await timeout(300);
			assert.deepStrictEqual(events.map(event => ({ optionIdAfter: event.optionIdAfter, optionLabelAfter: event.optionLabelAfter })), [
				redacted ? { optionIdAfter: undefined, optionLabelAfter: undefined } : { optionIdAfter: 'copilot:model-1', optionLabelAfter: 'Model 1' },
			]);
		});
	}

	for (const cloud of [false, true]) {
		test(`${cloud ? 'Cloud fallback' : 'Agent Host'} new-chat model stays readable at phone toolbar widths`, () => {
			const { container, instantiationService, newChatModelPicker, currentModel, models } = createHarness(2, { cloud, approvals: true });
			instantiationService.stub(INewChatModelPickerService, newChatModelPicker);
			instantiationService.stub(IFocusedSessionHostService, { focusedHost: constObservable(instantiationService.get(ISessionHost)) });
			store.add(instantiationService.createInstance(ModelPickerToolbarsContribution));
			store.add(instantiationService.createInstance(MobileChatInputConfigPickerContribution));
			const id = cloud ? 'sessions.modelPicker' : new MobileChatInputConfigPickerAction().desc.id;
			const factory = instantiationService.get(IActionViewItemService).lookUp(Menus.NewSessionChatInputToolbar, id)!;
			const action = instantiationService.createInstance(MenuItemAction, { id, title: 'Model' }, undefined, undefined, undefined, undefined);
			const picker = store.add(factory(action, {}, instantiationService, mainWindow.vscodeWindowId)!);
			container.classList.add('monaco-workbench', 'agent-sessions-workbench', 'mobile-workbench');
			container.style.setProperty('--vscode-cornerRadius-circle', '9999px');
			container.style.setProperty('--vscode-spacing-size120', '12px');
			const composer = dom.append(container, dom.$('.sessions-shared-chat-input'));
			const toolbar = dom.append(dom.append(composer, dom.$('.interactive-session')), dom.$('.chat-input-toolbars'));
			const primary = dom.append(toolbar, dom.$('.monaco-toolbar.responsive.responsive-last.chat-input-toolbar'));
			const actions = dom.append(dom.append(primary, dom.$('.monaco-action-bar')), dom.$('ul.actions-container'));
			dom.append(dom.append(actions, dom.$('li.action-item.menu-entry')), dom.$('a.action-label.codicon.codicon-add-compact'));
			const item = dom.append(actions, dom.$('li.action-item'));
			picker.render(item);
			const execute = dom.append(toolbar, dom.$('.chat-execute-toolbar'));
			// Reserve the voice pair, Send and the composer's horizontal insets.
			execute.style.flex = '0 0 188px';
			models[1] = { ...models[1], metadata: { ...models[1].metadata, name: 'Selected model with a long display name' } };
			currentModel.set(models[1], undefined);

			for (const width of [320, 390, 320]) {
				container.style.width = `${width}px`;
				if (isChatInputPickerResponsiveState(picker)) {
					picker.setCompact(width === 320);
				}
				const trigger = item.querySelector<HTMLElement>('.model-picker-name, .sessions-chat-picker-slot-mobile-config > .action-label')!;
				const label = trigger.querySelector<HTMLElement>('.chat-input-picker-label');
				const chevron = trigger.querySelector<HTMLElement>('.codicon-chevron-down');
				const bounds = trigger.getBoundingClientRect();
				assert.deepStrictEqual({
					label: label?.textContent,
					readable: (label?.getBoundingClientRect().width ?? 0) > 24,
					glyphs: Array.from(trigger.querySelectorAll('.codicon'), icon => icon.classList.contains('codicon-chevron-down')),
					chevronInside: !!chevron && chevron.getBoundingClientRect().right <= bounds.right,
					rounded: parseFloat(mainWindow.getComputedStyle(trigger).borderRadius) >= bounds.height / 2,
					height: bounds.height,
					fits: bounds.right <= execute.getBoundingClientRect().left,
				}, { label: currentModel.get()!.metadata.name, readable: true, glyphs: [true], chevronInside: true, rounded: true, height: 36, fits: true }, `${width}px`);
			}
		});
	}

	test('closing a command-opened model sheet returns to a button that Enter and Space can reopen', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { container, instantiationService, newChatModelPicker, currentSheet, close } = createHarness(2, { cloud: true });
			instantiationService.stub(INewChatModelPickerService, newChatModelPicker);
			const modelPicker = store.add(instantiationService.createInstance(ModelPicker, constObservable(false)));
			modelPicker.render(dom.append(container, dom.$('div')));
			const button = container.querySelector<HTMLElement>('.model-picker-name')!;
			newChatModelPicker.openModelPicker();

			const reopened = [];
			for (const [key, keyCode] of [['Enter', 13], [' ', 32]] as const) {
				close();
				await timeout(500);
				const focused = mainWindow.document.activeElement;
				focused?.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
				reopened.push({ focused: focused === button, title: currentSheet()?.querySelector('.mobile-picker-sheet-title')?.textContent });
			}
			close();
			await timeout(500);
			assert.deepStrictEqual(reopened, [{ focused: true, title: 'Configure Session' }, { focused: true, title: 'Configure Session' }]);
		});
	});

	test('Cloud mode and permissions stay docked and tappable with or without a tip', () => {
		const { container, instantiationService } = createHarness(2, { cloud: true, approvals: true });
		container.classList.add('monaco-workbench', 'agent-sessions-workbench', 'mobile-workbench');
		container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 500px; --vscode-spacing-size200: 20px;';
		const widget = dom.append(container, dom.$('.new-chat-widget-container.revealed'));
		const content = dom.append(widget, dom.$('.new-chat-widget-content'));
		store.add(mobileNewSessionPresentation.create(false, instantiationService)).render(widget, content);
		dom.append(content, dom.$('.new-session-workspace-picker-container'));
		const notices = dom.$('.new-session-below-input-surfaces.chat-input-surface-stack');
		const { controls, input } = createNewChatComposerLayout(content, !!mobileNewSessionPresentation.separateSessionControls, notices);
		input.style.animation = 'none';
		dom.append(input, dom.$('textarea'));
		const toolbar = dom.append(dom.append(controls, dom.$('.new-chat-secondary-controls-container')), dom.$('.new-chat-session-controls'));
		store.add(instantiationService.createInstance(CopilotPickerActionViewItemContribution));
		const actions = ['sessions.sandbox.modePicker', 'sessions.sandbox.approvalPicker'].map(id =>
			instantiationService.createInstance(MenuItemAction, { id, title: id }, undefined, undefined, undefined, undefined));
		instantiationService.stub(IMenuService, {
			createMenu: id => ({ onDidChange: Event.None, dispose() { }, getActions: () => id === Menus.NewSessionControl ? [['navigation', actions]] : [] }),
		});
		instantiationService.stub(IContextMenuService, {});
		store.add(createNewSessionControlToolbar(toolbar, instantiationService));
		const buttons = Array.from(toolbar.querySelectorAll<HTMLElement>('.sessions-chat-picker-slot > .action-label'));
		assert.deepStrictEqual(buttons.map(button => button.textContent), ['Interactive', 'Manual permissions']);

		function checkControls() {
			for (const button of buttons) {
				const bounds = button.getBoundingClientRect();
				const x = bounds.left + bounds.width / 2;
				const y = bounds.top + bounds.height / 2;
				const gap = input.getBoundingClientRect().top - bounds.bottom;
				assert.ok(Math.abs(gap - 8) <= 1, `${button.textContent}: ${gap}px gap to the prompt`);
				assert.ok(bounds.width >= 44, `${button.textContent}: ${bounds.width}px wide`);
				for (const [hitX, hitY] of [[bounds.left + 1, y], [bounds.right - 1, y], [x, y - 21.5], [x, y + 21.5]]) {
					assert.ok(button.contains(container.ownerDocument.elementFromPoint(hitX, hitY)), `${button.textContent}: missed (${hitX}, ${hitY})`);
				}
			}
		}

		checkControls();
		instantiationService.stub(IChatTipService, {
			hasMultipleTips: () => false, onDidDismissTip: Event.None, onDidNavigateTip: Event.None, onDidHideTip: Event.None, onDidDisableTips: Event.None,
		});
		const tip = store.add(instantiationService.createInstance(ChatTipContentPart,
			{ id: 'test', content: new MarkdownString('**Tip:** [Learn more](https://code.visualstudio.com/docs)') }, { render: renderMarkdown }));
		notices.appendChild(tip.domNode);
		assert.deepStrictEqual([notices.nextElementSibling === controls, controls.nextElementSibling === input], [true, true]);
		const tipBounds = tip.domNode.getBoundingClientRect();
		assert.ok(tipBounds.height > 0 && tipBounds.bottom <= controls.getBoundingClientRect().top);
		checkControls();
	});

	for (const control of ['model name', 'overflow model', 'mode', 'permissions', 'running permissions'] as const) {
		test(`${control} pill opens Configure Session rather than a desktop popup`, async () => {
			await runWithFakedTimers({ useFakeTimers: true }, async () => {
				const harness = createHarness(2, { cloud: control !== 'running permissions', approvals: true });
				const { instantiationService } = harness;
				instantiationService.stub(INewChatModelPickerService, harness.newChatModelPicker);
				const toolbar = dom.append(harness.container, dom.$('div'));
				const modelPicker = store.add(instantiationService.createInstance(ModelPicker, constObservable(false)));
				modelPicker.render(dom.append(toolbar, dom.$('div')));
				let trigger: HTMLElement;
				if (control === 'overflow model') {
					trigger = dom.append(toolbar, dom.$('button'));
					modelPicker.show(trigger);
				} else if (control === 'model name') {
					trigger = toolbar.querySelector<HTMLElement>('.model-picker-name')!;
					trigger.dispatchEvent(new mainWindow.Event(TouchEventType.Tap, { bubbles: true }));
					trigger.dispatchEvent(new mainWindow.MouseEvent('mousedown', { button: 0, bubbles: true }));
				} else if (control === 'mode') {
					const picker = store.add(instantiationService.createInstance(MobileAgentHostModePicker, harness.inputSource));
					trigger = picker.render(dom.append(toolbar, dom.$('div')));
					trigger.click();
				} else if (control === 'permissions') {
					const delegate = store.add(instantiationService.createInstance(AgentHostPermissionPickerDelegate, harness.inputSource));
					const picker = store.add(instantiationService.createInstance(MobilePermissionPicker, delegate));
					const host = dom.append(toolbar, dom.$('div'));
					picker.render(host);
					trigger = host.querySelector<HTMLElement>('.action-label')!;
					trigger.click();
					trigger.dispatchEvent(new mainWindow.Event(TouchEventType.Tap, { bubbles: true }));
				} else {
					store.add(instantiationService.createInstance(AgentHostSessionConfigPickerContribution));
					const actionId = 'sessions.agentHost.runningSessionConfigPicker';
					const factory = instantiationService.get(IActionViewItemService).lookUp(MenuId.ChatInputSecondary, actionId)!;
					assert.ok(factory);
					const action = instantiationService.createInstance(MenuItemAction, { id: actionId, title: 'Approvals' }, undefined, undefined, undefined, undefined);
					const picker = store.add(factory(action, {}, instantiationService, mainWindow.vscodeWindowId)!);
					const host = dom.append(toolbar, dom.$('div'));
					picker.render(host);
					trigger = host.querySelector<HTMLElement>('.action-label')!;
					trigger.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
				}
				const state = {
					title: harness.currentSheet()?.querySelector('.mobile-picker-sheet-title')?.textContent,
					sheets: harness.container.querySelectorAll('.mobile-picker-sheet:not(.closing)').length,
					desktop: harness.container.querySelectorAll('.context-view, .quick-input-widget, .model-picker-tabbed-widget').length,
					sections: Array.from(harness.currentSheet()?.querySelectorAll('.mobile-picker-sheet-section-title') ?? [], element => element.textContent),
				};
				harness.close();
				await timeout(500);
				assert.deepStrictEqual({ ...state, focused: mainWindow.document.activeElement === trigger }, {
					title: 'Configure Session', sheets: 1, desktop: 0,
					sections: ['Agent Mode', 'Model', 'Reasoning', 'Context Window', 'Approvals'],
					focused: true,
				});
			});
		});
	}

	test('native mode choices stay disabled while resolving even with the unified phone presenter', () => {
		const harness = createHarness();
		const picker = store.add(harness.instantiationService.createInstance(MobileAgentHostModePicker, harness.inputSource));
		harness.updateConfig({
			schema: {
				type: 'object', properties: {
					[SessionConfigKey.AcpMode]: { type: 'string', title: 'Mode', enum: ['inspect', 'edit'], enumLabels: ['Inspect', 'Edit'], sessionMutable: true },
				}
			},
			values: { [SessionConfigKey.AcpMode]: 'inspect' },
		});
		let openedNativePicker = false;
		picker.setPickerPresenter(async () => { openedNativePicker = true; });
		harness.resolving.set(true, undefined);
		const trigger = picker.render(dom.append(harness.container, dom.$('div')));
		assert.strictEqual(trigger.textContent, 'Inspect');
		assert.strictEqual(trigger.ariaDisabled, 'true');
		assert.strictEqual(picker.showPicker(trigger), false);
		assert.strictEqual(openedNativePicker, false);

		harness.resolving.set(false, undefined);
		assert.strictEqual(trigger.ariaDisabled, 'false');
		assert.strictEqual(picker.showPicker(trigger), true);
		assert.strictEqual(openedNativePicker, true);
		assert.ok(!harness.currentSheet());
	});

	for (const control of ['mode', 'permissions'] as const) {
		function renderChip(harness: ReturnType<typeof createHarness>) {
			const host = dom.append(harness.container, dom.$('div'));
			store.add(control === 'mode'
				? harness.instantiationService.createInstance(MobileAgentHostModePicker, harness.inputSource)
				: harness.instantiationService.createInstance(MobilePermissionPicker, store.add(harness.instantiationService.createInstance(AgentHostPermissionPickerDelegate, harness.inputSource)))
			).render(host);
			return host.querySelector<HTMLElement>('.action-label')!;
		}

		test(`${control} pill opens Configure Session while settings load and enables them once they arrive`, async () => {
			await runWithFakedTimers({ useFakeTimers: true }, async () => {
				const harness = createHarness(2, { approvals: true });
				harness.resolving.set(true, undefined);
				const trigger = renderChip(harness);
				const readSheet = () => ({
					loading: !!harness.currentSheet()?.querySelector('.mobile-picker-sheet-item[aria-disabled="true"] .codicon-loading'),
					disabled: ['Plan', 'Allow all'].map(label => harness.row(label).disabled),
				});
				const chip = { ariaDisabled: trigger.ariaDisabled, pointerEvents: mainWindow.getComputedStyle(trigger).pointerEvents };
				trigger.dispatchEvent(new mainWindow.Event(TouchEventType.Tap, { bubbles: true }));
				const openedByTap = !!harness.currentSheet();
				harness.close();
				await timeout(500);
				trigger.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
				const whileLoading = readSheet();
				harness.row('Plan').click();
				harness.row('Allow all').click();
				harness.resolving.set(false, undefined);
				const loaded = readSheet();
				harness.close();
				await timeout(500);
				assert.deepStrictEqual({ chip, openedByTap, whileLoading, loaded, writes: harness.configWrites }, {
					chip: { ariaDisabled: 'false', pointerEvents: 'auto' }, openedByTap: true,
					whileLoading: { loading: true, disabled: [true, true] },
					loaded: { loading: false, disabled: [false, false] }, writes: [],
				});
			});
		});

		test(`the full Sessions phone ${control} picker stays disabled until settings arrive`, async () => {
			await runWithFakedTimers({ useFakeTimers: true }, async () => {
				const harness = createHarness(2, { approvals: true });
				harness.resolving.set(true, undefined);
				const trigger = renderChip(harness);
				const state = () => ({ ariaDisabled: trigger.ariaDisabled, pointerEvents: mainWindow.getComputedStyle(trigger).pointerEvents, open: !!harness.currentSheet() });
				const unified = state();
				harness.instantiationService.stub(IFocusedSessionHostService, { focusedHost: constObservable(harness.instantiationService.get(ISessionHost)) });
				store.add(harness.instantiationService.createInstance(FullSessionsPhonePresenterContribution));
				const pressEnter = () => trigger.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
				trigger.click();
				pressEnter();
				const whileLoading = state();

				harness.resolving.set(false, undefined);
				pressEnter();
				const loaded = state();
				if (control === 'mode') {
					harness.row('Plan').click();
				}
				harness.close();
				await timeout(500);
				assert.deepStrictEqual({ unified, whileLoading, loaded, writes: harness.configWrites }, {
					unified: { ariaDisabled: 'false', pointerEvents: 'auto', open: false },
					whileLoading: { ariaDisabled: 'true', pointerEvents: 'none', open: false },
					loaded: { ariaDisabled: 'false', pointerEvents: 'auto', open: true },
					writes: control === 'mode' ? [{ key: 'mode', value: 'plan' }] : [],
				});
			});
		});
	}

	test('finds the originating input by provider, session and chat, and removes disposed registrations', () => {
		const { presenter } = createHarness();
		const context = { providerId: 'host-one', sessionId: 'opaque-session', sessionType: 'copilot', chatResource: URI.parse('ahp-session:/same'), modelId: undefined };
		const makePicker = (providerId: string): IChatPhoneSessionModelPicker => ({
			getSessionContext: () => ({ ...context, providerId }),
			selectModel: () => true,
		});
		const expected = makePicker('host-one');
		const registration = store.add(presenter.registerSessionModelPicker(expected));
		store.add(presenter.registerSessionModelPicker(makePicker('host-two')));
		const matched = presenter.getSessionModelPicker(context) === expected;
		const wrongSession = presenter.getSessionModelPicker({ ...context, sessionId: 'different' });
		const wrongChat = presenter.getSessionModelPicker({ ...context, chatResource: URI.parse('ahp-session:/another') });
		registration.dispose();
		assert.deepStrictEqual({ matched, wrongSession, wrongChat, afterDispose: presenter.getSessionModelPicker(context) }, {
			matched: true, wrongSession: undefined, wrongChat: undefined, afterDispose: undefined,
		});
	});

	test('an input constructed before phone activation registers its selection callback when the presenter becomes enabled', () => {
		const harness = createHarness();
		const enabled = observableValue('enabled', false);
		store.add(harness.presenter.setImpl({ enabled, supportsUnifiedConfiguration: true, showCombinedModeAndModelSheet: async () => { } }));
		harness.instantiationService.stub(INewChatModelPickerService, harness.newChatModelPicker);
		store.add(harness.instantiationService.createInstance(ModelPicker, constObservable(false)));
		const context = harness.session.getSessionContext()!;
		const before = harness.presenter.getSessionModelPicker(context);
		enabled.set(true, undefined);
		const selected = harness.presenter.getSessionModelPicker(context)?.selectModel(harness.models[1].identifier);
		enabled.set(false, undefined);
		assert.deepStrictEqual({ before, selected, model: harness.currentModel.get()?.identifier, after: harness.presenter.getSessionModelPicker(context) }, {
			before: undefined, selected: true, model: harness.models[1].identifier, after: undefined,
		});
	});

	test('registers and removes the experimental implementation through the existing presenter hook', () => {
		const { presenter, contribution, enabledBefore } = createHarness();
		const enabledDuring = presenter.enabled.get();
		contribution.dispose();
		assert.deepStrictEqual([enabledBefore, enabledDuring, presenter.enabled.get()], [false, true, false]);
	});

	test('the factory renders the mobile button and coalesces keyboard, click and tap activation', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			const { modeDelegate, modelDelegate } = harness.delegates;
			const action = store.add(new Action('test.config', 'Configure'));
			const item = harness.presenter.createActionViewItem?.(action, modeDelegate, modelDelegate);
			assert.ok(item);
			store.add(item);
			const buttonContainer = dom.append(harness.container, dom.$('div'));
			item.render(buttonContainer);
			const trigger = buttonContainer.querySelector<HTMLElement>('.chat-phone-input-chip')!;
			const icons = Array.from(trigger.querySelectorAll('.codicon'), element => element.className);
			trigger.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
			trigger.click();
			trigger.dispatchEvent(new mainWindow.Event(TouchEventType.Tap, { bubbles: true, cancelable: true }));
			const opened = {
				sheets: harness.container.querySelectorAll('.mobile-picker-sheet:not(.closing)').length,
				expanded: trigger.getAttribute('aria-expanded'),
			};
			harness.close();
			await timeout(500);
			assert.deepStrictEqual({ label: trigger.textContent, icons, opened, expanded: trigger.getAttribute('aria-expanded'), focused: mainWindow.document.activeElement === trigger }, {
				label: 'Model 0',
				icons: ['codicon codicon-chevron-down chat-phone-input-chip-chevron'],
				opened: { sheets: 1, expanded: 'true' },
				expanded: 'false',
				focused: true,
			});
		});
	});

	test('the original full-workbench button keeps its mode icon and needs no custom factory', () => {
		const harness = createHarness();
		harness.contribution.dispose();
		const { modeDelegate, modelDelegate } = harness.delegates;
		const action = store.add(new Action('test.config', 'Configure'));
		const customItem = harness.presenter.createActionViewItem?.(action, modeDelegate, modelDelegate);
		const item = store.add(harness.instantiationService.createInstance(MobileChatInputCombinedPickerActionItem, action, modeDelegate, modelDelegate));
		const buttonContainer = dom.append(harness.container, dom.$('div'));
		item.render(buttonContainer);
		assert.deepStrictEqual({
			customItem,
			label: buttonContainer.querySelector('.chat-input-picker-label')?.textContent,
			modeIcon: !!buttonContainer.querySelector('.codicon-copilot'),
			chevron: !!buttonContainer.querySelector('.chat-phone-input-chip-chevron'),
		}, { customItem: undefined, label: 'Model 0', modeIcon: true, chevron: false });
	});

	for (const source of ['delegates', 'session'] as const) {
		test(`${source} retains model, reasoning and context choices with scoped writes`, async () => {
			const harness = createHarness();
			const closed = harness.open(harness[source]);
			const sections = Array.from(harness.currentSheet()!.querySelectorAll('.mobile-picker-sheet-section-title'), element => element.textContent);
			const modelNavigates = !!harness.row('Model 0').querySelector('.mobile-picker-sheet-chevron');
			harness.row('High').click();
			await harness.waitForSelection();
			harness.row('1M').click();
			await whenModelConfigValuesSaved(harness.access);
			await harness.waitForSelection();
			const checked = Array.from(harness.currentSheet()!.querySelectorAll('.mobile-picker-sheet-item.checked .mobile-picker-sheet-label'), element => element.textContent);
			harness.close();
			await closed;
			assert.deepStrictEqual({ sections, modelNavigates, checked, writes: harness.writes }, {
				sections: [...(source === 'delegates' ? ['Agent Mode'] : []), 'Model', 'Reasoning', 'Context Window'],
				modelNavigates: true,
				checked: [...(source === 'delegates' ? ['Agent'] : []), 'High', '1M'],
				writes: [
					{ model: 'copilot:model-0', values: { effort: 'high' } },
					{ model: 'copilot:model-0', values: { context: 1000000 } },
				],
			});
		});
	}

	test('does not apply configuration from an open sheet after switching chats', async () => {
		const harness = createHarness();
		const closed = harness.open(harness.session);
		harness.switchChat();
		harness.row('High').click();
		harness.close();
		await closed;
		assert.deepStrictEqual(harness.writes, []);
	});

	for (const cloud of [false, true]) {
		test(`${cloud ? 'Cloud draft' : 'running session'} includes permissions and saves confirmed choices through the existing picker`, async () => {
			const harness = createHarness(2, { cloud, approvals: true });
			const closed = harness.open({ ...harness.session, initialSection: 'permissions' });
			const initialFocus = mainWindow.document.activeElement?.textContent;
			harness.row('Allow all').click();
			await harness.waitForSelection();
			const checked = harness.row('Allow all').getAttribute('aria-current');
			harness.row('Plan').click();
			await harness.waitForSelection();
			harness.close();
			await closed;
			assert.deepStrictEqual({ initialFocus, checked, writes: harness.configWrites, errors: harness.errors }, {
				initialFocus: 'Manual permissionsAsks when approval settings don\'t apply',
				checked: 'true',
				writes: [{ key: 'approvalMode', value: 'allow-all' }, { key: 'mode', value: 'plan' }],
				errors: [],
			});
		});
	}

	for (const { hostKind, delegates } of [
		{ hostKind: SessionHostKind.Composer, delegates: false },
		{ hostKind: SessionHostKind.AutomationDialog, delegates: false },
		{ hostKind: SessionHostKind.Composer, delegates: true },
	] as const) {
		test(`unpublished ${hostKind} draft keeps configuration scoped to its input (${delegates ? 'delegates' : 'session'})`, async () => {
			const harness = createHarness(2, {
				unpublishedDraft: true, inputHostKind: hostKind, approvals: true, speed: true, customAgents: true,
			});
			const request: ChatPhoneInputPresenterRequest = delegates ? {
				...harness.delegates,
				modeDelegate: { ...harness.delegates.modeDelegate, sessionResource: () => harness.inputSource.chat.get().resource },
			} : harness.session;
			const closed = harness.open(request);
			try {
				harness.row('Allow all').click();
				await harness.waitForSelection();
				harness.row('Plan').click();
				await harness.waitForSelection();
				harness.row('Planner').click();
				await harness.waitForSelection();
				harness.row('Fast').click();
				await harness.waitForSelection();
				harness.row('High').click();
				await harness.waitForSelection();
				assert.deepStrictEqual({
					config: harness.configWrites,
					agents: harness.agentWrites,
					agentChecked: harness.row('Planner').getAttribute('aria-current'),
					model: harness.currentModel.get()?.identifier,
					modelConfiguration: harness.writes,
					errors: harness.errors,
				}, {
					config: [{ key: 'approvalMode', value: 'allow-all' }, { key: 'mode', value: 'plan' }],
					agents: [{ uri: 'file:///agents/planner.agent.md', name: 'Planner' }],
					agentChecked: 'true',
					model: 'copilot:model-0-fast',
					modelConfiguration: [{ model: 'copilot:model-0-fast', values: { effort: 'high' } }],
					errors: [],
				});
			} finally {
				harness.close();
				await closed;
			}
		});
	}

	test('a disposed draft input cannot apply a pending permission confirmation', async () => {
		const harness = createHarness(2, { unpublishedDraft: true, approvals: true });
		const closed = harness.open(harness.session);
		try {
			harness.row('Allow all').click();
			harness.unregisterInputHost();
			await harness.waitForSelection();
			assert.deepStrictEqual({ writes: harness.configWrites, errors: harness.errors }, { writes: [], errors: [] });
		} finally {
			harness.close();
			await closed;
		}
	});

	test('a running input configures its own chat when the host shows another chat', async () => {
		const harness = createHarness(2, { approvals: true });
		const targetChat = harness.inputSource.chat.get();
		harness.inputSource.chat.set({ ...targetChat, resource: URI.parse('chat:/other') }, undefined);
		const closed = harness.open({
			...harness.delegates,
			modeDelegate: { ...harness.delegates.modeDelegate, sessionResource: () => targetChat.resource },
		});
		harness.row('Allow all').click();
		await harness.waitForSelection();
		harness.close();
		await closed;
		assert.deepStrictEqual({ writes: harness.configWrites, errors: harness.errors }, {
			writes: [{ key: 'approvalMode', value: 'allow-all' }], errors: [],
		});
	});

	for (const outcome of ['cancel', 'changed chat', 'changed policy'] as const) {
		test(`permission ${outcome} does not write or show an unconfirmed checkmark`, async () => {
			const harness = createHarness(2, { cloud: true, approvals: true, confirmPermissions: outcome !== 'cancel' });
			const closed = harness.open(harness.session);
			harness.row('Allow all').click();
			if (outcome === 'changed chat') {
				harness.switchChat();
			} else if (outcome === 'changed policy') {
				harness.restrictPermissions();
			}
			await harness.waitForSelection();
			const checked = outcome === 'changed chat' ? undefined : harness.row('Manual permissions').getAttribute('aria-current');
			harness.close();
			await closed;
			assert.deepStrictEqual({ writes: harness.configWrites, checked, errors: harness.errors }, {
				writes: [], checked: outcome === 'changed chat' ? undefined : 'true', errors: [],
			});
		});
	}

	test('enterprise policy disables elevated permission rows in Configure Session', async () => {
		const harness = createHarness(2, { cloud: true, approvals: true });
		harness.restrictPermissions();
		const closed = harness.open(harness.session);
		const disabled = ['Manual permissions', 'Assisted permissions', 'Allow all'].map(label => harness.row(label).disabled);
		harness.close();
		await closed;
		assert.deepStrictEqual(disabled, [false, true, true]);
	});

	test('Cloud draft speed and model configuration use the owning model delegate', async () => {
		const harness = createHarness(2, { cloud: true, speed: true });
		const closed = harness.open({ ...harness.session, initialSection: 'modelConfiguration' });
		const focus = mainWindow.document.activeElement?.textContent;
		harness.row('Fast').click();
		await harness.waitForSelection();
		harness.row('High').click();
		await harness.waitForSelection();
		const checked = harness.row('Fast').getAttribute('aria-current');
		harness.close();
		await closed;
		assert.deepStrictEqual({ focus, checked, model: harness.currentModel.get()?.identifier, writes: harness.writes }, {
			focus: 'Low', checked: 'true', model: 'copilot:model-0-fast',
			writes: [{ model: 'copilot:model-0-fast', values: { effort: 'high' } }],
		});
	});

	test('the current input model wins while the provider model snapshot catches up', async () => {
		const harness = createHarness(2, { cloud: true });
		harness.currentModel.set(harness.models[1], undefined);
		const closed = harness.open(harness.session);
		const displayed = harness.row('Model 1').textContent;
		harness.row('High').click();
		await harness.waitForSelection();
		harness.close();
		await closed;
		assert.deepStrictEqual({ displayed, writes: harness.writes }, {
			displayed: 'Model 12 models available', writes: [{ model: 'copilot:model-1', values: { effort: 'high' } }],
		});
	});

	test('custom agent selection and clearing preserve the existing provider contract', async () => {
		const harness = createHarness(2, { customAgents: true });
		const closed = harness.open(harness.session);
		harness.row('Planner').click();
		await harness.waitForSelection();
		const checked = harness.row('Planner').getAttribute('aria-current');
		harness.row('Default Agent').click();
		await harness.waitForSelection();
		harness.close();
		await closed;
		assert.deepStrictEqual({ checked, writes: harness.agentWrites }, {
			checked: 'true', writes: [{ uri: 'file:///agents/planner.agent.md', name: 'Planner' }, undefined],
		});
	});

	test('a composer can configure its model before a provider session exists', async () => {
		const harness = createHarness();
		const closed = harness.open({ ...harness.session, getSessionContext: () => undefined });
		harness.row('High').click();
		await harness.waitForSelection();
		harness.close();
		await closed;
		assert.deepStrictEqual(harness.writes, [{ model: 'copilot:model-0', values: { effort: 'high' } }]);
	});

	test('custom agent selection preserves an opaque provider-advertised URI', async () => {
		const uri = 'custom-agent://other-host/catalogue/opaque-agent?revision=42';
		const harness = createHarness(2, {
			customAgents: true, customAgentUri: uri,
			mapAgentHostResource: () => assert.fail('Standalone advertised agents must not be remapped'),
		});
		const closed = harness.open(harness.session);
		harness.row('Planner').click();
		await harness.waitForSelection();
		harness.close();
		await closed;
		assert.deepStrictEqual(harness.agentWrites, [{ uri, name: 'Planner' }]);
	});

	for (const kind of agentHostConnectionKinds) {
		for (const container of ['directory', 'plugin'] as const) {
			for (const selection of ['host', 'client', 'draft source'] as const) {
				test(`normalizes ${container} agents in ${kind.name} from ${selection} selection`, async () => {
					const hostUri = URI.parse('file:///agents/planner.agent.md');
					const clientUri = kind.toClient(hostUri).toString();
					const sourceUri = 'client-agent:/draft-source';
					const harness = createHarness(2, {
						customAgents: true,
						customAgentUri: hostUri.toString(),
						customAgentContainer: container,
						mapAgentHostResource: uri => kind.resourceUris.fromAgentHost(uri),
						selectedAgentUri: selection === 'host' ? hostUri.toString() : selection === 'client' ? clientUri : sourceUri,
						sourceAgentUri: sourceUri,
					});
					const closed = harness.open(harness.session);
					const checked = harness.row('Planner').getAttribute('aria-current');
					harness.row('Default Agent').click();
					await harness.waitForSelection();
					harness.row('Planner').click();
					await harness.waitForSelection();
					harness.close();
					await closed;
					assert.deepStrictEqual({ checked, writes: harness.agentWrites }, {
						checked: 'true', writes: [undefined, { uri: clientUri, name: 'Planner' }],
					});
				});
			}
		}
	}

	test('running permissions use the live input model-configuration store rather than the automation store', async () => {
		const harness = createHarness(2, { approvals: true });
		const editorWrites: Record<string, unknown>[] = [];
		let editorValues: Record<string, unknown> = { effort: 'low' };
		const editorAccess: IModelConfigurationAccess = {
			getModelConfiguration: () => editorValues,
			getModelConfigurationActions: () => [],
			setModelConfiguration: async (_id, values) => {
				editorWrites.push(values);
				editorValues = { ...editorValues, ...values };
			},
		};
		const action = store.add(new Action('running.model', 'Model'));
		const item = harness.presenter.createActionViewItem!(action, {
			...harness.delegates.modeDelegate,
			sessionResource: () => harness.inputSource.chat.get().resource,
		}, { ...harness.delegates.modelDelegate, modelConfiguration: editorAccess })!;
		store.add(item);
		item.render(dom.append(harness.container, dom.$('div')));
		const { instantiationService } = harness;
		store.add(instantiationService.createInstance(AgentHostSessionConfigPickerContribution));
		const actionId = 'sessions.agentHost.runningSessionConfigPicker';
		const factory = instantiationService.get(IActionViewItemService).lookUp(MenuId.ChatInputSecondary, actionId)!;
		const permissionAction = instantiationService.createInstance(MenuItemAction, { id: actionId, title: 'Approvals' }, undefined, undefined, undefined, undefined);
		const picker = store.add(factory(permissionAction, {}, instantiationService, mainWindow.vscodeWindowId)!);
		const host = dom.append(harness.container, dom.$('div'));
		picker.render(host);
		host.querySelector<HTMLElement>('.action-label')!.click();
		harness.row('High').click();
		await harness.waitForSelection();
		harness.close();
		await timeout(300);
		assert.deepStrictEqual({ editorWrites, automationWrites: harness.writes }, { editorWrites: [{ effort: 'high' }], automationWrites: [] });
	});

	test('sandbox changes await resolution and leave the refreshed controls enabled', async () => {
		const harness = createHarness(2, { approvals: true, sandbox: true });
		const barrier = new DeferredPromise<void>();
		harness.holdConfigSave(barrier);
		const closed = harness.open(harness.session);
		harness.row('On').click();
		const pending = {
			busy: !!harness.currentSheet()?.querySelector('[aria-busy="true"]'),
			resolving: harness.resolving.get(),
		};
		await barrier.complete();
		await harness.waitForSelection();
		const enabled = ['On', 'Off', 'Allow all', 'Plan'].map(label => !harness.row(label).disabled);
		const checked = harness.row('On').getAttribute('aria-current');
		harness.close();
		await closed;
		assert.deepStrictEqual({ pending, enabled, checked, writes: harness.configWrites }, {
			pending: { busy: true, resolving: true }, enabled: [true, true, true, true], checked: 'true',
			writes: [{ key: SessionConfigKey.SandboxEnabled, value: 'on' }],
		});
	});

	for (const worktreeFolders of [false, true]) {
		// Without the property (one folder) this is a control; with it, it guards the hidden choice
		test(`Configure Session has no worktree folders rows for a session of ${worktreeFolders ? 'several folders' : 'one folder'}`, async () => {
			const harness = createHarness(2, { approvals: true, unpublishedDraft: true, worktreeFolders });
			const closed = harness.open(harness.session);
			const sections = Array.from(harness.currentSheet()!.querySelectorAll('.mobile-picker-sheet-section-title'), element => element.textContent);
			const labels = Array.from(harness.currentSheet()!.querySelectorAll('.mobile-picker-sheet-label'), element => element.textContent);
			harness.close();
			await closed;
			assert.deepStrictEqual({
				worktreeFoldersSection: sections.includes('Worktree Folders'),
				worktreeFoldersRows: labels.filter(label => label === 'Main Folder' || label === 'All Folders'),
				unrecognizedSections: sections.filter(title => title === 'Custom Toggle' || title === 'Custom Choice'),
				approvalsShown: labels.includes('Allow all'),
			}, { worktreeFoldersSection: false, worktreeFoldersRows: [], unrecognizedSections: [], approvalsShown: true });
		});
	}

	test('late-resolving permissions appear without reopening the sheet or moving model focus', async () => {
		const harness = createHarness();
		harness.resolving.set(true, undefined);
		const closed = harness.open({ ...harness.session, initialSection: 'model' });
		const sheet = harness.currentSheet();
		harness.updateConfig({
			schema: {
				type: 'object', properties: {
					approvalMode: { type: 'string', title: 'Approvals', enum: ['manual', 'allow-all'], default: 'manual', sessionMutable: true },
					mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan'], default: 'interactive', sessionMutable: true },
				}
			},
			values: { approvalMode: 'manual', mode: 'interactive' },
		});
		harness.resolving.set(false, undefined);
		const state = {
			sameSheet: sheet === harness.currentSheet(),
			focused: mainWindow.document.activeElement?.querySelector('.mobile-picker-sheet-label')?.textContent,
			permissionEnabled: !harness.row('Allow all').disabled,
		};
		harness.row('Allow all').click();
		await harness.waitForSelection();
		harness.close();
		await closed;
		assert.deepStrictEqual({ ...state, writes: harness.configWrites }, {
			sameSheet: true, focused: 'Model 0', permissionEnabled: true, writes: [{ key: 'approvalMode', value: 'allow-all' }],
		});
	});

	test('a failed model-configuration save reports the error and keeps the saved value checked', async () => {
		const harness = createHarness();
		const failure = new Error('Could not save configuration');
		harness.access.setModelConfiguration = async () => { throw failure; };
		const closed = harness.open(harness.session);
		harness.row('High').click();
		await harness.waitForSelection();
		const selected = harness.row('Low').getAttribute('aria-current');
		harness.close();
		await closed;
		assert.deepStrictEqual({ errors: harness.errors, selected }, { errors: [failure], selected: 'true' });
	});

	test('read-only configuration and resolving permissions cannot be changed from the sheet', async () => {
		const harness = createHarness(2, { approvals: true });
		harness.models[0].metadata.configurationSchema!.properties!.effort.readOnly = true;
		harness.resolving.set(true, undefined);
		const closed = harness.open(harness.session);
		const disabled = ['High', 'Plan', 'Allow all'].map(label => harness.row(label).disabled);
		harness.close();
		await closed;
		assert.deepStrictEqual({ disabled, configWrites: harness.configWrites, writes: harness.writes }, { disabled: [true, true, true], configWrites: [], writes: [] });
	});

	for (const source of ['delegates', 'session'] as const) {
		test(`${source} searchable model selection rebuilds configuration for the new model`, async () => {
			await runWithFakedTimers({ useFakeTimers: true }, async () => {
				const harness = createHarness(9);
				const closed = harness.open(harness[source]);
				const initialFocus = mainWindow.document.activeElement === harness.row('Model 0');
				harness.row('Model 0').click();
				await timeout(500);
				const search = harness.currentSheet()!.querySelector<HTMLInputElement>('.mobile-picker-sheet-search-input')!;
				assert.ok(search);
				search.value = 'Model 8';
				search.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
				await timeout(500);
				const results = Array.from(harness.currentSheet()!.querySelectorAll('.mobile-picker-sheet-label'), element => element.textContent);
				harness.row('Model 8').click();
				await timeout(500);
				const title = harness.currentSheet()!.querySelector('.mobile-picker-sheet-title')?.textContent;
				const label = harness.row('Model 8').querySelector('.mobile-picker-sheet-label')?.textContent;
				const restoredFocus = mainWindow.document.activeElement === harness.row('Model 8');
				harness.row('High').click();
				await whenModelConfigValuesSaved(harness.access);
				harness.close();
				await closed;
				assert.deepStrictEqual({
					initialFocus, restoredFocus, results, title, label, writes: harness.writes,
					selected: source === 'delegates' ? harness.currentModel.get()?.identifier : harness.session.getSessionContext()?.modelId,
				}, {
					initialFocus: true, restoredFocus: true,
					results: ['Model 8'],
					title: 'Configure Session',
					label: 'Model 8',
					selected: 'copilot:model-8',
					writes: [{ model: 'copilot:model-8', values: { effort: 'high' } }],
				});
			});
		});
	}

	test('the Agent shortcut and Add Context open at Agent, while the model command opens at Model', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { container, delegates, presenter, instantiationService, close } = createHarness();
			const inputPart: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
				options: {},
				chatPhoneInputPresenter: presenter,
				inputActionsToolbar: { getElement: () => container },
				_createModePickerDelegate: () => delegates.modeDelegate,
				_createModelPickerDelegate: () => delegates.modelDelegate,
			});
			const widget = upcastPartial<IChatWidget>({ input: inputPart, inputPart });
			instantiationService.stub(IChatWidgetService, { lastFocusedWidget: widget });
			const focusedRows = [];
			for (const open of [
				() => instantiationService.invokeFunction(accessor => new OpenModePickerAction().run(accessor)),
				() => new AgentContextValuePick().asAttachment(widget),
				() => inputPart.openModelPicker(),
			]) {
				await open();
				focusedRows.push(mainWindow.document.activeElement?.querySelector('.mobile-picker-sheet-label')?.textContent);
				close();
				await timeout(500);
			}
			assert.deepStrictEqual(focusedRows, ['Agent', 'Agent', 'Model 0']);
		});
	});

	test('cancelling model selection returns to Model even when the sheet opened from Mode', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness(9);
			const closed = harness.open({ ...harness.session, initialSection: 'mode' });
			harness.row('Model 0').click();
			await timeout(500);
			harness.close();
			await timeout(500);
			const focused = mainWindow.document.activeElement === harness.row('Model 0');
			harness.close();
			await closed;
			assert.deepStrictEqual({ focused, writes: harness.writes }, { focused: true, writes: [] });
		});
	});

	test('does not reopen configuration for a different chat after nested model selection', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness(9);
			const closed = harness.open(harness.session);
			harness.row('Model 0').click();
			await timeout(500);
			harness.switchChat();
			harness.row('Model 8').click();
			await timeout(500);
			await closed;
			assert.deepStrictEqual({ sheet: harness.currentSheet(), model: harness.session.getSessionContext()?.modelId, writes: harness.writes }, {
				sheet: null, model: 'copilot:model-0', writes: [],
			});
		});
	});
});
