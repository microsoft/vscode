/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isCancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Categories } from '../../../../../platform/action/common/actionCommonCategories.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IManagedSettingsService, isTemporaryDefaultToLocalHarnessEnabled, requiresCopilotAgentHost } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IChatViewTitleActionContext } from '../../common/actions/chatActions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { getAddModelsUnavailableReason, IChatSessionsService, localChatSessionType, SessionType } from '../../common/chatSessionsService.js';
import { ChatConfiguration, CONTINUE_CHAT_IN_COPILOT_ACTION_ID } from '../../common/constants.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { IChatWidgetService } from '../chat.js';
import { IChatHarnessSwitchFeedbackSurveyService } from '../feedbackSurvey/chatHarnessSwitchFeedbackSurveyService.js';
import { addDismissedNotificationId, ChatInputNotificationSeverity, IChatInputNotification, IChatInputNotificationContext, IChatInputNotificationService, readDismissedNotificationIds } from '../widget/input/chatInputNotificationService.js';
import { IAgentHostModelSourceStatusService } from './agentHost/agentHostModelSourceStatusService.js';
import type { AgentSessionTarget } from './agentSessions.js';
import { IAgentSessionsService } from './agentSessionsService.js';
import { getLocalHarnessDeprecationNoticeLinkUrl, getLocalHarnessMigrationNoticeContent, getLocalHarnessOrganizationNoticeContent, getLocalHarnessSwitchNoticeContent, ILocalHarnessDeprecationNoticeService, LocalHarnessDeprecationNotice, localHarnessMoveToCopilotCommandId, localHarnessOpenLinkCommandId, localHarnessSwitchToCopilotCommandId } from './localHarnessDeprecationNotice.js';

const SWITCH_NOTICE_ID = 'chat.localHarnessSwitchNotice';
const MIGRATION_NOTICE_ID = 'chat.localHarnessMigrationNotice';
const ORGANIZATION_NOTICE_ID = 'chat.localHarnessOrganizationNotice';
/** The notices that the user dismissed, kept as the other dismissed banners are: for every window, and across restarts. */
const DISMISSED_STORAGE_KEY = 'chat.dismissedLocalHarnessDeprecationNotices';

type LocalHarnessDeprecationNoticeLinkOpenedEvent = {
	noticeId: string;
	link: string;
};

type LocalHarnessDeprecationNoticeLinkOpenedClassification = {
	noticeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The fixed identifier of the notice that contains the link, equal to the telemetryId of its chat input notification.' };
	link: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The fixed identifier of the opened link: learnMore or reportIssue.' };
	owner: 'justschen';
	comment: 'Tracks which links users open from the notices that the Local harness is deprecated.';
};

export class LocalHarnessDeprecationNoticeService extends Disposable implements ILocalHarnessDeprecationNoticeService {

	declare readonly _serviceBrand: undefined;

	private dismissed: ReadonlySet<string> = new Set();
	/** The notice of the latest switch, which keeps its input and chat when the notices are offered again. */
	private switchNotice: IChatInputNotification | undefined;

	constructor(
		@IChatInputNotificationService private readonly inputNotificationService: IChatInputNotificationService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IChatHarnessSwitchFeedbackSurveyService private readonly surveyService: IChatHarnessSwitchFeedbackSurveyService,
		@IAgentHostModelSourceStatusService private readonly modelSourceStatusService: IAgentHostModelSourceStatusService,
		@IAgentHostService private readonly agentHostService: IAgentHostService,
		@IManagedSettingsService private readonly managedSettingsService: IManagedSettingsService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();

		// Switching back and Move to Copilot are flows of the editor window.
		if (environmentService.isSessionsWindow) {
			return;
		}

		this._register(toDisposable(() => {
			this.inputNotificationService.deleteNotification(SWITCH_NOTICE_ID);
			this.inputNotificationService.deleteNotification(MIGRATION_NOTICE_ID);
			this.inputNotificationService.deleteNotification(ORGANIZATION_NOTICE_ID);
		}));
		this._register(CommandsRegistry.registerCommand(localHarnessSwitchToCopilotCommandId, (_accessor, inputUri: unknown, target: unknown) => this.switchToCopilot(inputUri, target)));
		this._register(CommandsRegistry.registerCommand(localHarnessMoveToCopilotCommandId, (_accessor, inputUri: unknown, sessionResource: unknown) => this.moveToCopilot(inputUri, sessionResource)));
		this._register(CommandsRegistry.registerCommand(localHarnessOpenLinkCommandId, (_accessor, notice: unknown, link: unknown) => this.openLink(notice, link)));
		this._register(Event.any(
			Event.filter(configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.LocalHarnessSwitchNoticeEnabled)
				|| e.affectsConfiguration(ChatConfiguration.LocalHarnessMigrationNoticeEnabled)
				|| e.affectsConfiguration(ChatConfiguration.TemporaryDefaultToLocalHarness)),
			chatEntitlementService.onDidChangeSentiment,
			chatSessionsService.onDidChangeAvailability,
			managedSettingsService.onDidChangeManagedSettings,
			modelSourceStatusService.onDidChange,
			agentSessionsService.model.onDidChangeSessions,
			// Whether the host takes a conversation as history is known once it has started.
			Event.fromObservableLight(agentHostService.initializeResult),
			// The notices wait for the survey of their input.
			surveyService.onDidChange,
		)(() => this.inputNotificationService.refresh()));
		this._register(storageService.onDidChangeValue(StorageScope.APPLICATION, DISMISSED_STORAGE_KEY, this._store)(() => this.updateDismissed()));

		this.dismissed = readDismissedNotificationIds(storageService, DISMISSED_STORAGE_KEY);
		this.setMigrationNotice();
		this.setOrganizationNotice();
	}

	showSwitchNotice(inputUri: URI, copilotTarget: AgentSessionTarget): void {
		if (this.environmentService.isSessionsWindow) {
			return;
		}

		const content = getLocalHarnessSwitchNoticeContent();
		// The notice belongs to the chat that the switch opens, not to later Local harness chats of the input.
		let session: URI | undefined;
		this.switchNotice = {
			id: SWITCH_NOTICE_ID,
			inputUri,
			telemetryId: LocalHarnessDeprecationNotice.Switch,
			severity: ChatInputNotificationSeverity.Info,
			message: content.title,
			description: content.description,
			actions: [{ ...content.action, commandArgs: [inputUri, copilotTarget] }],
			sessionTypes: [localChatSessionType],
			when: context => {
				// The input names the Local harness before it holds the chat that the switch opens.
				if (!isLocalChat(context.sessionResource)) {
					return false;
				}
				// That chat is the first Local harness chat of the input, also while the survey keeps the notice back.
				session ??= context.sessionResource;
				return !context.sessionStarted
					&& isEqual(session, context.sessionResource)
					&& this.isRelevant(context, copilotTarget)
					// The organization notice covers every new Local harness chat there.
					&& !this.organizationDefaultsToLocal()
					&& this.isOffered(LocalHarnessDeprecationNotice.Switch, ChatConfiguration.LocalHarnessSwitchNoticeEnabled);
			},
			onDismiss: () => this.dismiss(LocalHarnessDeprecationNotice.Switch),
			dismissible: true,
			autoDismissOnMessage: false,
		};
		this.inputNotificationService.setNotification(this.switchNotice);
	}

	private setMigrationNotice(): void {
		const { title, description } = getLocalHarnessMigrationNoticeContent(true);
		this.inputNotificationService.setNotification({
			id: MIGRATION_NOTICE_ID,
			telemetryId: LocalHarnessDeprecationNotice.Migration,
			severity: ChatInputNotificationSeverity.Info,
			message: title,
			description,
			actions: [],
			sessionTypes: [localChatSessionType],
			when: context => context.sessionStarted
				&& this.isLocalHarnessChat(context)
				&& !this.organizationDefaultsToLocal()
				&& this.isOffered(LocalHarnessDeprecationNotice.Migration, ChatConfiguration.LocalHarnessMigrationNoticeEnabled),
			resolveBody: context => {
				const { description, action } = getLocalHarnessMigrationNoticeContent(this.canImportConversation());
				return { description, actions: [{ ...action, commandArgs: [context.inputUri, context.sessionResource] }] };
			},
			onDismiss: () => this.dismiss(LocalHarnessDeprecationNotice.Migration),
			dismissible: true,
			autoDismissOnMessage: false,
		});
	}

	/**
	 * Takes the place of both other notices where the organization keeps the Local harness as the default: new chats
	 * start on the Local harness there without a switch. Each of its two moments follows the setting of the notice it replaces.
	 */
	private setOrganizationNotice(): void {
		const { title, description } = getLocalHarnessOrganizationNoticeContent(false, true);
		this.inputNotificationService.setNotification({
			id: ORGANIZATION_NOTICE_ID,
			telemetryId: LocalHarnessDeprecationNotice.Organization,
			severity: ChatInputNotificationSeverity.Info,
			message: title,
			description,
			actions: [],
			sessionTypes: [localChatSessionType],
			when: context => this.organizationDefaultsToLocal()
				&& this.isLocalHarnessChat(context)
				&& this.isOffered(LocalHarnessDeprecationNotice.Organization, context.sessionStarted ? ChatConfiguration.LocalHarnessMigrationNoticeEnabled : ChatConfiguration.LocalHarnessSwitchNoticeEnabled),
			resolveBody: context => {
				const { action } = getLocalHarnessOrganizationNoticeContent(context.sessionStarted, this.canImportConversation());
				const commandArgs = context.sessionStarted ? [context.inputUri, context.sessionResource] : [context.inputUri, SessionType.AgentHostCopilot];
				return { description, actions: [{ ...action, commandArgs }] };
			},
			onDismiss: () => this.dismiss(LocalHarnessDeprecationNotice.Organization),
			dismissible: true,
			autoDismissOnMessage: false,
		});
	}

	/** Whether Move to Copilot moves the conversation as history. A host that cannot take it gets it attached instead. */
	private canImportConversation(): boolean {
		return this.agentHostService.supportsConversationImport === true;
	}

	/** The only organization setting that keeps its members on the Local harness by default. */
	private organizationDefaultsToLocal(): boolean {
		return isTemporaryDefaultToLocalHarnessEnabled(this.configurationService);
	}

	/** Whether the input shows a Local harness chat, in a window that offers the Copilot harness in its place. */
	private isLocalHarnessChat(context: IChatInputNotificationContext): boolean {
		return !!context.inputUri && isLocalChat(context.sessionResource)
			&& this.agentSessionsService.getSession(context.sessionResource)?.isArchived() !== true
			&& this.isRelevant(context, SessionType.AgentHostCopilot);
	}

	/** Whether the window offers the Copilot harness `copilotSessionType`, and leaving the Local harness for it is up to the user in this chat. */
	private isRelevant(context: IChatInputNotificationContext, copilotSessionType: string): boolean {
		return !context.isTransientChat
			&& this.offersHarness(copilotSessionType)
			// The survey asks first why the user switched; the notice follows its answer.
			&& !(context.inputUri && this.surveyService.isAsking(context.inputUri))
			&& !this.chatEntitlementService.sentiment.hidden
			// The organization already makes Local harness chats read-only, and offers to move them.
			&& !requiresCopilotAgentHost(this.managedSettingsService, this.configurationService)
			&& !this.usesUnsupportedByokModel(context, copilotSessionType);
	}

	/**
	 * Whether the harness picker of the window lists the harness. A harness leaves the window with its agent host, as
	 * when a remote one disconnects, and a notice must not offer the way to it until it is back.
	 */
	private offersHarness(sessionType: string): boolean {
		const contribution = this.chatSessionsService.getChatSessionContribution(sessionType);
		return !!contribution && !contribution.hideFromSessionTypePicker;
	}

	/** Whether the chat uses a BYOK model that the Copilot harness can't use in this window, as in most remote windows. */
	private usesUnsupportedByokModel(context: IChatInputNotificationContext, copilotSessionType: string): boolean {
		return context.modelState.currentModel?.metadata.isBYOK === true
			&& getAddModelsUnavailableReason(copilotSessionType, this.environmentService.remoteAuthority, authority => this.modelSourceStatusService.canServe(authority)) !== undefined;
	}

	/**
	 * Reads the experiment-controlled setting of a notice once every other condition of it holds, so every arm triggers
	 * alike. Only then counts whether the user dismissed the notice, which only an arm that shows it can do.
	 */
	private isOffered(notice: LocalHarnessDeprecationNotice, setting: ChatConfiguration.LocalHarnessSwitchNoticeEnabled | ChatConfiguration.LocalHarnessMigrationNoticeEnabled): boolean {
		logSettingExperimentTrigger(this.telemetryService, setting);
		return this.configurationService.getValue<boolean>(setting) === true && !this.dismissed.has(notice);
	}

	/** The X of a notice dismisses that notice for good, in every window, as it does for the other banners of the chat input. */
	private dismiss(notice: LocalHarnessDeprecationNotice): void {
		this.dismissed = new Set([...this.dismissed, notice]);
		addDismissedNotificationId(this.storageService, DISMISSED_STORAGE_KEY, notice);
	}

	/** Follows the notices that are dismissed in another window, or offered again. */
	private updateDismissed(): void {
		const previous = this.dismissed;
		this.dismissed = readDismissedNotificationIds(this.storageService, DISMISSED_STORAGE_KEY);
		if ([...previous].every(notice => this.dismissed.has(notice))) {
			this.inputNotificationService.refresh();
		} else {
			// A notice that is set again also leaves the dismissal that the inputs of this window keep.
			this.setMigrationNotice();
			this.setOrganizationNotice();
			if (this.switchNotice) {
				this.inputNotificationService.setNotification(this.switchNotice);
			}
		}
	}

	private async openLink(notice: unknown, link: unknown): Promise<void> {
		const url = getLocalHarnessDeprecationNoticeLinkUrl(notice, link);
		if (!url || typeof notice !== 'string' || typeof link !== 'string') {
			return;
		}
		this.telemetryService.publicLog2<LocalHarnessDeprecationNoticeLinkOpenedEvent, LocalHarnessDeprecationNoticeLinkOpenedClassification>('localHarnessDeprecationNoticeLinkOpened', { noticeId: notice, link });
		await this.openerService.open(url, { openExternal: true });
	}

	private switchToCopilot(inputUri: unknown, target: unknown): void {
		const input = URI.isUri(inputUri) ? this.chatWidgetService.getWidgetByInputUri(inputUri)?.input : undefined;
		// The picker tells why a harness that it lists can't be picked, such as a missing sign-in.
		if (input && typeof target === 'string' && !input.selectSessionTarget(target)) {
			input.openSessionTargetPicker();
		}
	}

	private async moveToCopilot(inputUri: unknown, sessionResource: unknown): Promise<void> {
		if (!URI.isUri(inputUri) || !URI.isUri(sessionResource)) {
			return;
		}
		const model = this.chatWidgetService.getWidgetByInputUri(inputUri)?.viewModel?.model;
		if (!model || !isEqual(model.sessionResource, sessionResource)) {
			return;
		}
		if (model.requestInProgress.get()) {
			this.notificationService.info(localize('localHarnessMigrationNotice.requestInProgress', "Wait for the response to finish before moving this chat to Copilot."));
			return;
		}

		const context: IChatViewTitleActionContext = { $mid: MarshalledId.ChatViewContext, sessionResource, inputUri };
		try {
			await this.commandService.executeCommand(CONTINUE_CHAT_IN_COPILOT_ACTION_ID, context);
		} catch (error) {
			if (!isCancellationError(error)) {
				this.notificationService.error(error);
			}
		}
	}
}

/** Whether an input holds a Local harness chat, which it may name before it holds one. */
function isLocalChat(sessionResource: URI | undefined): sessionResource is URI {
	return !!sessionResource && getChatSessionType(sessionResource) === localChatSessionType;
}

/** Offers the notices again that the user dismissed, to try them out. */
export class ResetLocalHarnessDeprecationNoticesAction extends Action2 {

	static readonly ID = 'workbench.action.chat.resetLocalHarnessDeprecationNotices';

	constructor() {
		super({
			id: ResetLocalHarnessDeprecationNoticesAction.ID,
			title: localize2('chat.resetLocalHarnessDeprecationNotices', "Reset Local Harness Deprecation Notices"),
			category: Categories.Developer,
			f1: true,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsSessionsWindowContext.negate()),
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IStorageService).remove(DISMISSED_STORAGE_KEY, StorageScope.APPLICATION);
	}
}

/** Creates the service with the window, so Local chats that already exist get their notice without a harness switch. */
export class LocalHarnessDeprecationNoticeContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localHarnessDeprecationNotice';

	constructor(@ILocalHarnessDeprecationNoticeService _service: ILocalHarnessDeprecationNoticeService) { }
}
