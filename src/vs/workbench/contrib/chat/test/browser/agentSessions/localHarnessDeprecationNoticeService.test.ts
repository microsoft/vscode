/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { isMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { MarshalledId } from '../../../../../../base/common/marshallingIds.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import type { InitializeResult } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotification, INotificationHandle, INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, IManagedSettingsService, NullManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IAgentHostModelSourceStatusService } from '../../../browser/agentSessions/agentHost/agentHostModelSourceStatusService.js';
import { AgentSessionProviders, AgentSessionTarget } from '../../../browser/agentSessions/agentSessions.js';
import { IAgentSession, IAgentSessionsModel } from '../../../browser/agentSessions/agentSessionsModel.js';
import { IAgentSessionsService } from '../../../browser/agentSessions/agentSessionsService.js';
import { localHarnessMoveToCopilotCommandId, localHarnessOpenLinkCommandId, localHarnessSwitchToCopilotCommandId } from '../../../browser/agentSessions/localHarnessDeprecationNotice.js';
import { LocalHarnessDeprecationNoticeService, ResetLocalHarnessDeprecationNoticesAction } from '../../../browser/agentSessions/localHarnessDeprecationNoticeService.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { IChatHarnessSwitchFeedbackSurveyService } from '../../../browser/feedbackSurvey/chatHarnessSwitchFeedbackSurveyService.js';
import { ChatInputNotificationActionKind, IChatInputNotification, IChatInputNotificationContext, IChatInputNotificationModelState, IChatInputNotificationService, resolveChatInputNotificationBody } from '../../../browser/widget/input/chatInputNotificationService.js';
import { ChatInputPart } from '../../../browser/widget/input/chatInputPart.js';
import { IChatSessionsService, ResolvedChatSessionsExtensionPoint, SessionType } from '../../../common/chatSessionsService.js';
import { ChatConfiguration, CONTINUE_CHAT_IN_COPILOT_ACTION_ID } from '../../../common/constants.js';
import { ILanguageModelChatMetadata } from '../../../common/languageModels.js';
import { IChatModel } from '../../../common/model/chatModel.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { IChatViewModel } from '../../../common/model/chatViewModel.js';
import { createChatInputNotificationService } from './localModelTestUtils.js';

suite('LocalHarnessDeprecationNoticeService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const switchNotice = 'chat.localHarnessSwitchNotice';
	const migrationNotice = 'chat.localHarnessMigrationNotice';
	const organizationNotice = 'chat.localHarnessOrganizationNotice';
	const switchTreatment = 'config.chat.localHarnessSwitchNotice.enabled';
	const migrationTreatment = 'config.chat.localHarnessMigrationNotice.enabled';
	const inputUri = URI.parse('vscode-chat-input://input-1');
	const otherInputUri = URI.parse('vscode-chat-input://input-2');
	const localSession = LocalChatSessionUri.forSession('session-1');
	const otherLocalSession = LocalChatSessionUri.forSession('session-2');
	const copilotSession = URI.from({ scheme: SessionType.AgentHostCopilot, path: '/untitled-draft' });
	const byokModel: IChatInputNotificationModelState = {
		currentModel: { identifier: 'byok/model', metadata: upcastPartial<ILanguageModelChatMetadata>({ isBYOK: true }) },
		models: [],
	};

	interface IHarnessOptions {
		readonly switchNotice?: boolean;
		readonly migrationNotice?: boolean;
		readonly agentsWindow?: boolean;
		readonly remoteAuthority?: string;
		readonly canServeByok?: boolean;
		/** Whether the window offers the Copilot harness. */
		readonly copilotAvailable?: boolean;
		readonly policyRequiresCopilot?: boolean;
		readonly organizationDefaultsToLocal?: boolean;
		readonly aiHidden?: boolean;
		readonly archived?: boolean;
		/** Whether the agent host takes a conversation as history, which makes Move to Copilot a move. */
		readonly canImportConversation?: boolean;
		/** The input that asks the survey about a switch. */
		readonly surveyInput?: URI;
		/** Shared by the services of several windows. */
		readonly storageService?: IStorageService;
		/** The real service, which also keeps what an input dismissed. */
		readonly notificationService?: IChatInputNotificationService;
	}

	teardown(() => sinon.restore());

	/** A Local chat with requests, in the input that the notices are tested against. */
	function context(overrides: Partial<IChatInputNotificationContext> = {}): IChatInputNotificationContext {
		return {
			inputUri,
			sessionType: SessionType.Local,
			sessionResource: localSession,
			deferredNotificationsEnabled: true,
			isTransientChat: false,
			sessionStarted: true,
			modelState: { currentModel: undefined, models: [] },
			...overrides,
		};
	}

	function createHarness(options: IHarnessOptions = {}) {
		const notifications = new Map<string, IChatInputNotification>();
		const selections: AgentSessionTarget[] = [];
		const commands: { readonly id: string; readonly args: unknown[] }[] = [];
		const messages: { readonly severity: Severity; readonly message: string }[] = [];
		const requestInProgress = observableValue('requestInProgress', false);
		const initializeResult = observableValue<InitializeResult | undefined>('initializeResult', undefined);
		const onDidChangeAvailability = store.add(new Emitter<void>());
		const onDidChangeSurvey = store.add(new Emitter<void>());
		const opened: unknown[] = [];
		const events: { readonly eventName: string | undefined; readonly data: object | undefined }[] = [];
		const state = { refreshes: 0, pickerOpens: 0, harnessOffered: true, moveError: undefined as Error | undefined, surveyInput: options.surveyInput, copilotAvailable: options.copilotAvailable !== false, copilotHidden: false };

		const configurationService = new TestConfigurationService({
			[ChatConfiguration.LocalHarnessSwitchNoticeEnabled]: options.switchNotice ?? false,
			[ChatConfiguration.LocalHarnessMigrationNoticeEnabled]: options.migrationNotice ?? false,
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		if (options.organizationDefaultsToLocal) {
			sinon.stub(configurationService, 'inspect').callThrough().withArgs(ChatConfiguration.TemporaryDefaultToLocalHarness).returns({ policyValue: true });
		}
		const telemetryService = new class extends TestExperimentTriggerTelemetryService {
			override publicLog2(eventName?: string, data?: object): void {
				super.publicLog2(eventName, data);
				if (eventName !== 'experimentTrigger') {
					events.push({ eventName, data });
				}
			}
		}();
		const widget = upcastPartial<IChatWidget>({
			input: upcastPartial<ChatInputPart>({
				selectSessionTarget: (type: AgentSessionTarget) => {
					selections.push(type);
					return state.harnessOffered ? 'switched' : undefined;
				},
				openSessionTargetPicker: () => { state.pickerOpens++; },
			}),
			viewModel: upcastPartial<IChatViewModel>({ model: upcastPartial<IChatModel>({ sessionResource: localSession, requestInProgress }) }),
		});

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatInputNotificationService, options.notificationService ?? upcastPartial<IChatInputNotificationService>({
			setNotification: notification => { notifications.set(notification.id, notification); },
			deleteNotification: id => { notifications.delete(id); },
			refresh: () => { state.refreshes++; },
		}));
		instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
			override getWidgetByInputUri(uri: URI): IChatWidget | undefined {
				return uri.toString() === inputUri.toString() ? widget : undefined;
			}
		}());
		instantiationService.stub(IChatSessionsService, new class extends mock<IChatSessionsService>() {
			override readonly onDidChangeAvailability = onDidChangeAvailability.event;
			override getChatSessionContribution(type: string) {
				return type === SessionType.AgentHostCopilot && state.copilotAvailable ? upcastPartial<ResolvedChatSessionsExtensionPoint>({ type, hideFromSessionTypePicker: state.copilotHidden }) : undefined;
			}
		}());
		instantiationService.stub(IAgentSessionsService, upcastPartial<IAgentSessionsService>({
			model: upcastPartial<IAgentSessionsModel>({ onDidChangeSessions: Event.None }),
			getSession: () => upcastPartial<IAgentSession>({ isArchived: () => options.archived === true }),
		}));
		instantiationService.stub(IChatEntitlementService, upcastPartial<IChatEntitlementService>({
			sentiment: { hidden: options.aiHidden },
			onDidChangeSentiment: Event.None,
		}));
		instantiationService.stub(IChatHarnessSwitchFeedbackSurveyService, upcastPartial<IChatHarnessSwitchFeedbackSurveyService>({
			onDidChange: onDidChangeSurvey.event,
			isAsking: uri => isEqual(uri, state.surveyInput),
		}));
		instantiationService.stub(IStorageService, options.storageService ?? store.add(new InMemoryStorageService()));
		instantiationService.stub(IAgentHostModelSourceStatusService, upcastPartial<IAgentHostModelSourceStatusService>({
			onDidChange: Event.None,
			canServe: () => options.canServeByok === true,
		}));
		instantiationService.stub(IAgentHostService, upcastPartial<IAgentHostService>({
			supportsConversationImport: options.canImportConversation !== false,
			initializeResult,
		}));
		instantiationService.stub(IManagedSettingsService, new class extends NullManagedSettingsService {
			override getManagedSettingValue(key: string) {
				return options.policyRequiresCopilot && key === COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY ? false : undefined;
			}
		}());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({
			isSessionsWindow: options.agentsWindow === true,
			remoteAuthority: options.remoteAuthority,
		}));
		instantiationService.stub(ITelemetryService, telemetryService);
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				commands.push({ id, args });
				if (state.moveError) {
					throw state.moveError;
				}
				return undefined;
			}
		}());
		instantiationService.stub(IOpenerService, upcastPartial<IOpenerService>({
			open: async (target, openOptions) => {
				opened.push({ target: target.toString(), openOptions });
				return true;
			},
		}));
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override notify(notification: INotification): INotificationHandle {
				messages.push({ severity: notification.severity, message: notification.message instanceof Error ? notification.message.message : String(notification.message) });
				return super.notify(notification);
			}
		}());

		const service = store.add(instantiationService.createInstance(LocalHarnessDeprecationNoticeService));
		const body = (id: string, input: IChatInputNotificationContext) => {
			const notification = notifications.get(id);
			return notification && resolveChatInputNotificationBody(notification, input, error => { throw error; });
		};
		return {
			service, notifications, selections, commands, messages, opened, events, requestInProgress, initializeResult, state, configurationService, onDidChangeAvailability,
			triggers: telemetryService.triggers,
			shows: (id: string, input: IChatInputNotificationContext) => !!body(id, input),
			/** Dismisses the notice with its X, which also hides it in the inputs of this window until it is set again. */
			dismiss: (id: string) => notifications.get(id)?.onDismiss?.(),
			closeSurvey: () => {
				state.surveyInput = undefined;
				onDidChangeSurvey.fire();
			},
			reset: () => instantiationService.invokeFunction(accessor => new ResetLocalHarnessDeprecationNoticesAction().run(accessor)),
			actions: (id: string, input: IChatInputNotificationContext) => body(id, input)?.actions.map(action => action.label),
			/** What the notice says and offers in `input`, as the user reads it. */
			offer: (id: string, input: IChatInputNotificationContext) => {
				const resolved = body(id, input);
				const action = resolved?.actions[0];
				assert.ok(action && isMarkdownString(resolved.description));
				const rendered = store.add(renderMarkdown(resolved.description));
				return { description: rendered.element.textContent, label: action.label, tooltip: action.tooltip, telemetryActionId: action.telemetryActionId };
			},
			/** Runs a trusted command link as the opener of rendered Markdown does. */
			openCommandLink: async (href: string) => {
				const uri = URI.parse(href);
				const command = CommandsRegistry.getCommand(uri.path);
				assert.ok(command);
				const args: unknown[] = JSON.parse(decodeURIComponent(uri.query));
				await instantiationService.invokeFunction(accessor => command.handler(accessor, ...args));
			},
			/** Runs the action of the notice as the input showing `input` would. */
			runAction: async (id: string, input: IChatInputNotificationContext) => {
				const action = body(id, input)?.actions[0];
				assert.ok(action?.kind === ChatInputNotificationActionKind.Command);
				const command = CommandsRegistry.getCommand(action.commandId);
				assert.ok(command);
				await instantiationService.invokeFunction(accessor => command.handler(accessor, ...action.commandArgs ?? []));
			},
		};
	}

	test('shows the switch notice in the chat that the switch opened, and switches back to the harness it left', async () => {
		const h = createHarness({ switchNotice: true });
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
		const newChat = context({ sessionStarted: false });
		const beforeShown = {
			copilotChatBeforeTheSwitchLands: h.shows(switchNotice, context({ sessionType: SessionType.AgentHostCopilot, sessionResource: copilotSession, sessionStarted: false })),
			// The input names the Local harness before it holds the chat that the switch opens.
			localHarnessNamedBeforeItsChat: h.shows(switchNotice, context({ sessionResource: copilotSession, sessionStarted: false })),
			otherInput: h.shows(switchNotice, { ...newChat, inputUri: otherInputUri }),
			newLocalChat: h.shows(switchNotice, newChat),
		};
		const afterShown = {
			sameChat: h.shows(switchNotice, newChat),
			laterLocalChat: h.shows(switchNotice, context({ sessionStarted: false, sessionResource: otherLocalSession })),
			afterFirstRequest: h.shows(switchNotice, context()),
		};
		await h.runAction(switchNotice, newChat);
		h.state.harnessOffered = false;
		await h.runAction(switchNotice, newChat);

		assert.deepStrictEqual({ beforeShown, afterShown, selections: h.selections, pickerOpens: h.state.pickerOpens }, {
			beforeShown: { copilotChatBeforeTheSwitchLands: false, localHarnessNamedBeforeItsChat: false, otherInput: false, newLocalChat: true },
			afterShown: { sameChat: true, laterLocalChat: false, afterFirstRequest: false },
			selections: [AgentSessionProviders.AgentHostCopilot, AgentSessionProviders.AgentHostCopilot],
			pickerOpens: 1,
		});
	});

	test('offers to switch back only while the window offers the harness that the user left', () => {
		const newChat = context({ sessionStarted: false });
		const h = createHarness({ switchNotice: true });
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
		const shown = () => h.shows(switchNotice, newChat);
		const offered = shown();
		// The harness leaves the window, as when its agent host disconnects.
		h.state.copilotAvailable = false;
		h.onDidChangeAvailability.fire();
		const gone = shown();
		h.state.copilotAvailable = true;
		h.state.copilotHidden = true;
		h.onDidChangeAvailability.fire();
		const hiddenFromThePicker = shown();
		h.state.copilotHidden = false;
		h.onDidChangeAvailability.fire();
		const back = shown();
		// A harness that the window does not have.
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.Background);
		const neverOffered = createHarness({ switchNotice: true, copilotAvailable: false });
		neverOffered.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);

		assert.deepStrictEqual({
			offered, gone, hiddenFromThePicker, back,
			otherHarness: shown(),
			refreshes: h.state.refreshes,
			neverOffered: { shown: neverOffered.shows(switchNotice, newChat), triggers: neverOffered.triggers },
		}, {
			offered: true, gone: false, hiddenFromThePicker: false, back: true,
			otherHarness: false,
			refreshes: 3,
			// No arm shows the notice there, so the experiment does not trigger.
			neverOffered: { shown: false, triggers: [] },
		});
	});

	test('offers to move Local chats that have requests, where Copilot can take them', () => {
		const shows = (options: IHarnessOptions = {}, overrides: Partial<IChatInputNotificationContext> = {}) =>
			createHarness({ migrationNotice: true, ...options }).shows(migrationNotice, context(overrides));

		assert.deepStrictEqual({
			chatWithRequests: shows(),
			newChat: shows({}, { sessionStarted: false }),
			transientChat: shows({}, { isTransientChat: true }),
			copilotChat: shows({}, { sessionType: SessionType.AgentHostCopilot, sessionResource: copilotSession }),
			pendingDelegation: shows({}, { sessionType: SessionType.AgentHostCopilot }),
			archived: shows({ archived: true }),
			copilotNotOffered: shows({ copilotAvailable: false }),
			policyRequiresCopilot: shows({ policyRequiresCopilot: true }),
			organizationDefaultsToLocal: shows({ organizationDefaultsToLocal: true }),
			aiHidden: shows({ aiHidden: true }),
			byokModel: shows({}, { modelState: byokModel }),
			byokModelInRemoteWindow: shows({ remoteAuthority: 'ssh-remote+host' }, { modelState: byokModel }),
			byokModelServedByRemoteHost: shows({ remoteAuthority: 'ssh-remote+host', canServeByok: true }, { modelState: byokModel }),
			copilotModelInRemoteWindow: shows({ remoteAuthority: 'ssh-remote+host' }),
		}, {
			chatWithRequests: true,
			newChat: false,
			transientChat: false,
			copilotChat: false,
			pendingDelegation: false,
			archived: false,
			copilotNotOffered: false,
			policyRequiresCopilot: false,
			organizationDefaultsToLocal: false,
			aiHidden: false,
			byokModel: true,
			byokModelInRemoteWindow: false,
			byokModelServedByRemoteHost: true,
			copilotModelInRemoteWindow: true,
		});
	});

	for (const enabled of [true, false]) {
		test(`triggers both experiments where a notice would show, whether or not it is enabled (enabled=${enabled})`, () => {
			const h = createHarness({ switchNotice: enabled, migrationNotice: enabled });
			h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
			const newChat = context({ sessionStarted: false });
			const ineligible = [
				h.shows(switchNotice, { ...newChat, isTransientChat: true }),
				h.shows(migrationNotice, context({ isTransientChat: true })),
				h.shows(migrationNotice, newChat),
			];
			const triggersWhileIneligible = [...h.triggers];

			assert.deepStrictEqual({
				ineligible,
				triggersWhileIneligible,
				shown: [h.shows(switchNotice, newChat), h.shows(migrationNotice, context())],
				triggers: h.triggers,
			}, {
				ineligible: [false, false, false],
				triggersWhileIneligible: [],
				shown: [enabled, enabled],
				triggers: [switchTreatment, migrationTreatment],
			});
		});
	}

	test('in an organization that keeps the Local harness as the default, offers to switch new chats and to move chats with requests', async () => {
		const organization: IHarnessOptions = { switchNotice: true, migrationNotice: true, organizationDefaultsToLocal: true };
		const newChat = context({ sessionStarted: false });
		const actions = (options: IHarnessOptions, input = context()) => createHarness({ ...organization, ...options }).actions(organizationNotice, input);

		const h = createHarness(organization);
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
		const switchNoticeShown = h.shows(switchNotice, newChat);
		await h.runAction(organizationNotice, newChat);
		await h.runAction(organizationNotice, context());

		assert.deepStrictEqual({
			newChat: h.actions(organizationNotice, newChat),
			chatWithRequests: h.actions(organizationNotice, context()),
			switchNoticeShown,
			selections: h.selections,
			commands: h.commands,
			triggers: h.triggers,
			followsTheSettingOfEachMoment: {
				onlySwitchNotice: [actions({ migrationNotice: false }, newChat), actions({ migrationNotice: false })],
				onlyMigrationNotice: [actions({ switchNotice: false }, newChat), actions({ switchNotice: false })],
			},
			elsewhere: {
				copilotNotOffered: [actions({ copilotAvailable: false }, newChat), actions({ copilotAvailable: false })],
				organizationRequiresCopilot: actions({ policyRequiresCopilot: true }),
				organizationHasNoDefault: actions({ organizationDefaultsToLocal: false }),
			},
		}, {
			newChat: ['Switch to Copilot'],
			chatWithRequests: ['Move to Copilot'],
			switchNoticeShown: false,
			selections: [SessionType.AgentHostCopilot],
			commands: [{ id: CONTINUE_CHAT_IN_COPILOT_ACTION_ID, args: [{ $mid: MarshalledId.ChatViewContext, sessionResource: localSession, inputUri }] }],
			triggers: [switchTreatment, migrationTreatment],
			followsTheSettingOfEachMoment: {
				onlySwitchNotice: [['Switch to Copilot'], undefined],
				onlyMigrationNotice: [undefined, ['Move to Copilot']],
			},
			elsewhere: { copilotNotOffered: [undefined, undefined], organizationRequiresCopilot: undefined, organizationHasNoDefault: undefined },
		});
	});

	test('waits for the survey that asks about the switch in its input', () => {
		const organization: IHarnessOptions = { organizationDefaultsToLocal: true };
		const newChat = context({ sessionStarted: false });
		const run = (id: string, input: IChatInputNotificationContext, options: IHarnessOptions = {}) => {
			const create = (surveyInput: URI) => {
				const h = createHarness({ switchNotice: true, migrationNotice: true, surveyInput, ...options });
				h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
				return h;
			};
			const h = create(inputUri);
			const asking = { shown: h.shows(id, input), triggers: [...h.triggers], refreshes: h.state.refreshes };
			h.closeSurvey();
			return {
				asking,
				closed: { shown: h.shows(id, input), triggers: h.triggers, refreshes: h.state.refreshes },
				surveyOfOtherInput: create(otherInputUri).shows(id, input),
			};
		};

		const expected = (treatment: string) => ({
			asking: { shown: false, triggers: [], refreshes: 0 },
			closed: { shown: true, triggers: [treatment], refreshes: 1 },
			surveyOfOtherInput: true,
		});
		// The input shows another new Local harness chat before the survey is dismissed.
		const h = createHarness({ switchNotice: true, surveyInput: inputUri });
		const otherNewChat = context({ sessionStarted: false, sessionResource: otherLocalSession });
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
		const whileAsking = [h.shows(switchNotice, newChat), h.shows(switchNotice, otherNewChat)];
		h.closeSurvey();

		assert.deepStrictEqual({
			switchNotice: run(switchNotice, newChat),
			migrationNotice: run(migrationNotice, context()),
			organizationNoticeOfNewChat: run(organizationNotice, newChat, organization),
			organizationNoticeOfChatWithRequests: run(organizationNotice, context(), organization),
			switchNoticeStaysWithTheChatOfTheSwitch: { whileAsking, otherChat: h.shows(switchNotice, otherNewChat), chatOfTheSwitch: h.shows(switchNotice, newChat) },
		}, {
			switchNotice: expected(switchTreatment),
			migrationNotice: expected(migrationTreatment),
			organizationNoticeOfNewChat: expected(switchTreatment),
			organizationNoticeOfChatWithRequests: expected(migrationTreatment),
			switchNoticeStaysWithTheChatOfTheSwitch: { whileAsking: [false, false], otherChat: false, chatOfTheSwitch: true },
		});
	});

	test('a dismissed notice stays away in every window and after a restart, until it is reset', () => {
		const storageService = store.add(new InMemoryStorageService());
		const options: IHarnessOptions = { switchNotice: true, migrationNotice: true, storageService };
		const newChat = context({ sessionStarted: false });
		const shown = (h: ReturnType<typeof createHarness>) => {
			// A later switch offers its notice again.
			h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
			return { switchNotice: h.shows(switchNotice, newChat), migrationNotice: h.shows(migrationNotice, context()) };
		};
		const window = createHarness(options);
		const otherWindow = createHarness(options);
		const before = [shown(window), shown(otherWindow)];
		window.dismiss(migrationNotice);
		const restarted = createHarness(options);
		const dismissed = [shown(window), shown(otherWindow), shown(restarted)];
		const refreshesOfOtherWindow = otherWindow.state.refreshes;
		otherWindow.dismiss(switchNotice);
		const bothDismissed = [shown(window), shown(otherWindow)];
		window.reset();

		const all = { switchNotice: true, migrationNotice: true };
		const onlySwitch = { switchNotice: true, migrationNotice: false };
		const none = { switchNotice: false, migrationNotice: false };
		assert.deepStrictEqual({
			before, dismissed, refreshesOfOtherWindow, bothDismissed,
			triggersAfterRestart: restarted.triggers,
			reset: [shown(window), shown(otherWindow)],
			organizationNotice: (() => {
				const organization = createHarness({ ...options, organizationDefaultsToLocal: true, storageService: store.add(new InMemoryStorageService()) });
				organization.dismiss(organizationNotice);
				return [organization.shows(organizationNotice, newChat), organization.shows(organizationNotice, context())];
			})(),
		}, {
			before: [all, all],
			dismissed: [onlySwitch, onlySwitch, onlySwitch],
			refreshesOfOtherWindow: 1,
			bothDismissed: [none, none],
			// Only an arm that shows a notice can dismiss it, so a dismissed notice still triggers its experiment.
			triggersAfterRestart: [switchTreatment, migrationTreatment],
			reset: [all, all],
			organizationNotice: [false, false],
		});
	});

	test('resetting the notices offers a dismissed switch notice again, in the chat of its switch', () => {
		const notificationService = store.add(createChatInputNotificationService());
		const h = createHarness({ switchNotice: true, notificationService });
		const newChat = context({ sessionStarted: false });
		const otherNewChat = context({ sessionStarted: false, sessionResource: otherLocalSession });
		/** The notice that an input shows, as its widget asks the service for it. */
		const shown = (input: IChatInputNotificationContext) => notificationService.getActiveNotification(notification => !!resolveChatInputNotificationBody(notification, input, error => { throw error; }))?.id;
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
		const beforeDismissal = shown(newChat);
		notificationService.dismissNotification(switchNotice);
		const dismissed = shown(newChat);
		h.reset();

		assert.deepStrictEqual({ beforeDismissal, dismissed, reset: shown(newChat), otherChat: shown(otherNewChat) }, {
			beforeDismissal: switchNotice, dismissed: undefined, reset: switchNotice, otherChat: undefined,
		});
	});

	test('every notice ends with the same two links, and reports each one that is opened', async () => {
		const h = createHarness();
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);
		const notices: Record<string, unknown> = {};
		for (const id of [switchNotice, migrationNotice, organizationNotice]) {
			const description = h.notifications.get(id)?.description;
			assert.ok(isMarkdownString(description));
			const hrefs: string[] = [];
			const rendered = store.add(renderMarkdown(description, { actionHandler: href => { hrefs.push(href); } }));
			const links = [...rendered.element.querySelectorAll('a')];
			const opensBefore = h.opened.length;
			for (const link of links) {
				link.click();
			}
			for (const href of hrefs) {
				await h.openCommandLink(href);
			}
			notices[id] = {
				text: rendered.element.textContent,
				links: links.map(link => link.textContent),
				trusted: description.isTrusted,
				opened: h.opened.slice(opensBefore),
			};
		}
		const eventsOfLinks = [...h.events];
		// Anything else than a link of a notice opens nothing.
		await h.openCommandLink(`command:${localHarnessOpenLinkCommandId}?${encodeURIComponent(JSON.stringify(['localHarnessSwitchNotice', 'https://example.com']))}`);
		await h.openCommandLink(`command:${localHarnessOpenLinkCommandId}?${encodeURIComponent(JSON.stringify(['unknown', 'learnMore']))}`);

		const links = ['Learn more', 'Report an issue'];
		const trusted = { enabledCommands: [localHarnessOpenLinkCommandId] };
		const open = (target: string) => ({ target, openOptions: { openExternal: true } });
		const event = (noticeId: string, link: string) => ({ eventName: 'localHarnessDeprecationNoticeLinkOpened', data: { noticeId, link } });
		assert.deepStrictEqual({ notices, eventsOfLinks, events: h.events.length, opened: h.opened.length }, {
			notices: {
				[switchNotice]: {
					text: 'The Local harness will be removed in a future release. With the Copilot harness, your agents still run on your machine by default. Switch back anytime, and tell us if anything is missing. Learn more · Report an issue',
					links, trusted,
					opened: [open('https://aka.ms/vscode-copilot-harness'), open('https://github.com/microsoft/vscode/issues')],
				},
				[migrationNotice]: {
					text: 'The Local harness will be removed in a future release. Move this chat to the Copilot harness, where your agents still run on your machine by default. Learn more · Report an issue',
					links, trusted,
					opened: [open('https://aka.ms/vscode-copilot-harness'), open('https://github.com/microsoft/vscode/issues')],
				},
				[organizationNotice]: {
					text: 'Your organization keeps the Local harness as the default for now. It will be removed in a future release and replaced by the Copilot harness, where your agents still run on your machine by default. Learn more · Report an issue',
					links, trusted,
					opened: [open('https://aka.ms/vscode-copilot-harness-policy'), open('https://github.com/microsoft/vscode/issues')],
				},
			},
			eventsOfLinks: [
				event('localHarnessSwitchNotice', 'learnMore'), event('localHarnessSwitchNotice', 'reportIssue'),
				event('localHarnessMigrationNotice', 'learnMore'), event('localHarnessMigrationNotice', 'reportIssue'),
				event('localHarnessOrganizationNotice', 'learnMore'), event('localHarnessOrganizationNotice', 'reportIssue'),
			],
			events: 6,
			opened: 6,
		});
	});

	test('names the action of a chat with requests by what the agent host can do with its conversation', () => {
		const offer = (id: string, options: IHarnessOptions) => createHarness({ migrationNotice: true, ...options }).offer(id, context());

		const links = 'Learn more · Report an issue';
		const move = {
			label: 'Move to Copilot',
			tooltip: 'Keep your conversation and draft in the Copilot harness, then archive this chat. Nothing will be sent automatically.',
			telemetryActionId: 'moveToCopilot',
		};
		const attach = {
			label: 'Continue in Copilot',
			tooltip: 'Start a new Copilot harness chat with this conversation attached as context and your draft. This chat stays available. Nothing will be sent automatically.',
			telemetryActionId: 'continueInCopilot',
		};
		const organizationDescription = `Your organization keeps the Local harness as the default for now. It will be removed in a future release and replaced by the Copilot harness, where your agents still run on your machine by default. ${links}`;
		assert.deepStrictEqual({
			takesHistory: offer(migrationNotice, {}),
			takesTranscript: offer(migrationNotice, { canImportConversation: false }),
			organizationTakesHistory: offer(organizationNotice, { organizationDefaultsToLocal: true }),
			organizationTakesTranscript: offer(organizationNotice, { organizationDefaultsToLocal: true, canImportConversation: false }),
		}, {
			takesHistory: { description: `The Local harness will be removed in a future release. Move this chat to the Copilot harness, where your agents still run on your machine by default. ${links}`, ...move },
			takesTranscript: { description: `The Local harness will be removed in a future release. Continue this chat in the Copilot harness, where your agents still run on your machine by default. ${links}`, ...attach },
			organizationTakesHistory: { description: organizationDescription, ...move },
			organizationTakesTranscript: { description: organizationDescription, ...attach },
		});
	});

	test('Move to Copilot moves the chat of its input, and tells why it could not', async () => {
		const h = createHarness({ migrationNotice: true });
		h.requestInProgress.set(true, undefined);
		await h.runAction(migrationNotice, context());
		h.requestInProgress.set(false, undefined);
		await h.runAction(migrationNotice, context());
		h.state.moveError = new Error('Couldn\'t move this chat to Copilot.');
		await h.runAction(migrationNotice, context());
		h.state.moveError = new CancellationError();
		await h.runAction(migrationNotice, context());
		// The input moved on to another chat since the notice rendered.
		await h.runAction(migrationNotice, context({ sessionResource: otherLocalSession }));

		const move = { id: CONTINUE_CHAT_IN_COPILOT_ACTION_ID, args: [{ $mid: MarshalledId.ChatViewContext, sessionResource: localSession, inputUri }] };
		assert.deepStrictEqual({ commands: h.commands, messages: h.messages }, {
			commands: [move, move, move],
			messages: [
				{ severity: Severity.Info, message: 'Wait for the response to finish before moving this chat to Copilot.' },
				{ severity: Severity.Error, message: 'Couldn\'t move this chat to Copilot.' },
			],
		});
	});

	test('re-evaluates the inputs when a setting of a notice, the default of the organization, the availability of the Copilot harness or what the agent host supports changes', () => {
		const h = createHarness();
		const change = (key: string) => h.configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (affected: string) => affected === key }));
		change('chat.unrelated');
		change(ChatConfiguration.LocalHarnessSwitchNoticeEnabled);
		change(ChatConfiguration.LocalHarnessMigrationNoticeEnabled);
		change(ChatConfiguration.TemporaryDefaultToLocalHarness);
		h.onDidChangeAvailability.fire();
		h.initializeResult.set(upcastPartial<InitializeResult>({}), undefined);

		assert.strictEqual(h.state.refreshes, 5);
	});

	test('stays out of the Agents window', () => {
		const h = createHarness({ agentsWindow: true, switchNotice: true, migrationNotice: true });
		h.service.showSwitchNotice(inputUri, AgentSessionProviders.AgentHostCopilot);

		assert.deepStrictEqual({
			notifications: [...h.notifications.keys()],
			commands: [localHarnessSwitchToCopilotCommandId, localHarnessMoveToCopilotCommandId, localHarnessOpenLinkCommandId].map(id => CommandsRegistry.getCommand(id)),
		}, { notifications: [], commands: [undefined, undefined, undefined] });
	});
});
