/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import * as dom from '../../../../../../base/browser/dom.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, observableValue } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CustomizationType, type AgentCustomization } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { agentHostAgentPickerStorageKey, resolveAgentHostAgent } from '../../../../../../platform/agentHost/common/customAgents.js';
import { getAgentHostAgentPickerState } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostAgentSelection.js';
import { NullActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotification, Severity } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IChatWidget, IChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatSubmitRequestHandlerService, ChatSubmitRequestOutcome } from '../../../../../../workbench/contrib/chat/browser/chatSubmitRequestHandlerService.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatContextPickService } from '../../../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { ChatInputPart } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ChatContextKeys } from '../../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatMode, IChatMode, IChatModes } from '../../../../../../workbench/contrib/chat/common/chatModes.js';
import { INewSessionComposerService } from '../../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { IChatViewModel } from '../../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { IChatService } from '../../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ILifecycleService } from '../../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IWorkbenchEnvironmentService } from '../../../../../../workbench/services/environment/common/environmentService.js';
import { TestProductService, TestStorageService } from '../../../../../../workbench/test/common/workbenchTestServices.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IsPhoneLayoutContext, SessionProviderIdContext, SessionUsesCombinedConfigPickerContext } from '../../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IChat, ISession, SessionStatus } from '../../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING } from '../../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { AgentHostAgentPickerContribution, AgentHostModePickerActionViewItem, createAgentContextPick, isCustomAgentSelected } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostAgentPicker.js';
import { ModePicker } from '../../../../../../workbench/contrib/sessions/providers/copilotChatSessions/browser/modePicker.js';
import '../../browser/agentHostAgentPicker.contribution.js';
import '../../browser/agentHostSessionConfigPicker.contribution.js';
import '../../browser/mobile/mobileChatInputConfigPicker.contribution.js';
import '../../../../chat/browser/modelPicker.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { AGENT_PICKER_SPOTLIGHT_ID } from '../../../../../../workbench/contrib/chat/browser/onboarding/agentPickerSpotlight.js';
import { AgentsWindowUsage } from '../../../../../../workbench/contrib/chat/common/agentsWindowUsage.js';
import { CustomAgentUsage } from '../../../../../../workbench/contrib/chat/common/customAgentUsage.js';
import { onboardingScenarioRegistry } from '../../../../../../workbench/contrib/onboarding/common/onboardingRegistry.js';

suite('agentHostAgentPicker', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const alpha: AgentCustomization = { type: CustomizationType.Agent, id: 'agent://a', uri: 'agent://a', name: 'alpha' };
	const beta: AgentCustomization = { type: CustomizationType.Agent, id: 'agent://b', uri: 'agent://b', name: 'beta', description: 'b desc' };
	const agents: readonly AgentCustomization[] = [alpha, beta];

	test('intercepts only a bare /agent of a Copilot chat, leaving /agent <name> to the host', async () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		const resource = URI.parse('agent-host-copilotcli:/draft');
		const mode = observableValue<ReturnType<IChat['mode']['get']>>('agent', undefined);
		const chat = upcastPartial<IChat>({ resource, mode, harness: 'copilot' });
		const session = upcastPartial<ITestSessionWithChat>({
			resource, sessionId: 'draft', providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
			status: constObservable(SessionStatus.Untitled), activeChat: constObservable(chat),
		});
		const provider = upcastPartial<IAgentHostSessionsProvider>({
			id: LOCAL_AGENT_HOST_PROVIDER_ID,
			getCustomAgents: () => [], getCustomizations: () => [], onDidChangeCustomAgents: Event.None,
		});
		const providers = disposables.add(new SessionsProvidersService(upcastPartial<ILifecycleService>({ willShutdown: false })));
		disposables.add(providers.registerProvider(provider));
		const storage = disposables.add(new TestStorageService());
		const handlers = new ChatSubmitRequestHandlerService();
		const other = resource.with({ fragment: 'claude-peer' });
		disposables.add(new AgentHostAgentPickerContribution(
			new NullActionViewItemService(), focusedSessionHostServiceOf(constObservable(session)), providers,
			upcastPartial<IChatService>({ getSession: () => undefined }),
			upcastPartial<IChatWidgetService>({ getWidgetBySessionResource: () => undefined, onDidAddWidget: Event.None, onDidChangeFocusedSession: Event.None }),
			storage, new NullLogService(), configuration, context,
			upcastPartial<IChatContextPickService>({ registerChatContextItem: () => Disposable.None }),
			new TestExperimentTriggerTelemetryService(),
			upcastPartial<INewSessionComposerService>({ notifyUserAgentSelection: () => { } }),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }), TestProductService, handlers,
			upcastPartial<ISessionsManagementService>({
				getSessionForChatResource: resource => isEqual(resource, other)
					? { session, chat: { ...chat, resource: other, harness: 'claude' } } : undefined
			}),
			new TestNotificationService(),
		));

		const request = { sessionResource: resource, sessionId: session.sessionId, providerId: session.providerId };
		const named = await handlers.tryHandle({ ...request, input: '/agent alpha' });
		const nonCopilot = await handlers.tryHandle({ ...request, sessionResource: other, input: '/agent' });
		// No picker is rendered here, so the bare command is consumed with a warning instead of being sent.
		const bare = await handlers.tryHandle({ ...request, input: '/agent' });
		assert.deepStrictEqual({ named: named.outcome, nonCopilot: nonCopilot.outcome, bare: bare.outcome }, {
			named: ChatSubmitRequestOutcome.Continue,
			nonCopilot: ChatSubmitRequestOutcome.Continue,
			bare: ChatSubmitRequestOutcome.Cancelled,
		});
	});

	for (const status of [SessionStatus.Untitled, SessionStatus.Completed]) {
		test(`offers the shared spotlight for an eligible Agents-window composer (${status})`, async () => {
			const configuration = new TestConfigurationService({ [AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING]: true });
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const context = disposables.add(new ContextKeyService(configuration));
			const phone = IsPhoneLayoutContext.bindTo(context);
			const mode = observableValue<ReturnType<IChat['mode']['get']>>('agent', undefined);
			const resource = URI.parse('agent-host-copilot:/spotlight');
			const chat = upcastPartial<IChat>({ resource, mode });
			const session = upcastPartial<ITestSessionWithChat>({
				resource, sessionId: 'spotlight', providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
				status: constObservable(status), activeChat: constObservable(chat),
			});
			const root = dom.append(document.body, dom.$('div'));
			const button = dom.append(root, dom.$('button'));
			button.style.cssText = 'width: 28px; height: 28px;';
			disposables.add(toDisposable(() => root.remove()));
			const modes = observableValue('modes', upcastPartial<IChatModes>({ custom: [], onDidChange: Event.None }));
			const input = upcastPartial<ChatInputPart>({
				currentModeObs: derived(reader => ({ ...ChatMode.Agent, isBuiltin: true, id: mode.read(reader)?.id ?? ChatMode.Agent.id })),
				currentChatModesObs: modes,
				attachContextButtonElement: button,
				onDidChangeAttachContextButton: Event.None,
				onDidActivateAttachContext: Event.None,
			});
			const widget = upcastPartial<IChatWidget>({ domNode: root, visible: true, input, inputPart: input });
			const provider = upcastPartial<IAgentHostSessionsProvider>({
				id: LOCAL_AGENT_HOST_PROVIDER_ID,
				getCustomAgents: () => [], getCustomizations: () => [], onDidChangeCustomAgents: Event.None,
			});
			const providers = disposables.add(new SessionsProvidersService(upcastPartial<ILifecycleService>({ willShutdown: false })));
			disposables.add(providers.registerProvider(provider));
			const storage = disposables.add(new TestStorageService());
			new CustomAgentUsage(storage).recordUse();
			const usage = new AgentsWindowUsage(storage);
			usage.recordSessionCreated();
			usage.recordSessionCreated();
			disposables.add(new AgentHostAgentPickerContribution(
				new NullActionViewItemService(),
				focusedSessionHostServiceOf(constObservable(session)),
				providers,
				upcastPartial<IChatService>({ getSession: () => undefined }),
				upcastPartial<IChatWidgetService>({
					getWidgetBySessionResource: () => widget,
					onDidAddWidget: Event.None, onDidRemoveWidget: Event.None,
					onDidChangeWidgetVisibility: Event.None, onDidChangeFocusedSession: Event.None,
				}),
				storage, new NullLogService(), configuration, context,
				upcastPartial<IChatContextPickService>({ registerChatContextItem: () => Disposable.None }),
				new TestExperimentTriggerTelemetryService(),
				upcastPartial<INewSessionComposerService>({}),
				upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
				TestProductService,
				new ChatSubmitRequestHandlerService(),
				upcastPartial<ISessionsManagementService>({}),
				new TestNotificationService(),
			));
			const scenario = onboardingScenarioRegistry.getScenario(AGENT_PICKER_SPOTLIGHT_ID)!;
			const ready = () => scenario.trigger.kind === 'observable' && scenario.trigger.signal.get();
			const frame = () => new Promise<void>(resolve => disposables.add(dom.scheduleAtNextAnimationFrame(dom.getWindow(button), resolve)));
			await frame();
			const noCustomAgents = ready();
			modes.set(upcastPartial<IChatModes>({
				custom: [{ ...ChatMode.Agent, id: alpha.uri, isBuiltin: false }], onDidChange: Event.None,
			}), undefined);
			await frame();
			const newUser = ready();
			usage.recordSessionCreated();
			await frame();
			const defaultAgent = ready();
			mode.set({ id: alpha.uri, kind: 'agent' }, undefined);
			const customAgent = ready();
			mode.set(undefined, undefined);
			await frame();
			const returnedToDefault = ready();
			phone.set(true);
			const mobile = ready();
			phone.set(false);
			await frame();
			assert.deepStrictEqual({ noCustomAgents, newUser, defaultAgent, customAgent, returnedToDefault, mobile, desktop: ready() }, {
				noCustomAgents: false, newUser: false, defaultAgent: true, customAgent: false, returnedToDefault: true, mobile: false, desktop: true,
			});
		});
	}

	function controls(context: ContextKeyService, menu: MenuId): string[] {
		const ids = ['sessions.agentHost.agentPicker', 'sessions.agentHost.newSessionModePicker', 'sessions.modelPicker'];
		return MenuRegistry.getMenuItems(menu).filter(isIMenuItem)
			.filter(item => ids.includes(item.command.id) && context.contextMatchesRules(item.when))
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
			.map(item => item.command.id);
	}

	test('keeps the new-session agent in the session options', () => {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionProviderIdContext.bindTo(context).set(LOCAL_AGENT_HOST_PROVIDER_ID);
		IsPhoneLayoutContext.bindTo(context).set(false);
		ChatContextKeys.inAutomationsDialog.bindTo(context).set(false);
		assert.deepStrictEqual({ newSessionPrimary: controls(context, Menus.NewSessionChatInputToolbar), newSessionSecondary: controls(context, Menus.NewSessionControl) }, {
			newSessionPrimary: ['sessions.modelPicker'],
			newSessionSecondary: ['sessions.agentHost.agentPicker', 'sessions.agentHost.newSessionModePicker'],
		});
	});

	test('offers the Agent picker in Add Context only in the treatment, logging the trigger in both arms', async () => {
		const chat = URI.parse('agent-host-copilot:/chat');
		const session = upcastPartial<ITestSessionWithChat>({ activeChat: constObservable(upcastPartial<IChat>({ resource: chat })) });
		const opened: string[] = [];
		const evaluate = async (treatment: boolean, options: { eligible?: boolean; widgetChat?: URI } = {}) => {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			const pick = createAgentContextPick({
				getActiveSession: () => session,
				getActiveChat: () => session?.activeChat.get(),
				isEligible: () => options.eligible ?? true,
				openPicker: anchor => opened.push(anchor?.className ?? ''),
			}, new TestConfigurationService({ [AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING]: treatment }), telemetryService);
			const widget = upcastPartial<IChatWidget>({
				viewModel: upcastPartial<IChatViewModel>({ sessionResource: options.widgetChat ?? chat }),
				inputPart: upcastPartial<ChatInputPart>({ attachContextButtonElement: Object.assign(document.createElement('div'), { className: 'add-context' }) }),
			});
			const shown = await pick.isEnabled?.(widget);
			if (shown) {
				await pick.asAttachment(widget);
			}
			return { shown, triggers: telemetryService.triggers };
		};

		const trigger = `config.${AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING}`;
		assert.deepStrictEqual({
			control: await evaluate(false),
			treatment: await evaluate(true),
			ineligible: await evaluate(true, { eligible: false }),
			otherChat: await evaluate(true, { widgetChat: URI.parse('agent-host-copilot:/other') }),
			opened,
		}, {
			control: { shown: false, triggers: [trigger] },
			treatment: { shown: true, triggers: [trigger] },
			ineligible: { shown: false, triggers: [] },
			otherChat: { shown: false, triggers: [trigger] },
			opened: ['add-context'],
		});
	});

	test('routes the agent picker to the new session controls', () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionProviderIdContext.bindTo(context).set(LOCAL_AGENT_HOST_PROVIDER_ID);
		IsPhoneLayoutContext.bindTo(context).set(false);
		ChatContextKeys.inAutomationsDialog.bindTo(context).set(false);
		assert.deepStrictEqual({
			config: controls(context, Menus.NewSessionChatInputToolbar),
			control: controls(context, Menus.NewSessionControl),
		}, {
			config: ['sessions.modelPicker'],
			control: ['sessions.agentHost.agentPicker', 'sessions.agentHost.newSessionModePicker'],
		});
	});

	test('uses the same desktop and phone agent controls in the automation prompt', () => {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		const enabled = ChatContextKeys.enabled.bindTo(context);
		const inDialog = ChatContextKeys.inAutomationsDialog.bindTo(context);
		const phone = IsPhoneLayoutContext.bindTo(context);
		SessionProviderIdContext.bindTo(context).set(LOCAL_AGENT_HOST_PROVIDER_ID);
		SessionUsesCombinedConfigPickerContext.bindTo(context).set(true);
		enabled.set(true);
		inDialog.set(true);
		phone.set(false);
		const visible = () => MenuRegistry.getMenuItems(Menus.AutomationsDialogInputToolbar)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith('sessions.agentHost.') && context.contextMatchesRules(item.when))
			.map(item => item.command.id);
		const desktop = visible();
		phone.set(true);
		const mobile = visible();
		enabled.set(false);
		const disabled = visible();
		enabled.set(true);
		inDialog.set(false);
		assert.deepStrictEqual({ desktop, mobile, disabled, outsideDialog: visible() }, {
			desktop: ['sessions.agentHost.agentPicker'],
			mobile: ['sessions.agentHost.mobileChatInputConfigPicker'],
			disabled: [],
			outsideDialog: [],
		});
	});

	for (const status of [SessionStatus.Untitled, SessionStatus.InProgress, SessionStatus.Completed]) {
		test(`only keeps the current custom agent in the toolbar for session status ${status}`, () => {
			const mode = observableValue<ReturnType<ISession['mode']['get']>>('mode', { id: beta.uri, kind: 'agent' });
			const session = upcastPartial<ISession>({ resource: URI.parse('custom-host:/session'), mode, status: constObservable(status) });
			const selections: boolean[] = [];
			disposables.add(autorun(reader => selections.push(isCustomAgentSelected(session, reader))));
			mode.set({ id: ChatMode.Agent.id, kind: 'agent' }, undefined);
			mode.set({ id: alpha.uri, kind: 'agent' }, undefined);
			mode.set(undefined, undefined);

			assert.deepStrictEqual(selections, [true, false, true, false]);
		});
	}

	test('updates toolbar placement when a custom-agent draft graduates with the default agent', () => {
		const draft = upcastPartial<ISession>({ mode: constObservable({ id: alpha.uri, kind: 'agent' }), status: constObservable(SessionStatus.Untitled) });
		const committed = upcastPartial<ISession>({ mode: constObservable(undefined), status: constObservable(SessionStatus.Completed) });
		const session = observableValue<ISession | undefined>('session', undefined);
		const selections: boolean[] = [];
		disposables.add(autorun(reader => selections.push(isCustomAgentSelected(session.read(reader), reader))));
		session.set(draft, undefined);
		session.set(committed, undefined);

		assert.deepStrictEqual(selections, [false, true, false]);
	});

	test('returns focus to the input when the focused agent picker moves into Add Context', () => {
		const root = dom.append(document.body, dom.$('div'));
		disposables.add(toDisposable(() => root.remove()));
		const container = dom.append(root, dom.$('div'));
		const input = dom.append(root, dom.$('input'));
		const hidden = observableValue('hidden', false);
		let focusRestored = 0;
		const item = disposables.add(new AgentHostModePickerActionViewItem(upcastPartial<ModePicker>({
			render: element => dom.append(element, dom.$('button')),
			dispose: () => { },
		}), hidden, Disposable.None, () => {
			focusRestored++;
			input.focus();
		}));
		item.render(container);
		input.focus();
		hidden.set(true, undefined);
		hidden.set(false, undefined);
		container.querySelector('button')!.focus();
		hidden.set(true, undefined);

		assert.deepStrictEqual({ hidden: container.hidden, inert: container.inert, focused: document.activeElement === input, focusRestored }, {
			hidden: true,
			inert: true,
			focused: true,
			focusRestored: 1,
		});
	});

	for (const kind of agentHostConnectionKinds) {
		for (const [scheme, clientId, rememberedSource] of ([['agent-host-copilotcli', undefined], ['custom-host', undefined], ['custom-host', 'vscode'], ['custom-host', 'foreign']] as const).flatMap(([scheme, clientId]) => [[scheme, clientId, false], [scheme, clientId, true]] as const)) {
			test(`keeps the selection while the agent is unavailable (${scheme}, ${clientId ?? 'host'}, ${kind.name}, draft source: ${rememberedSource})`, async () => {
				const storage = disposables.add(new TestStorageService());
				const fromHost = (uri: URI) => kind.resourceUris.fromAgentHost(uri);
				const alpha = { ...agents[0], uri: 'file:///agents/alpha.agent.md' };
				const beta = { ...agents[1], uri: 'file:///agents/beta.agent.md' };
				const clientAlpha = kind.toClient(URI.parse(alpha.uri)).toString();
				const key = agentHostAgentPickerStorageKey(scheme);
				const rememberedUri = rememberedSource ? 'client-agent:/alpha' : alpha.uri;
				storage.store(key, rememberedUri, StorageScope.PROFILE, StorageTarget.MACHINE);
				const createSession = (id: string, agent: AgentCustomization | undefined, status: SessionStatus) => {
					const mode = observableValue<ReturnType<ISession['mode']['get']>>('mode', agent ? { id: kind.toClient(URI.parse(agent.uri)).toString(), kind: 'agent' } : undefined);
					const session = upcastPartial<ITestSessionWithChat>({
						sessionId: id,
						resource: URI.from({ scheme, path: `/${id}` }),
						providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
						status: constObservable(status),
						mode,
						// The picker reads the agent of the chat the host shows.
						activeChat: constObservable(upcastPartial<IChat>({ mode })),
					});
					return { session, mode };
				};
				const running = createSession('running', alpha, SessionStatus.Completed);
				const draft = createSession('draft', undefined, SessionStatus.Untitled);
				const sessions = new Map([['running', running], ['draft', draft]]);
				const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', running.session);
				let availableAgents: readonly AgentCustomization[] = [beta];
				const provider = upcastPartial<IAgentHostSessionsProvider>({
					id: LOCAL_AGENT_HOST_PROVIDER_ID,
					getCustomAgents: () => availableAgents,
					resolveCustomAgent: (_id, uri) => uri === clientAlpha || (rememberedSource && uri === rememberedUri) ? availableAgents.find(agent => agent.uri === alpha.uri) : undefined,
					getCustomizations: () => clientId !== undefined
						? [{ type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///client/plugin', name: 'Plugin', clientId, children: [...availableAgents] }]
						: [{ type: CustomizationType.Directory, id: 'agents', uri: 'file:///agents', name: 'Agents', contents: CustomizationType.Agent, enabled: true, writable: true, children: [...availableAgents] }],
					mapAgentHostResource: fromHost,
					onDidChangeCustomAgents: Event.None,
					setAgent: (id, agent) => sessions.get(id)?.mode.set(agent ? { id: agent.uri, kind: 'agent' } : undefined, undefined),
				});
				const configuration = new TestConfigurationService({ [AGENTS_PICKER_IN_ATTACH_CONTEXT_MENU_SETTING]: true });
				disposables.add(configuration.onDidChangeConfigurationEmitter);
				const providers = disposables.add(new SessionsProvidersService(upcastPartial<ILifecycleService>({ willShutdown: false })));
				disposables.add(providers.registerProvider(provider));
				// What it reports as the user's choice of agent.
				const userSelections: string[] = [];
				const handlers = new ChatSubmitRequestHandlerService();
				let warnings = 0;
				const request = { sessionResource: running.session.resource, input: 'draft' };
				const contribution = disposables.add(new AgentHostAgentPickerContribution(
					new NullActionViewItemService(),
					focusedSessionHostServiceOf(activeSession),
					providers,
					upcastPartial<IChatService>({ getSession: () => undefined }),
					upcastPartial<IChatWidgetService>({
						getWidgetBySessionResource: () => undefined,
						onDidAddWidget: Event.None,
						onDidChangeFocusedSession: Event.None,
					}),
					storage,
					new NullLogService(),
					configuration,
					disposables.add(new ContextKeyService(configuration)),
					upcastPartial<IChatContextPickService>({ registerChatContextItem: () => Disposable.None }),
					new TestExperimentTriggerTelemetryService(),
					upcastPartial<INewSessionComposerService>({ notifyUserAgentSelection: ({ sessionId, agent }) => userSelections.push(`${sessionId} ${agent?.uri ?? 'default'}`) }),
					upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }),
					TestProductService,
					handlers,
					upcastPartial<ISessionsManagementService>({
						getSessionForChatResource: resource => isEqual(resource, request.sessionResource)
							? { session: running.session, chat: running.session.activeChat.get()! } : undefined,
					}),
					new class extends TestNotificationService {
						override notify(notification: INotification) {
							warnings += Number(notification.severity === Severity.Warning);
							return super.notify(notification);
						}
					},
				));
				const snapshot = () => ({
					mode: activeSession.get()?.mode.get()?.id,
					remembered: storage.get(key, StorageScope.PROFILE),
				});
				const unavailable = (await handlers.tryHandle(request)).outcome;
				const whileMissing = snapshot();
				activeSession.set(draft.session, undefined);
				const beforeDiscovery = snapshot();
				availableAgents = [alpha, beta];
				const { agents: pickerAgents, toPickerUri } = getAgentHostAgentPickerState(draft.session.sessionId, provider);
				const restoreCandidate = resolveAgentHostAgent(pickerAgents, undefined, toPickerUri(rememberedUri))?.uri;
				const available = (await handlers.tryHandle(request)).outcome;
				const selectMode = Reflect.get(contribution, '_selectMode') as (mode: IChatMode, session: ISession | undefined, sessionsProvidersService: ISessionsProvidersService) => void;
				selectMode.call(contribution, upcastPartial<IChatMode>({ id: beta.uri, name: constObservable('Beta') }), draft.session, providers);
				selectMode.call(contribution, upcastPartial<IChatMode>({ id: ChatMode.Agent.id }), draft.session, providers);

				assert.deepStrictEqual({ whileMissing, beforeDiscovery, restoreCandidate, userSelections, unavailable, available, warnings }, {
					whileMissing: { mode: clientAlpha, remembered: rememberedUri },
					beforeDiscovery: { mode: undefined, remembered: rememberedUri },
					restoreCandidate: clientAlpha,
					userSelections: [`draft ${beta.uri}`, 'draft default'],
					unavailable: ChatSubmitRequestOutcome.Cancelled,
					available: ChatSubmitRequestOutcome.Continue,
					warnings: 1,
				});
			});
		}
	}

	suite('agentHostAgentPickerStorageKey', () => {
		test('builds a per-scheme storage key', () => {
			assert.strictEqual(
				agentHostAgentPickerStorageKey('agent-host-copilotcli'),
				'workbench.agentsession.agentHostAgentPicker.agent-host-copilotcli.selectedAgentUri',
			);
		});
	});

	suite('resolveAgentHostAgent', () => {
		test('returns the session-selected agent when its URI is in the list', () => {
			assert.deepStrictEqual(resolveAgentHostAgent(agents, 'agent://b', undefined), beta);
		});

		test('falls back to the stored URI when the session has no selection', () => {
			assert.strictEqual(resolveAgentHostAgent(agents, undefined, 'agent://a'), alpha);
		});

		test('returns undefined when neither session nor stored selection matches the list', () => {
			assert.strictEqual(resolveAgentHostAgent(agents, undefined, 'agent://missing'), undefined);
			assert.strictEqual(resolveAgentHostAgent(agents, 'agent://missing', undefined), undefined);
		});

		test('session selection wins over stored selection', () => {
			assert.deepStrictEqual(resolveAgentHostAgent(agents, 'agent://a', 'agent://b'), alpha);
		});

		test('falls through to stored URI when the session agent URI is not in the list', () => {
			// The session's recorded selection is no longer in the effective
			// agent list (e.g. the customization providing it was removed),
			// so the stored fallback is consulted.
			assert.deepStrictEqual(resolveAgentHostAgent(agents, 'agent://gone', 'agent://a'), alpha);
		});

		test('returns undefined for an empty agent list', () => {
			assert.strictEqual(resolveAgentHostAgent([], 'agent://a', 'agent://a'), undefined);
			assert.strictEqual(resolveAgentHostAgent([], undefined, undefined), undefined);
		});
	});
});
