/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { IReference, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ActionWidgetService, IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentConnection, IAgentHostNetworkDiagnosticsInfo, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ComponentToState, StateComponents } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { RootState, SessionState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ResolveSessionConfigResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { IConfigurationService, ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY, COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY, IManagedSettingsService, ManagedSettingsData } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { AgentHostChatInputPicker } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostChatInputPicker.js';
import { getLocalAgentHostSessionProvider } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostSessionUri.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostNewSessionFolderService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IChatWidget } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { IChatPetService } from '../../../../../../workbench/contrib/chat/browser/chatPetService.js';
import { IChatPhoneInputPresenter } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatPhoneInputPresenter.js';
import { trackChatInputPickerFocus } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatInputPickerActionItem.js';
import { ChatConfiguration, ChatPermissionLevel } from '../../../../../../workbench/contrib/chat/common/constants.js';
import { IChatSessionsService, SessionType } from '../../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { IChatViewModel } from '../../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { IWorkbenchLayoutService } from '../../../../../../workbench/services/layout/browser/layoutService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from '../../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { IAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { AgentHostModePicker } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostModePicker.js';
import { AgentHostPermissionPickerActionItem } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostPermissionPickerActionItem.js';
import { AgentHostPermissionPickerDelegate } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostPermissionPickerDelegate.js';
import { PermissionPicker } from '../../../../../../workbench/contrib/sessions/providers/copilotChatSessions/browser/permissionPicker.js';
import { MobilePermissionPicker } from '../../../../../../workbench/contrib/sessions/providers/copilotChatSessions/browser/mobilePermissionPicker.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IChat } from '../../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import '../../../../../../workbench/contrib/sessions/browser/chat/media/chatWidget.css';
import '../../../../../../workbench/contrib/sessions/browser/chat/media/chatInput.css';
import '../../../../../browser/media/style.css';
import { ITestSessionWithChat, stubSessionHosts, testChatSourceOf } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

async function render(context: ComponentFixtureContext, mode: string, permissions: ChatPermissionLevel, sandboxed = false, openPermissions = false, options: { readonly editor?: boolean; readonly openMode?: boolean; readonly newChat?: boolean; readonly primary?: boolean; readonly compact?: boolean; readonly combined?: boolean; readonly phoneWidth?: number; readonly withheld?: 'policy' | 'unattributed'; readonly hoveredItem?: string; readonly hoveredTrigger?: 'mode' | 'permissions' } = {}): Promise<void> {
	const { editor = false, openMode = false, newChat = false, primary = false, compact = false, combined = true, phoneWidth, withheld, hoveredItem, hoveredTrigger } = options;
	const { container, disposableStore, theme } = context;
	container.classList.add('monaco-workbench', 'interactive-session', 'modern-ui', 'monaco-enable-motion');
	if (!editor) {
		container.classList.add('agent-sessions-workbench');
	}
	container.style.position = 'relative';
	container.style.width = `${phoneWidth ?? 900}px`;
	container.style.height = phoneWidth === undefined ? '450px' : '640px';
	container.style.padding = 'var(--vscode-spacing-size80)';
	container.style.backgroundColor = 'var(--vscode-editor-background)';
	if (phoneWidth !== undefined) {
		container.classList.add('phone-layout');
		container.style.boxSizing = 'border-box';
		container.style.contain = 'layout paint';
	}

	const configuration = new class extends TestConfigurationService {
		override inspect<T>(key: string) {
			const value = super.inspect<T>(key);
			return { ...value, policyValue: withheld === 'policy' && key === ChatConfiguration.GlobalAutoApprove ? value.value : undefined };
		}
		override async updateValue(key: string, value: unknown): Promise<void> {
			await this.setUserConfiguration(key, value);
			this.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: setting => setting === key,
				affectedKeys: new Set([key]),
				source: ConfigurationTarget.USER,
				change: { keys: [key], overrides: [] },
			});
		}
	}({
		[ChatConfiguration.ExperimentalModePermissionsPicker]: combined,
		[ChatConfiguration.GlobalAutoApprove]: false,
	});
	disposableStore.add(configuration.onDidChangeConfigurationEmitter);
	const root: RootState = {
		agents: [],
		config: { schema: { type: 'object', properties: {} }, values: { sandboxDefaults: { enabled: sandboxed ? 'on' : 'off' } } },
	};
	const config: ResolveSessionConfigResult = {
		schema: {
			type: 'object',
			properties: {
				mode: {
					type: 'string', title: 'Mode',
					sessionMutable: true,
					enum: ['interactive', 'plan', 'autopilot'],
					enumLabels: ['Interactive', 'Plan', 'Autopilot'],
					enumDescriptions: ['Works with you, turn by turn', 'Creates a plan before making changes', 'Works autonomously until the task is done'],
				},
				autoApprove: {
					type: 'string', title: 'Permissions',
					sessionMutable: true,
					enum: ['default', 'assisted', 'autoApprove'],
					enumLabels: ['Manual permissions', 'Assisted permissions', 'Allow all'],
					enumDescriptions: ['Asks when approval settings don\'t apply', 'Evaluates risk before running tools', 'Runs tool calls without asking'],
				},
			},
		},
		values: { mode, autoApprove: permissions },
	};
	// Browser fixtures use the client-enforced legacy policy for an authoritative policy reason.
	if (withheld === 'unattributed') {
		config.schema.properties.availableApprovalModes = { type: 'array', title: 'Available permissions', readOnly: true };
		config.values.availableApprovalModes = ['default'];
	}
	const configChanged = disposableStore.add(new Emitter<string>());
	const provider = new class extends mock<IAgentHostSessionsProvider>() {
		override readonly id = 'local-agent-host';
		override readonly onDidChangeSessionConfig = configChanged.event;
		override readonly onDidChangeRootConfig = Event.None;
		override getRootConfig() { return root.config; }
		override getSessionConfig() { return config; }
		override getCreateSessionConfig() { return newChat ? { ...config.values } : undefined; }
		override isSessionConfigResolving() { return constObservable(false); }
		override async setSessionConfigValue(sessionId: string, _chat: URI, property: string, value: unknown): Promise<void> {
			config.values[property] = value;
			configChanged.fire(sessionId);
		}
	}();
	const providers = new Map<string, ISessionsProvider>([[provider.id, provider]]);
	const session = constObservable<ITestSessionWithChat | undefined>(new class extends mock<ITestSessionWithChat>() {
		override readonly providerId = provider.id;
		override readonly sessionId = 'fixture';
		override readonly sessionType = 'copilotcli';
		override readonly resource = URI.parse('agent-host-copilotcli:/fixture');
		override readonly activeChat = constObservable(upcastPartial<IChat>({ resource: URI.parse('agent-host-copilotcli:/fixture') }));
	}());
	const instantiationService = createEditorServices(disposableStore, { colorTheme: theme, additionalServices: registerWorkbenchServices });
	stubSessionHosts(instantiationService, disposableStore, { session });
	const connection = new class extends mock<IAgentConnection>() {
		override async getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> {
			return { version: '1', os: 'linux', arch: 'x64', proxySettings: {}, proxyEnv: {}, endpoints: [] };
		}
	}();
	instantiationService.stub(IAgentHostConnectionsService, {
		onDidChangeSessionResolution: Event.None,
		resolveSessionResource: resource => ({ connection, connectionAuthority: 'local', backendSession: resource }),
	});
	instantiationService.set(IConfigurationService, configuration);
	if (withheld === 'policy') {
		const managedSettings: ManagedSettingsData = { [COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY]: true, [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' };
		instantiationService.set(IManagedSettingsService, { _serviceBrand: undefined, onDidChangeManagedSettings: Event.None, getManagedSettings: () => managedSettings, getManagedSettingValue: key => managedSettings[key] });
	}
	if (phoneWidth !== undefined) {
		instantiationService.stub(IWorkbenchLayoutService, { mainContainer: container });
	}
	instantiationService.set(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
		override readonly onDidChangeProviders = Event.None;
		override getProviders() { return [...providers.values()]; }
		override getProvider<T extends ISessionsProvider>(id: string): T | undefined { return providers.get(id) as T | undefined; }
	}());
	instantiationService.stub(IChatPetService, { unlockAchievement: () => false });
	instantiationService.stub(IChatPhoneInputPresenter, { enabled: constObservable(false) });
	instantiationService.stub(IAgentHostEnablementService, { enabled: constObservable(true), managedSandboxEnforced: constObservable(false), managedSandboxAllowsBypass: constObservable(false) });
	instantiationService.set(ILayoutService, new class extends mock<ILayoutService>() {
		override readonly mainContainer = container;
		override readonly activeContainer = container;
		override readonly onDidLayoutContainer = Event.None;
		override getContainer() { return container; }
	}());
	instantiationService.set(IContextViewService, disposableStore.add(instantiationService.createInstance(ContextViewService)));
	instantiationService.set(IActionWidgetService, disposableStore.add(instantiationService.createInstance(ActionWidgetService)));
	const toolbar = dom.append(container, dom.$(newChat ? '.new-chat-widget-container.default-new-session.revealed' : '.interactive-input-part'));
	disposableStore.add(trackChatInputPickerFocus(toolbar));
	toolbar.style.position = 'absolute';
	toolbar.style.left = phoneWidth === undefined ? '350px' : '8px';
	toolbar.style.bottom = newChat && !combined ? '240px' : '8px';
	if (newChat) {
		toolbar.style.width = 'max-content';
		toolbar.style.height = 'auto';
		toolbar.style.padding = '0';
		toolbar.style.setProperty('--session-view-background', 'var(--vscode-editor-background)');
	}
	const secondaryToolbar = dom.append(toolbar, dom.$(newChat ? '.new-chat-input-container' : primary ? '.chat-input-toolbars' : '.chat-secondary-toolbar'));
	const inputToolbar = dom.append(secondaryToolbar, dom.$(newChat ? '.sessions-chat-toolbar' : primary ? '.chat-input-toolbar' : '.chat-secondary-input-toolbar'));
	const controls = newChat ? dom.append(inputToolbar, dom.$('.sessions-chat-config-toolbar.new-chat-session-controls')) : inputToolbar;
	const actionBar = dom.append(controls, dom.$('.monaco-action-bar'));
	const actions = dom.append(actionBar, dom.$('ul.actions-container'));
	const actionItem = dom.append(actions, dom.$('li.action-item'));
	const permissionActionItem = combined ? actionItem : dom.append(actions, dom.$('li.action-item'));
	let showSeparatePermissions: (() => void) | undefined;
	actionItem.classList.toggle('compact-picker', compact);
	if (editor) {
		const state = new class extends mock<SessionState>() {
			override readonly config = config;
			override readonly provider = 'copilotcli';
		}();
		const changed = disposableStore.add(new Emitter<SessionState>());
		const subscriptions: { [K in StateComponents]?: IAgentSubscription<ComponentToState[K]> } = {
			[StateComponents.Session]: { value: state, verifiedValue: state, onDidChange: changed.event, onWillApplyAction: Event.None, onDidApplyAction: Event.None },
		};
		const hostService = new class extends mock<IAgentHostService>() {
			override readonly rootState = { value: root, verifiedValue: root, onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None };
			override readonly onAgentHostStart = Event.None;
			override readonly onAgentHostExit = Event.None;
			override readonly onDidNotification = Event.None;
			override getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> {
				return connection.getNetworkDiagnosticsInfo();
			}
			override getSubscription<T extends StateComponents>(kind: T): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = subscriptions[kind];
				if (!subscription) {
					throw new Error(`Unsupported fixture subscription: ${kind}`);
				}
				return { object: subscription, dispose: () => { } };
			}
			override dispatch(_resource: string, action: Parameters<IAgentHostService['dispatch']>[1]): void {
				if (action.type === ActionType.SessionConfigChanged) {
					Object.assign(config.values, action.config);
					changed.fire(state);
				}
			}
		}();
		instantiationService.set(IAgentHostService, hostService);
		instantiationService.stub(IAgentHostConnectionsService, {
			ambientConnection: hostService,
			onDidChangeSessionResolution: Event.None,
			resolveSessionResourceIdentity: sessionResource => {
				const provider = getLocalAgentHostSessionProvider(sessionResource);
				return provider ? { backendSession: sessionResource.with({ scheme: provider, fragment: '' }), connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY } : undefined;
			},
			resolveSessionResource: sessionResource => {
				const provider = getLocalAgentHostSessionProvider(sessionResource);
				const backendSession = provider ? sessionResource.with({ scheme: provider, fragment: '' }) : undefined;
				return backendSession ? { connection: hostService, backendSession, connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY } : undefined;
			},
		});
		instantiationService.stub(IAgentHostSessionWorkingDirectoryResolver, { resolve: () => undefined });
		instantiationService.stub(IAgentHostNewSessionFolderService, { getFolder: () => undefined, getDefaultFolder: () => undefined });
		instantiationService.stub(IAgentHostUntitledProvisionalSessionService, { onDidChange: Event.None, get: () => undefined, getResolvedConfig: () => config, refreshResolvedConfig: async () => { } });
		instantiationService.set(IChatSessionsService, new class extends mock<IChatSessionsService>() { }());
		const widget = new class extends mock<IChatWidget>() {
			override readonly onDidChangeViewModel = Event.None;
			override readonly viewModel = new class extends mock<IChatViewModel>() {
				override readonly sessionResource = URI.from({ scheme: SessionType.AgentHostCopilot, path: '/fixture' });
			}();
		}();
		const picker = disposableStore.add(instantiationService.createInstance(AgentHostChatInputPicker, widget, 'mode'));
		picker.render(actionItem);
		if (!combined) {
			const permissionPicker = disposableStore.add(instantiationService.createInstance(AgentHostChatInputPicker, widget, 'autoApprove'));
			permissionPicker.render(permissionActionItem);
			showSeparatePermissions = () => permissionPicker.show(permissionActionItem);
		}
	} else {
		const picker = disposableStore.add(instantiationService.createInstance(AgentHostModePicker, testChatSourceOf(session)));
		picker.render(actionItem);
		if (!combined) {
			if (newChat) {
				const delegate = disposableStore.add(instantiationService.createInstance(AgentHostPermissionPickerDelegate, testChatSourceOf(session)));
				const permissionPicker = phoneWidth === undefined
					? disposableStore.add(instantiationService.createInstance(PermissionPicker, delegate))
					: disposableStore.add(instantiationService.createInstance(MobilePermissionPicker, delegate));
				permissionPicker.render(permissionActionItem);
				showSeparatePermissions = () => permissionPicker.showPicker();
			} else {
				const action = instantiationService.createInstance(MenuItemAction, { id: 'fixture.permissions', title: 'Permissions' }, undefined, undefined, undefined, undefined);
				const permissionPicker = disposableStore.add(instantiationService.createInstance(AgentHostPermissionPickerActionItem, action, { compact: observableValue(action, compact), listOptions: { minWidth: 255 } }, testChatSourceOf(session)));
				permissionPicker.render(permissionActionItem);
				showSeparatePermissions = () => permissionPicker.show();
			}
		}
	}
	if (openPermissions || editor || openMode) {
		await dom.getWindow(toolbar).document.fonts.ready;
		if (openPermissions && showSeparatePermissions) {
			showSeparatePermissions();
		} else {
			const trigger = combined
				? toolbar.querySelector<HTMLElement>(openPermissions ? '.agent-host-permissions-button' : '.agent-host-mode-button')
				: actionItem.querySelector<HTMLElement>('.action-label');
			if (!trigger) {
				throw new Error('Expected a mode or permissions picker trigger');
			}
			trigger.click();
		}
	}
	if (phoneWidth !== undefined) {
		const overlay = container.querySelector<HTMLElement>('.mobile-picker-sheet-overlay');
		if (!overlay) {
			throw new Error('Expected the phone permissions sheet');
		}
		overlay.style.height = '100%';
		disposableStore.add(toDisposable(() => overlay.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click()));
	}
	if (hoveredItem) {
		const row = [...container.querySelectorAll<HTMLElement>('.action-widget .monaco-list-row.action')]
			.find(candidate => candidate.querySelector('.title')?.textContent === hoveredItem);
		if (!row) {
			throw new Error(`Expected mode picker item: ${hoveredItem}`);
		}
		row.classList.add('hovered');
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
	}
	if (hoveredTrigger) {
		const selector = hoveredTrigger === 'mode' ? '.agent-host-mode-button' : '.agent-host-permissions-button';
		const button = toolbar.querySelector<HTMLElement>(selector);
		if (!button) {
			throw new Error(`Expected combined picker trigger: ${hoveredTrigger}`);
		}
		button.classList.add('hovered');
	}
}

export default defineThemedFixtureGroup({ path: 'sessions/agentHostModePicker' }, {
	SessionChat: defineComponentFixture({
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, 'interactive', ChatPermissionLevel.AutoApprove, false, false, { primary: true }),
	}),
	SessionChatCompact: defineComponentFixture({
		render: context => render(context, 'interactive', ChatPermissionLevel.AutoApprove, false, false, { primary: true, compact: true }),
	}),
	SessionChatModeHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the Interactive half of the combined Mode and Permissions control. In high contrast themes, a dashed active-contrast boundary surrounds only that actionable half.'],
		render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, false, { primary: true, hoveredTrigger: 'mode' }),
	}),
	SessionChatPermissionsHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the Manual permissions half of the combined Mode and Permissions control. In high contrast themes, a dashed active-contrast boundary surrounds only that actionable half.'],
		render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, false, { primary: true, hoveredTrigger: 'permissions' }),
	}),
	Manual: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default) }),
	Assisted: defineComponentFixture({ render: context => render(context, 'plan', ChatPermissionLevel.Assisted) }),
	AllowAll: defineComponentFixture({ render: context => render(context, 'autopilot', ChatPermissionLevel.AutoApprove) }),
	Sandboxed: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, true) }),
	Mode: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, true, false, { openMode: true }) }),
	ModeHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over Plan in the Agent Mode popup. In high contrast themes, the row uses a dashed active-contrast boundary rather than a solid keyboard-focus boundary.'],
		render: context => render(context, 'interactive', ChatPermissionLevel.Default, true, false, { openMode: true, hoveredItem: 'Plan' }),
	}),
	Permissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, true, true) }),
	AssistedPermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'autopilot', ChatPermissionLevel.Assisted, false, true) }),
	SeparatePermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'autopilot', ChatPermissionLevel.Assisted, false, true, { combined: false }) }),
	EditorMode: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, false, { editor: true }) }),
	EditorPermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'interactive', ChatPermissionLevel.Assisted, false, true, { editor: true }) }),
	EditorSeparatePermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'interactive', ChatPermissionLevel.Assisted, false, true, { editor: true, combined: false }) }),
	EditorAllowAllPermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.AutoApprove, true, true, { editor: true }) }),
	NewChat: defineComponentFixture({ render: context => render(context, 'autopilot', ChatPermissionLevel.Assisted, false, false, { newChat: true }) }),
	NewChatPermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'autopilot', ChatPermissionLevel.Assisted, false, true, { newChat: true }) }),
	NewChatSeparatePermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'autopilot', ChatPermissionLevel.Assisted, false, true, { newChat: true, combined: false }) }),
	MobilePermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'interactive', ChatPermissionLevel.Assisted, false, true, { newChat: true, combined: false, phoneWidth: 390 }) }),
	MobilePermissionsNarrow: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'interactive', ChatPermissionLevel.Assisted, false, true, { newChat: true, combined: false, phoneWidth: 320 }) }),
	PolicyDisabledPermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { withheld: 'policy' }) }),
	PolicyDisabledSeparatePermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { combined: false, withheld: 'policy' }) }),
	PolicyDisabledEditorPermissions: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { editor: true, withheld: 'policy' }) }),
	PolicyDisabledEditorSeparatePermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { editor: true, combined: false, withheld: 'policy' }) }),
	PolicyDisabledNewChatSeparatePermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { newChat: true, combined: false, withheld: 'policy' }) }),
	UnavailablePermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { withheld: 'unattributed' }) }),
	UnavailableEditorSeparatePermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { editor: true, combined: false, withheld: 'unattributed' }) }),
	PolicyDisabledMobilePermissions: defineComponentFixture({ render: context => render(context, 'interactive', ChatPermissionLevel.Default, false, true, { newChat: true, combined: false, phoneWidth: 390, withheld: 'policy' }) }),
	NewChatCompact: defineComponentFixture({ render: context => render(context, 'autopilot', ChatPermissionLevel.Assisted, false, false, { newChat: true, compact: true }) }),
});
