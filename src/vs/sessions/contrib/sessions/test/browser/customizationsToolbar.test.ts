/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Action, IAction } from '../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { decodeKeybinding } from '../../../../../base/common/keybindings.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, observableValue } from '../../../../../base/common/observable.js';
import { isWeb, OS } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILocalizedString } from '../../../../../platform/action/common/action.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { EXTENSIONS_AGENTS_WINDOW_MANAGEMENT } from '../../../../../platform/extensions/common/extensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingResolver } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { createUSLayoutResolvedKeybinding } from '../../../../../platform/keybinding/test/common/keybindingsTestUtils.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAICustomizationItemsModel, ItemsModelSection } from '../../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationItemsModel.js';
import { CustomizationMigrationCategoryId } from '../../../../../workbench/contrib/chat/browser/aiCustomization/customizationMigrationCategories.js';
import { getCustomizationMigrationGroupIgnoreKey, storeIgnoredCustomizationMigrationGroupKeys } from '../../../../../workbench/contrib/chat/browser/aiCustomization/customizationMigrationIgnoredGroups.js';
import { IAgentHostToolSetEnablementService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { getCopilotCliBuiltinToolSet } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/copilotCliBuiltinToolSet.js';
import { AICustomizationManagementSection, IAICustomizationWorkspaceService } from '../../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService, IHarnessDescriptor } from '../../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { CustomizationMigrationType, ICustomizationMigrationHint, ICustomizationMigrationIgnoredGroup, ICustomizationMigrationService } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/customizationMigrationService.js';
import { PromptsStorage } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { ILanguageModelToolsService, IToolData, IToolSet } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { IAICustomizationMcpServerCountService } from '../../../../../workbench/contrib/sessions/browser/customizationMcpServerCount.js';
import { CustomizationLinkViewItem, CustomizationsMoreViewItem, CustomizationsToolbarContribution, SHOW_LESS_CUSTOMIZATIONS_COMMAND_ID, SHOW_MORE_CUSTOMIZATIONS_COMMAND_ID } from '../../browser/customizationsToolbar.contribution.js';
import { CUSTOMIZATION_ITEMS, readCustomizationCount } from '../../../../../workbench/contrib/sessions/browser/customizationItems.js';
import { VIEWLET_ID as EXTENSIONS_VIEWLET_ID } from '../../../../../workbench/contrib/extensions/common/extensions.js';
import { CustomizationsNavigationState } from '../../../../../workbench/contrib/sessions/browser/customizationsNavigationState.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IAgentHostCustomizationService, NullAgentHostCustomizationService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IFocusedSessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { ChatCustomizationsTelemetry } from '../../../../../workbench/contrib/chat/browser/aiCustomization/chatCustomizationsTelemetry.js';
import { ChatCustomizationsHover } from '../../../../../workbench/contrib/chat/browser/aiCustomization/chatCustomizationsHover.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { OPEN_AI_CUSTOMIZATIONS_COMMAND_ID } from '../../../../../workbench/contrib/sessions/browser/customizationsConstants.js';
import { AICustomizationManagementEditorInput } from '../../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { aiCustomizationManagementSectionRegistry } from '../../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementSectionRegistry.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING, SessionsSidebarCustomizationsCategories } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { IWorkbenchLayoutService } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { DesktopLayoutContext, IsPhoneLayoutContext, SessionIdContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatAgentLocation, ChatConfiguration } from '../../../../../workbench/contrib/chat/common/constants.js';
import { IActiveChatSessionService } from '../../../../../workbench/contrib/chat/common/activeChatSessionService.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { MCP_SERVERS_PANEL_ENABLED_SETTING, OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID } from '../../../customizationsPanel/common/customizationsPanelConstants.js';

suite('Customizations toolbar', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const copilotCliToolCount = [...getCopilotCliBuiltinToolSet().getTools()].length;
	const countHarness = new class extends mock<ICustomizationHarnessService>() {
		override readonly activeHarness = constObservable('test');
		override readonly activeSessionResource = constObservable(URI.parse('test:/session'));
	};

	function telemetryInstantiationService(onActivation: () => void = () => { }) {
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IActiveChatSessionService, { activeContext: constObservable(undefined) });
		instantiationService.stubInstance(ChatCustomizationsTelemetry, new class extends mock<ChatCustomizationsTelemetry>() {
			override logInteraction() { onActivation(); }
		});
		return instantiationService;
	}

	test('does not include standalone Remotes management in Customizations', () => {
		assert.ok(CUSTOMIZATION_ITEMS.every(item => item.id !== 'sessions.customization.remotes'));
	});

	test('opens desktop customizations with target labels and rejects phone shortcuts before opening', async () => {
		const instantiationService = telemetryInstantiationService();
		const descriptions: (string | undefined)[] = [];
		const targeted: (URI | undefined)[] = [];
		const descriptor = upcastPartial<IHarnessDescriptor>({ id: 'copilot', label: 'Copilot', icon: Codicon.copilot });
		const harnessService = new class extends mock<ICustomizationHarnessService>() {
			override readonly activeSessionResource = constObservable(URI.parse('copilot:/session'));
			override readonly activeHarness = constObservable('copilot');
			override readonly availableHarnesses = constObservable([descriptor]);
			override getActiveDescriptor() { return descriptor; }
			override bindSession() { return toDisposable(() => { }); }
		};
		const workspaceService = new class extends mock<IAICustomizationWorkspaceService>() {
			override readonly activeProjectLabel = constObservable('vscode');
			override readonly activeTargetLabels = constObservable({ harness: 'Copilot', workspace: 'vscode', environment: 'Cloud' });
			override setActiveSessionResource(resource: URI | undefined) { targeted.push(resource); }
		};
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
			openEditor: async input => {
				assert.ok(input instanceof AICustomizationManagementEditorInput);
				disposables.add(input);
				descriptions.push(input.getDescription());
				return undefined;
			},
		}));
		instantiationService.stub(ICustomizationHarnessService, harnessService);
		instantiationService.stub(IFocusedSessionHostService, focusedSessionHostServiceOf(constObservable(undefined)));
		instantiationService.stub(IAICustomizationWorkspaceService, workspaceService);
		disposables.add(new CustomizationsToolbarContribution(
			new class extends mock<IActionViewItemService>() {
				override register() { return toDisposable(() => { }); }
			},
			instantiationService,
			harnessService,
			disposables.add(new MockContextKeyService()),
			disposables.add(new InMemoryStorageService()),
		));

		const targetStates: { visible: boolean; enabled: boolean }[][] = [];
		const placements = [true, false].map(showInChatInput => {
			const values = new Map<string, boolean | string>([
				[ChatContextKeys.enabled.key, true],
				[ChatContextKeys.location.key, ChatAgentLocation.Chat],
				[`config.${ChatConfiguration.ChatCustomizationsShowInChatInput}`, showInChatInput],
			]);
			const context: IContext = { getValue: <T>(key: string) => values.get(key) as T | undefined };
			if (showInChatInput) {
				const skills = CUSTOMIZATION_ITEMS.find(item => item.section === AICustomizationManagementSection.Skills)!;
				values.set(`sessionsCustomizationSectionVisible.${AICustomizationManagementSection.Skills}`, true);
				const entries = [
					[MenuId.ChatExecute, 'sessions.openCustomizationsAtLocation'],
					[Menus.SidebarCustomizationsEntryPoint, 'sessions.openCustomizationsAtLocation'],
					[Menus.SidebarCustomizations, OPEN_AI_CUSTOMIZATIONS_COMMAND_ID],
					[Menus.SidebarCustomizations, skills.id],
				] as const;
				for (const sessionId of ['', 'bound-draft', '']) {
					values.set(SessionIdContext.key, sessionId);
					targetStates.push(entries.map(([menu, id]) => {
						const item = MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === id)!;
						return { visible: !item.when || item.when.evaluate(context), enabled: !item.command.precondition || item.command.precondition.evaluate(context) };
					}));
				}
			}
			return [MenuId.ChatExecute, Menus.SidebarCustomizationsEntryPoint, Menus.SessionBarToolbar, Menus.NewSessionGlobalToolbar].map(menu =>
				MenuRegistry.getMenuItems(menu).filter(isIMenuItem)
					.some(item => item.command.id === 'sessions.openCustomizationsAtLocation' && item.when?.evaluate(context)));
		});
		assert.deepStrictEqual(placements, [[true, true, false, false], [false, true, false, false]]);
		assert.deepStrictEqual(targetStates, [
			Array(4).fill({ visible: true, enabled: false }),
			Array(4).fill({ visible: true, enabled: true }),
			Array(4).fill({ visible: true, enabled: false }),
		]);

		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_AI_CUSTOMIZATIONS_COMMAND_ID)!.handler(accessor));

		const container = mainWindow.document.createElement('div');
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({ mainContainer: container }));
		const discovery = new DeferredPromise<ICustomizationMigrationHint | undefined>();
		const resource = URI.parse('copilot:/session');
		instantiationService.stub(IActiveChatSessionService, { activeContext: constObservable({ sessionResource: resource }), getContext: target => ({ sessionResource: target }) });
		instantiationService.stubInstance(ChatCustomizationsHover, {
			getExplicitSessionResource: () => undefined,
			getSessionResource: () => resource,
			getProjectRoot: () => undefined,
		});
		instantiationService.stub(ISessionsManagementService, { getSession: () => undefined, getSessionForChatResource: () => undefined });
		instantiationService.stub(ICustomizationMigrationService, { computeMigrationHint: () => discovery.p });
		const pending = assert.rejects(async () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.openCustomizationsAtLocation')!.handler(accessor)), /not available in the phone layout/);
		container.classList.add('phone-layout');
		await discovery.complete(undefined);
		await pending;

		const skills = CUSTOMIZATION_ITEMS.find(item => item.section === AICustomizationManagementSection.Skills)!;
		for (const id of [OPEN_AI_CUSTOMIZATIONS_COMMAND_ID, 'sessions.openCustomizationsAtLocation', skills.id]) {
			await assert.rejects(async () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor)), /not available in the phone layout/);
		}
		const phoneContext = new Map([
			[ChatContextKeys.enabled.key, true],
			[IsPhoneLayoutContext.key, true],
			[`sessionsCustomizationSectionVisible.${AICustomizationManagementSection.Skills}`, true],
		]);
		const context: IContext = { getValue: <T>(key: string) => phoneContext.get(key) as T | undefined };
		const visibleShortcuts = MenuRegistry.getMenuItems(Menus.SidebarCustomizations).filter(isIMenuItem)
			.filter(item => [OPEN_AI_CUSTOMIZATIONS_COMMAND_ID, skills.id].includes(item.command.id) && item.when?.evaluate(context))
			.map(item => item.command.id);

		assert.deepStrictEqual({ descriptions, targeted, visibleShortcuts }, {
			descriptions: ['(Copilot · vscode · Cloud)'],
			targeted: [resource],
			visibleShortcuts: [],
		});
	});

	test('unbound customization shortcuts reject before changing targets, computing migrations or opening an editor', async () => {
		const instantiationService = telemetryInstantiationService();
		const effects: string[] = [];
		const descriptor = { id: 'remote-host-copilotcli', label: 'Copilot [Remote Host]', icon: Codicon.remote };
		const harnessService = new class extends mock<ICustomizationHarnessService>() {
			override readonly activeHarness = constObservable(descriptor.id);
			override readonly availableHarnesses = constObservable([descriptor]);
			override getActiveDescriptor() { return descriptor; }
			override bindSession() { effects.push('harness'); return toDisposable(() => { }); }
		}();
		instantiationService.stub(ICustomizationHarnessService, harnessService);
		instantiationService.stub(IFocusedSessionHostService, focusedSessionHostServiceOf(constObservable(undefined)));
		instantiationService.stub(IAICustomizationWorkspaceService, {
			activeProjectLabel: constObservable(undefined),
			activeTargetLabels: constObservable({ harness: 'Copilot', environment: 'Remote Host' }),
			ensureCustomizationTarget: () => false,
			setActiveSessionResource: () => effects.push('workspace'),
		});
		instantiationService.stub(ISessionsManagementService, { getSession: () => undefined, getSessionForChatResource: () => undefined });
		instantiationService.stub(IEditorService, { openEditor: async () => { effects.push('editor'); return undefined; } });
		instantiationService.stubInstance(ChatCustomizationsHover, {
			getExplicitSessionResource: () => undefined,
			getSessionResource: () => URI.parse('vscode-chat-session://local/stale'),
		});
		instantiationService.stub(ICustomizationMigrationService, { computeMigrationHint: async () => { effects.push('migration'); return undefined; } });
		disposables.add(new CustomizationsToolbarContribution(
			new class extends mock<IActionViewItemService>() {
				override register() { return toDisposable(() => { }); }
			}(),
			instantiationService, harnessService,
			disposables.add(new MockContextKeyService()), disposables.add(new InMemoryStorageService()),
		));
		const sectionIds = CUSTOMIZATION_ITEMS.filter(item => item.section === AICustomizationManagementSection.Plugins || item.section === AICustomizationManagementSection.McpServers).map(item => item.id);
		for (const id of [OPEN_AI_CUSTOMIZATIONS_COMMAND_ID, 'sessions.openCustomizationsAtLocation', ...sectionIds]) {
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor));
		}
		assert.deepStrictEqual(effects, []);
	});

	test('includes enabled Tools in customization totals', () => {
		const toolSets = [
			upcastPartial<IToolSet>({
				id: 'builtin',
				getTools: () => [
					upcastPartial<IToolData>({ id: 'one' }),
					upcastPartial<IToolData>({ id: 'two' }),
				],
			}),
			upcastPartial<IToolSet>({
				id: 'deprecated',
				deprecated: true,
				getTools: () => [upcastPartial<IToolData>({ id: 'ignored' })],
			}),
		];
		const toolsService = new class extends mock<ILanguageModelToolsService>() {
			override readonly toolSets = constObservable(toolSets);
		};
		const enablementService = new class extends mock<IAgentHostToolSetEnablementService>() {
			override observe() {
				return constObservable({
					toolSets: new Map([['builtin', false]]),
					tools: new Map([['one', true]]),
				});
			}
		};

		const count = derived(reader => readCustomizationCount(
			{ id: 'tools', label: 'Tools', icon: Codicon.tools, isTools: true },
			reader,
			new class extends mock<IAICustomizationItemsModel>() { },
			new class extends mock<IAICustomizationMcpServerCountService>() { },
			toolsService,
			enablementService,
		)).get();

		assert.strictEqual(count, 1 + copilotCliToolCount);
	});

	test('gates Canvases on desktop and the shared enablement setting', () => {
		const canvases = CUSTOMIZATION_ITEMS.find(item => item.section === AICustomizationManagementSection.Canvases);
		const evaluate = (enabled: boolean) => canvases?.when?.evaluate({
			getValue: <T>(key: string) => ({ 'config.chat.canvases.enabled': enabled }[key] as T | undefined),
		}) ?? true;

		assert.deepStrictEqual({
			enabled: evaluate(true),
			disabled: evaluate(false),
		}, {
			enabled: !isWeb,
			disabled: false,
		});
	});

	test('keeps Canvases separate from the VS Code Extensions section', () => {
		const sections = CUSTOMIZATION_ITEMS
			.filter(item => item.section === AICustomizationManagementSection.Extensions || item.section === AICustomizationManagementSection.Canvases)
			.map(item => ({ id: item.id, label: item.label, section: item.section }));

		assert.deepStrictEqual(sections, [{
			id: 'sessions.customization.canvases',
			label: 'Canvases',
			section: AICustomizationManagementSection.Canvases,
		}, {
			id: EXTENSIONS_VIEWLET_ID,
			label: 'Extensions',
			section: AICustomizationManagementSection.Extensions,
		}]);
	});

	test('the chat input button opens the MCP Servers panel where it can open and is turned on, and the Customizations modal elsewhere', () => {
		disposables.add(new CustomizationsToolbarContribution(
			new class extends mock<IActionViewItemService>() {
				override register() { return toDisposable(() => { }); }
			},
			new class extends mock<IInstantiationService>() { },
			new class extends mock<ICustomizationHarnessService>() {
				override readonly activeHarness = constObservable('copilot');
				override readonly availableHarnesses = constObservable<readonly IHarnessDescriptor[]>([]);
				override getActiveDescriptor() { return upcastPartial<IHarnessDescriptor>({ hiddenSections: [] }); }
			},
			disposables.add(new MockContextKeyService()),
			disposables.add(new InMemoryStorageService()),
		));
		const offered = (values: { auxiliaryWindow?: boolean; phone?: boolean; hiddenFromChatInput?: boolean; panelOff?: boolean }) => {
			const keys = new Map<string, unknown>([
				[`config.${MCP_SERVERS_PANEL_ENABLED_SETTING}`, !values.panelOff],
				[ChatContextKeys.enabled.key, true],
				[ChatContextKeys.location.key, ChatAgentLocation.Chat],
				[`config.${ChatConfiguration.ChatCustomizationsShowInChatInput}`, !values.hiddenFromChatInput],
				[IsSessionsWindowContext.key, true],
				[IsAuxiliaryWindowContext.key, !!values.auxiliaryWindow],
				[DesktopLayoutContext.key, !values.phone],
				[IsPhoneLayoutContext.key, !!values.phone],
			]);
			const context: IContext = { getValue: <T>(key: string) => keys.get(key) as T | undefined };
			return MenuRegistry.getMenuItems(MenuId.ChatExecute).filter(isIMenuItem)
				.filter(item => ['sessions.openCustomizationsAtLocation', OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID].includes(item.command.id) && item.when?.evaluate(context))
				.map(item => `${item.command.id} ${ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : ''}`);
		};

		assert.deepStrictEqual({
			mainWindow: offered({}),
			panelOff: offered({ panelOff: true }),
			auxiliaryWindow: offered({ auxiliaryWindow: true }),
			phone: offered({ phone: true }),
			hiddenFromChatInput: offered({ hiddenFromChatInput: true }),
		}, {
			mainWindow: ['sessions.mcpServersPanel.open tools'],
			panelOff: ['sessions.openCustomizationsAtLocation extensions'],
			auxiliaryWindow: ['sessions.openCustomizationsAtLocation extensions'],
			phone: [],
			hiddenFromChatInput: [],
		});
	});

	test('opens the Extensions section with Extensions: Manage Extensions..., with the command ID and keybinding of the Extensions view in editor windows, where the sidebar offers it', () => {
		// The keybinding service does not pick up keybindings registered after it first resolves keybindings, so the keybinding must not wait for the contribution.
		const keybindings = () => KeybindingsRegistry.getDefaultKeybindings().filter(rule => rule.command === EXTENSIONS_VIEWLET_ID);
		const keybindingsOnLoad = keybindings();
		disposables.add(new CustomizationsToolbarContribution(
			new class extends mock<IActionViewItemService>() {
				override register() { return toDisposable(() => { }); }
			},
			new class extends mock<IInstantiationService>() { },
			new class extends mock<ICustomizationHarnessService>() {
				override readonly activeHarness = constObservable('vscode');
				override readonly availableHarnesses = constObservable<readonly IHarnessDescriptor[]>([]);
				override getActiveDescriptor() { return upcastPartial<IHarnessDescriptor>({ hiddenSections: [] }); }
			},
			disposables.add(new MockContextKeyService()),
			disposables.add(new InMemoryStorageService()),
		));
		const palette = MenuRegistry.getMenuItems(MenuId.CommandPalette).filter(isIMenuItem).find(item => item.command.id === EXTENSIONS_VIEWLET_ID);
		const keybinding = keybindingsOnLoad[0];
		const text = (value: string | ILocalizedString | undefined) => typeof value === 'string' ? value : value?.value;
		const offered = (values: { chatEnabled: boolean; sectionVisible: boolean; managementEnabled: boolean }) => {
			const context: IContext = {
				getValue: <T>(key: string) => ({
					[ChatContextKeys.enabled.key]: values.chatEnabled,
					[SessionIdContext.key]: 'bound-session',
					[`sessionsCustomizationSectionVisible.${AICustomizationManagementSection.Extensions}`]: values.sectionVisible,
					[`config.${EXTENSIONS_AGENTS_WINDOW_MANAGEMENT}`]: values.managementEnabled,
				}[key] as T | undefined),
			};
			return { commandPalette: palette?.when?.evaluate(context) };
		};

		assert.deepStrictEqual({
			commandId: palette?.command.id,
			title: `${text(palette?.command.category)}: ${text(palette?.command.title)}`,
			keybindingsOnLoad: keybindingsOnLoad.map(rule => rule.keybinding?.getHashCode()),
			keybindingsWithContribution: keybindings().map(rule => rule.keybinding?.getHashCode()),
			keybindingWhen: keybinding?.when?.serialize(),
			offered: offered({ chatEnabled: true, sectionVisible: true, managementEnabled: true }),
			aiFeaturesDisabled: offered({ chatEnabled: false, sectionVisible: true, managementEnabled: true }),
			hiddenByHarness: offered({ chatEnabled: true, sectionVisible: false, managementEnabled: true }),
			managementDisabled: offered({ chatEnabled: true, sectionVisible: true, managementEnabled: false }),
		}, {
			commandId: 'workbench.view.extensions',
			title: 'Extensions: Manage Extensions...',
			keybindingsOnLoad: [decodeKeybinding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyX, OS)?.getHashCode()],
			keybindingsWithContribution: [decodeKeybinding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyX, OS)?.getHashCode()],
			// Like in editor windows, so that removals of the keybinding written by the Keyboard Shortcuts editor there apply.
			keybindingWhen: 'viewContainer.workbench.view.extensions.enabled',
			offered: { commandPalette: true },
			aiFeaturesDisabled: { commandPalette: false },
			hiddenByHarness: { commandPalette: false },
			managementDisabled: { commandPalette: false },
		});
	});

	test('applies the keybindings that users assign Show Extensions in the Keyboard Shortcuts editor of editor windows, where the sidebar offers Extensions', () => {
		const configurationService = new TestConfigurationService({ [EXTENSIONS_AGENTS_WINDOW_MANAGEMENT]: true });
		const contextKeyService = disposables.add(new ContextKeyService(configurationService));
		const chatEnabled = ChatContextKeys.enabled.bindTo(contextKeyService);
		chatEnabled.set(true);
		SessionIdContext.bindTo(contextKeyService).set('bound-session');
		const activeHarness = observableValue<string>(disposables, 'vscode');
		disposables.add(new CustomizationsToolbarContribution(
			new class extends mock<IActionViewItemService>() {
				override register() { return toDisposable(() => { }); }
			},
			new class extends mock<IInstantiationService>() { },
			new class extends mock<ICustomizationHarnessService>() {
				override readonly activeHarness = activeHarness;
				override readonly availableHarnesses = constObservable<readonly IHarnessDescriptor[]>([]);
				override getActiveDescriptor() { return upcastPartial<IHarnessDescriptor>({ hiddenSections: activeHarness.get() === 'vscode' ? [] : [AICustomizationManagementSection.Extensions] }); }
			},
			contextKeyService,
			disposables.add(new InMemoryStorageService()),
		));

		// As the Keyboard Shortcuts editor of editor windows writes them, scoped to the Extensions view container's enablement like the default keybinding there.
		const userKeybinding = (keybinding: number, command: string) => new ResolvedKeybindingItem(createUSLayoutResolvedKeybinding(keybinding, OS), command, undefined, ContextKeyExpr.deserialize('viewContainer.workbench.view.extensions.enabled'), false, null, false);
		const changed = [
			userKeybinding(KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyX, 'workbench.view.extensions'),
			userKeybinding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyX, '-workbench.view.extensions'),
		];
		const removed = [userKeybinding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyX, '-workbench.view.extensions')];
		const defaults = KeybindingsRegistry.getDefaultKeybindings()
			.filter(rule => rule.command === EXTENSIONS_VIEWLET_ID)
			.map(rule => new ResolvedKeybindingItem(rule.keybinding ? USLayoutResolvedKeybinding.resolveKeybinding(rule.keybinding, OS)[0] : undefined, rule.command, rule.commandArgs, rule.when ?? undefined, true, null, false));
		const activeKeybindings = (userKeybindings: ResolvedKeybindingItem[]) => new KeybindingResolver(defaults, userKeybindings, () => { })
			.lookupKeybindings(EXTENSIONS_VIEWLET_ID)
			.filter(item => contextKeyService.contextMatchesRules(item.when))
			.map(item => item.resolvedKeybinding?.getUserSettingsLabel());
		const state = () => ({ default: activeKeybindings([]), changed: activeKeybindings(changed), removed: activeKeybindings(removed) });

		const offered = state();
		chatEnabled.set(false);
		const aiFeaturesDisabled = state();
		chatEnabled.set(true);
		activeHarness.set('claude', undefined);
		const hiddenByHarness = state();
		activeHarness.set('vscode', undefined);
		configurationService.setUserConfiguration(EXTENSIONS_AGENTS_WINDOW_MANAGEMENT, false);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([EXTENSIONS_AGENTS_WINDOW_MANAGEMENT]), affectsConfiguration: key => key === EXTENSIONS_AGENTS_WINDOW_MANAGEMENT }));
		const managementDisabled = state();

		const label = (keybinding: number) => createUSLayoutResolvedKeybinding(keybinding, OS)?.getUserSettingsLabel();
		const none = { default: [], changed: [], removed: [] };
		assert.deepStrictEqual({ offered, aiFeaturesDisabled, hiddenByHarness, managementDisabled }, {
			offered: {
				default: [label(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyX)],
				changed: [label(KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyX)],
				removed: [],
			},
			aiFeaturesDisabled: none,
			hiddenByHarness: none,
			managementDisabled: none,
		});
	});

	test('tracks the active customization total and migration availability', async () => {
		const enabled = observableValue(disposables, true);
		const activeSession = observableValue<ITestSessionWithChat | undefined>(disposables, upcastPartial<ITestSessionWithChat>({
			resource: URI.parse('agent-host-test:/session'),
			workspace: constObservable(undefined),
		}));
		const itemsModel = new class extends mock<IAICustomizationItemsModel>() {
			override getCount() { return constObservable(1); }
			override getPluginCount() { return constObservable(2); }
		};
		const mcpServerCountService = new class extends mock<IAICustomizationMcpServerCountService>() {
			override readonly count = constObservable(3);
		};
		const toolsService = new class extends mock<ILanguageModelToolsService>() {
			override readonly toolSets = constObservable<readonly IToolSet[]>([]);
		};
		const toolEnablementService = new class extends mock<IAgentHostToolSetEnablementService>() {
			override observe() {
				return constObservable({ toolSets: new Map(), tools: new Map() });
			}
		};
		const harnessDescriptor = upcastPartial<IHarnessDescriptor>({ id: 'agent-host-test', label: 'Test', icon: Codicon.extensions });
		const harnessService = new class extends mock<ICustomizationHarnessService>() {
			override readonly activeHarness = constObservable('agent-host-test');
			override readonly availableHarnesses = constObservable([harnessDescriptor]);
			override getActiveDescriptor() { return harnessDescriptor; }
			override findHarnessById(id: string) { return id === harnessDescriptor.id ? harnessDescriptor : undefined; }
		};
		const customizationsChanged = disposables.add(new Emitter<void>());
		const refreshedHint = new DeferredPromise<ICustomizationMigrationHint | undefined>();
		const removedHint = new DeferredPromise<ICustomizationMigrationHint | undefined>();
		const migrationHint: ICustomizationMigrationHint = { migrationFlowId: 'flow', message: 'Migrations available', counts: [] };
		const ignoredGroupsSeen: ICustomizationMigrationIgnoredGroup[][] = [];
		const migrationResponses = [migrationHint, refreshedHint.p, removedHint.p];
		const migrationService = new class extends mock<ICustomizationMigrationService>() {
			override readonly onDidChangeCustomizations = customizationsChanged.event;
			override computeMigrationHint(_resource: URI, _token?: CancellationToken, ignoredGroups: readonly ICustomizationMigrationIgnoredGroup[] = []): Promise<ICustomizationMigrationHint | undefined> {
				ignoredGroupsSeen.push([...ignoredGroups]);
				return Promise.resolve(migrationResponses.shift() ?? (ignoredGroups.length > 0 ? undefined : migrationHint));
			}
		};
		const activeProjectRoot = constObservable(URI.file('/worktrees/one'));
		const storageService = disposables.add(new InMemoryStorageService());
		const skillsBadge = observableValue<string | undefined>(disposables, 'Skills to review.');
		disposables.add(aiCustomizationManagementSectionRegistry.registerBadge(AICustomizationManagementSection.Skills, () => skillsBadge));
		const state = disposables.add(new CustomizationsNavigationState(
			enabled,
			focusedSessionHostServiceOf(activeSession),
			itemsModel,
			mcpServerCountService,
			toolsService,
			toolEnablementService,
			harnessService,
			migrationService,
			new class extends mock<IConfigurationService>() {
				override readonly onDidChangeConfiguration = Event.None;
			},
			new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly activeProjectRoot = activeProjectRoot;
				override readonly managementSections = [AICustomizationManagementSection.Agents, AICustomizationManagementSection.Skills];
			},
			storageService,
			new class extends mock<ILogService>() { },
			telemetryInstantiationService(),
		));
		await Promise.resolve();

		const enabledState = {
			totalCount: state.totalCount.get(),
			migrationAvailable: state.migrationAvailable.get(),
			badge: state.badge.get(),
		};
		skillsBadge.set(undefined, undefined);
		const clearedBadgeState = state.badge.get();
		skillsBadge.set('Skills to review.', undefined);
		customizationsChanged.fire();
		const refreshingState = state.migrationAvailable.get();
		void refreshedHint.complete(migrationHint);
		await refreshedHint.p;
		await Promise.resolve();
		const refreshedState = state.migrationAvailable.get();
		customizationsChanged.fire();
		const removingState = state.migrationAvailable.get();
		void removedHint.complete(undefined);
		await removedHint.p;
		await Promise.resolve();
		const removedState = state.migrationAvailable.get();
		storeIgnoredCustomizationMigrationGroupKeys(storageService, new Set([
			getCustomizationMigrationGroupIgnoreKey(
				'agent-host-test',
				CustomizationMigrationCategoryId.PromptFiles,
				PromptsStorage.local,
				activeProjectRoot.get(),
			),
		]));
		await Promise.resolve();
		const ignoredState = state.migrationAvailable.get();
		storeIgnoredCustomizationMigrationGroupKeys(storageService, new Set());
		await Promise.resolve();
		const restoredState = state.migrationAvailable.get();
		enabled.set(false, undefined);

		assert.deepStrictEqual({
			enabledState,
			clearedBadgeState,
			refreshingState,
			refreshedState,
			removingState,
			removedState,
			ignoredState,
			restoredState,
			ignoredGroupsSeen,
			disabledState: {
				totalCount: state.totalCount.get(),
				migrationAvailable: state.migrationAvailable.get(),
				badge: state.badge.get(),
			},
		}, {
			enabledState: {
				totalCount: 9 + copilotCliToolCount,
				migrationAvailable: true,
				badge: 'Skills to review.',
			},
			clearedBadgeState: undefined,
			refreshingState: true,
			refreshedState: true,
			removingState: true,
			removedState: false,
			ignoredState: false,
			restoredState: true,
			ignoredGroupsSeen: [
				[],
				[],
				[],
				[{ type: CustomizationMigrationType.PromptFiles, storage: PromptsStorage.local }],
				[],
			],
			disabledState: {
				totalCount: 0,
				migrationAvailable: false,
				badge: undefined,
			},
		});
	});

	test('renders one focus target and prevents activation while disabled with an accessible explanation', async () => {
		let runCount = 0;
		let activationCount = 0;
		const action = disposables.add(new Action('test.customization', 'Customization', undefined, true, () => {
			runCount++;
		}));
		const item = disposables.add(new CustomizationLinkViewItem(
			action,
			{},
			{ id: 'sessions.customization.overview', label: 'Customization', icon: Codicon.settingsGear },
			new class extends mock<IAICustomizationItemsModel>() { },
			new class extends mock<IAICustomizationMcpServerCountService>() { },
			new class extends mock<ILanguageModelToolsService>() { },
			new class extends mock<IAgentHostToolSetEnablementService>() { },
			NullHoverService,
			telemetryInstantiationService(() => activationCount++),
			countHarness,
			new NullAgentHostCustomizationService(),
		));
		const container = mainWindow.document.createElement('div');
		item.render(container);
		const button = container.querySelector<HTMLElement>('.customization-link-button');
		button?.click();
		await Promise.resolve();
		action.enabled = false;
		button?.click();
		const disabled = { state: button?.getAttribute('aria-disabled'), label: button?.getAttribute('aria-label') };
		action.enabled = true;

		assert.deepStrictEqual({
			buttonCount: container.querySelectorAll('.customization-link-button').length,
			focusableCount: container.querySelectorAll('a, button').length,
			runCount,
			activationCount,
			disabled,
			restored: { state: button?.getAttribute('aria-disabled'), label: button?.getAttribute('aria-label') },
		}, {
			buttonCount: 1,
			focusableCount: 1,
			runCount: 1,
			activationCount: 1,
			disabled: { state: 'true', label: 'Customization. Choose a workspace or a chat before managing customizations.' },
			restored: { state: 'false', label: null },
		});
	});

	test('badges links to sections while their badge is set and the section is visible', () => {
		const section = AICustomizationManagementSection.Skills;
		const badge = observableValue<string | undefined>(disposables, 'Skills to review.');
		const hiddenSections = observableValue<readonly string[]>(disposables, []);
		disposables.add(aiCustomizationManagementSectionRegistry.registerBadge(section, () => badge));
		const hovers = new Set<{ readonly content: unknown }>();
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover(_target: HTMLElement, options: Parameters<IHoverService['setupDelayedHover']>[1]) {
				const hover = { content: (typeof options === 'function' ? options() : options).content };
				hovers.add(hover);
				return toDisposable(() => hovers.delete(hover));
			}
		};
		const instantiationService = telemetryInstantiationService();
		instantiationService.stub(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
			override readonly activeHarness = constObservable('test');
			override readonly availableHarnesses = hiddenSections.map(hidden => [upcastPartial<IHarnessDescriptor>({ id: 'test', hiddenSections: hidden })]);
			override findHarnessById(id: string) {
				return this.availableHarnesses.get().find(harness => harness.id === id);
			}
		});
		instantiationService.stub(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
			override readonly managementSections = [section];
		});
		const item = disposables.add(new CustomizationLinkViewItem(
			disposables.add(new Action('test.skills', 'Skills')),
			{},
			{ id: 'test.skills', label: 'Skills', icon: Codicon.lightbulb, section },
			new class extends mock<IAICustomizationItemsModel>() { },
			new class extends mock<IAICustomizationMcpServerCountService>() { },
			new class extends mock<ILanguageModelToolsService>() { },
			new class extends mock<IAgentHostToolSetEnablementService>() { },
			hoverService,
			instantiationService,
			countHarness,
			new NullAgentHostCustomizationService(),
		));
		const container = mainWindow.document.createElement('div');
		item.render(container);
		const badgeElement = container.querySelector<HTMLElement>('.customization-link-button .ai-customization-suggestion-badge');
		const readState = () => ({
			visible: badgeElement?.classList.contains('hidden') === false,
			ariaLabel: badgeElement?.getAttribute('aria-label'),
			hovers: [...hovers].map(hover => hover.content),
		});
		const shown = readState();
		hiddenSections.set([section], undefined);
		const hidden = readState();
		hiddenSections.set([], undefined);
		badge.set(undefined, undefined);

		assert.deepStrictEqual({ role: badgeElement?.getAttribute('role'), shown, hidden, cleared: readState() }, {
			role: 'img',
			shown: { visible: true, ariaLabel: 'Skills to review.', hovers: ['Skills to review.'] },
			hidden: { visible: false, ariaLabel: null, hovers: [] },
			cleared: { visible: false, ariaLabel: null, hovers: [] },
		});
	});

	test('shows the categories that the reduced section hides with More, hides them with Less, and remembers which was used last', async () => {
		const configurationService = new TestConfigurationService({
			[SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING]: SessionsSidebarCustomizationsCategories.All,
			[EXTENSIONS_AGENTS_WINDOW_MANAGEMENT]: true,
		});
		const instantiationService = workbenchInstantiationService({}, disposables);
		const storageService = instantiationService.get(IStorageService);
		// Each window, or restart, has its own context.
		const createWindow = () => {
			const contextKeyService = new ContextKeyService(configurationService);
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			const contribution = new CustomizationsToolbarContribution(
				new class extends mock<IActionViewItemService>() {
					override register() { return toDisposable(() => { }); }
				},
				new class extends mock<IInstantiationService>() { },
				new class extends mock<ICustomizationHarnessService>() {
					override readonly activeHarness = constObservable('vscode');
					override readonly availableHarnesses = constObservable<readonly IHarnessDescriptor[]>([]);
					override getActiveDescriptor() { return upcastPartial<IHarnessDescriptor>({ hiddenSections: [] }); }
				},
				contextKeyService,
				storageService,
			);
			return {
				offered: () => MenuRegistry.getMenuItems(Menus.SidebarCustomizations)
					.filter(item => contextKeyService.contextMatchesRules(item.when))
					.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
					.map(item => isIMenuItem(item) ? item.command.id : item.submenu.id),
				dispose: () => {
					contribution.dispose();
					contextKeyService.dispose();
				},
			};
		};
		const run = (id: string) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor));

		let window = createWindow();
		const all = window.offered();
		configurationService.setUserConfiguration(SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING, SessionsSidebarCustomizationsCategories.Reduced);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING]), affectsConfiguration: key => key === SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING }));
		const reduced = window.offered();
		await run(SHOW_MORE_CUSTOMIZATIONS_COMMAND_ID);
		const more = window.offered();
		window.dispose();
		window = createWindow();
		const moreAfterRestart = window.offered();
		await run(SHOW_LESS_CUSTOMIZATIONS_COMMAND_ID);
		const less = window.offered();
		window.dispose();
		window = createWindow();
		const lessAfterRestart = window.offered();
		window.dispose();

		const kept = [
			OPEN_AI_CUSTOMIZATIONS_COMMAND_ID,
			'sessions.customization.plugins',
			'sessions.customization.mcpServers',
			'sessions.customization.skills',
			'sessions.customization.instructions',
		];
		const hidden = [
			'sessions.customization.agents',
			'sessions.customization.hooks',
			'sessions.customization.tools',
			EXTENSIONS_VIEWLET_ID,
		];
		assert.deepStrictEqual({ all, reduced, more, moreAfterRestart, less, lessAfterRestart }, {
			all: [...kept, ...hidden],
			reduced: [...kept, SHOW_MORE_CUSTOMIZATIONS_COMMAND_ID],
			more: [...kept, ...hidden, SHOW_LESS_CUSTOMIZATIONS_COMMAND_ID],
			moreAfterRestart: [...kept, ...hidden, SHOW_LESS_CUSTOMIZATIONS_COMMAND_ID],
			less: [...kept, SHOW_MORE_CUSTOMIZATIONS_COMMAND_ID],
			lessAfterRestart: [...kept, SHOW_MORE_CUSTOMIZATIONS_COMMAND_ID],
		});
	});

	test('counts and badges the categories that More shows, and tells whether they are shown', async () => {
		const badge = observableValue<string | undefined>(disposables, undefined);
		disposables.add(aiCustomizationManagementSectionRegistry.registerBadge(AICustomizationManagementSection.Hooks, () => badge));
		const instantiationService = telemetryInstantiationService();
		instantiationService.stub(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
			override readonly activeHarness = constObservable('test');
			override readonly activeSessionResource = constObservable(URI.parse('test:/session'));
			override readonly availableHarnesses = constObservable([upcastPartial<IHarnessDescriptor>({ id: 'test', hiddenSections: [] })]);
			override findHarnessById(id: string) {
				return this.availableHarnesses.get().find(harness => harness.id === id);
			}
		});
		instantiationService.stub(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
			override readonly managementSections = [AICustomizationManagementSection.Skills, AICustomizationManagementSection.Agents, AICustomizationManagementSection.Hooks];
		});
		instantiationService.stub(IAICustomizationItemsModel, new class extends mock<IAICustomizationItemsModel>() {
			override getCount(section: ItemsModelSection) {
				return constObservable(section === AICustomizationManagementSection.Agents ? 2 : section === AICustomizationManagementSection.Hooks ? 3 : 30);
			}
			override async whenSectionLoaded(): Promise<void> { }
		});
		instantiationService.stub(IAICustomizationMcpServerCountService, new class extends mock<IAICustomizationMcpServerCountService>() { });
		instantiationService.stub(IAgentHostCustomizationService, new NullAgentHostCustomizationService());
		instantiationService.stub(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() { });
		instantiationService.stub(IAgentHostToolSetEnablementService, new class extends mock<IAgentHostToolSetEnablementService>() { });
		instantiationService.stub(IHoverService, NullHoverService);
		const moreConfigs = CUSTOMIZATION_ITEMS.filter(config => config.section === AICustomizationManagementSection.Agents || config.section === AICustomizationManagementSection.Hooks);
		const runs: string[] = [];
		const render = (expanded: boolean) => {
			const label = expanded ? 'Less' : 'More';
			const action = disposables.add(new Action(label, label, undefined, true, () => { runs.push(label); }));
			const item = disposables.add(instantiationService.createInstance(CustomizationsMoreViewItem, action, {}, expanded, moreConfigs));
			const container = mainWindow.document.createElement('div');
			item.render(container);
			return container.querySelector<HTMLElement>('.customization-link-button');
		};
		const more = render(false);
		const less = render(true);
		const readState = () => [more, less].map(button => ({
			count: button?.querySelector('.customization-count-display')?.textContent,
			badge: button?.querySelector('.ai-customization-suggestion-badge:not(.hidden)')?.getAttribute('aria-label'),
			expanded: button?.getAttribute('aria-expanded'),
		}));

		const withoutBadge = readState();
		badge.set('Hooks to review.', undefined);
		more?.click();
		less?.click();
		await Promise.resolve();

		assert.deepStrictEqual({ withoutBadge, withBadge: readState(), runs }, {
			withoutBadge: [
				{ count: '5', badge: undefined, expanded: 'false' },
				{ count: '', badge: undefined, expanded: 'true' },
			],
			withBadge: [
				{ count: '5', badge: 'Hooks to review.', expanded: 'false' },
				{ count: '', badge: undefined, expanded: 'true' },
			],
			runs: ['More', 'Less'],
		});
	});

	test('forwards ActionBar roving focus to the nested button', () => {
		const container = mainWindow.document.createElement('div');
		const createViewItem = (action: IAction) => new CustomizationLinkViewItem(
			action,
			{},
			{ id: action.id, label: action.label, icon: Codicon.settingsGear },
			new class extends mock<IAICustomizationItemsModel>() { },
			new class extends mock<IAICustomizationMcpServerCountService>() { },
			new class extends mock<ILanguageModelToolsService>() { },
			new class extends mock<IAgentHostToolSetEnablementService>() { },
			NullHoverService,
			telemetryInstantiationService(),
			countHarness,
			new NullAgentHostCustomizationService(),
		);
		const actionBar = disposables.add(new ActionBar(container, {
			actionViewItemProvider: action => createViewItem(action),
		}));
		const actions = [
			disposables.add(new Action('test.one', 'One')),
			disposables.add(new Action('test.two', 'Two')),
		];

		actionBar.push(actions);

		assert.deepStrictEqual({
			itemTabIndexes: Array.from(container.querySelectorAll<HTMLElement>('li'), element => element.tabIndex),
			buttonTabIndexes: Array.from(container.querySelectorAll<HTMLElement>('.customization-link-button'), element => element.tabIndex),
			focusableElements: Array.from(container.querySelectorAll<HTMLElement>('li, a, button')).filter(element => element.tabIndex === 0).length,
		}, {
			itemTabIndexes: [-1, -1],
			buttonTabIndexes: [0, -1],
			focusableElements: 1,
		});
	});
});
