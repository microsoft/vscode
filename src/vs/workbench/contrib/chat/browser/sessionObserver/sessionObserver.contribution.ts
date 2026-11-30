/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ConfigurationScope, EditPresentationTypes, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry } from '../../../../common/configuration.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IChatDraftRequestService, IChatInputSuggestionService, IChatSessionAttentionService, IChatSessionObserverService } from '../../common/sessionObserver/chatSessionObserver.js';
import { ChatSessionAttentionService } from './chatSessionAttentionService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatWidget, IChatWidgetService } from '../chat.js';
import { ChatDraftRequestService } from './chatDraftRequestService.js';
import { ChatInputSuggestionService } from './chatInputSuggestionService.js';
import { ChatSessionObserverService } from './chatSessionObserverService.js';
import '../agentSessions/agentHost/agentHostNextActionPredictionActions.js';
import { AgentHostNextActionPredictionCheckEveryMinutesConfigKey, AgentHostNextActionPredictionCheckEveryRequestsConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionIncludeUnsentInputConfigKey, AgentHostNextActionPredictionIntentionConfigKey, AgentHostNextActionPredictionModelConfigKey, AgentHostNextActionPredictionReasoningEffortConfigKey, AgentHostNextActionPredictionReplyConfigKey, AgentHostNextActionPredictionSteerConfigKey, AgentHostNextActionPredictionSummarizerModelConfigKey, AgentHostNextActionPredictionWorkIqConfigKey } from '../../../../../platform/agentHost/common/agentHostSchema.js';

/**
 * The feature flag for Next Action Prediction (NAP), which the Copilot runtime serves to agent sessions: it drafts the
 * next message to a session and steers sessions while they run. Off by default. Only a value the user sets reaches the
 * runtime: unset, the runtime's own default, flag and experiment arm decide (CLIENTS.md 3.1).
 */
export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
/** Whether the text the user typed but hasn't sent reaches NAP, so it can complete it (0.6.7's `context.includeUnsentInput`). */
export const NextActionPredictionIncludeUnsentInputSettingId = 'chat.nextActionPrediction.context.includeUnsentInput';
const NextActionPredictionLegacyIncludeUnsentInputSettingId = 'chat.nextActionPrediction.includeUnsentInput';
/** Whether a new steer for a session out of view raises a notification. */
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
/** In autopilot, whether NAP answers the agent's questions for the user, and applies its steers itself. */
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

/**
 * The 0.6.7 extension's settings the runtime has an option for, under the same keys (`nextActionPrediction.<key>` there),
 * with its descriptions and defaults. Each writes its option directly, and only once the user sets it: the default
 * shown here is the runtime's (CLIENTS.md 6.11).
 */
export const enum NextActionPredictionOptionSettingId {
	Reply = 'chat.nextActionPrediction.reply.enabled',
	Steer = 'chat.nextActionPrediction.steer.enabled',
	Model = 'chat.nextActionPrediction.models.decision',
	SummarizerModel = 'chat.nextActionPrediction.models.summarizer',
	ReasoningEffort = 'chat.nextActionPrediction.reasoningEffort',
	Intention = 'chat.nextActionPrediction.intention',
	WorkIq = 'chat.nextActionPrediction.workiq.enabled',
	CheckEveryRequests = 'chat.nextActionPrediction.check.everyRequests',
	CheckEveryMinutes = 'chat.nextActionPrediction.check.everyMinutes',
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[NextActionPredictionEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.enabled', "Enable Next Action Prediction, which drafts the next message to your agent sessions and suggests a correction while they run. Copilot sessions in the agent host take it up at once."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionEnabledConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.Model]: {
			type: 'string',
			enum: ['gpt-6.1-sol', 'gpt-6.1-terra'],
			enumDescriptions: [
				localize('chat.nextActionPrediction.models.decision.sol', "The default."),
				localize('chat.nextActionPrediction.models.decision.terra', "Faster and lower cost."),
			],
			default: 'gpt-6.1-sol',
			description: localize('chat.nextActionPrediction.models.decision', "The model that writes NAP's suggestions."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionModelConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.Reply]: {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.reply.enabled', "Suggest your next message as ghost text when a session finishes its turn or asks you something."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionReplyConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.Steer]: {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.steer.enabled', "Suggest a course correction, as a draft beside the input, when a working session drifts from what you asked."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionSteerConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.CheckEveryRequests]: {
			type: 'number',
			default: 20,
			minimum: 10,
			description: localize('chat.nextActionPrediction.check.everyRequests', "Check a working session for a course correction after this many agent requests since NAP last looked."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionCheckEveryRequestsConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.CheckEveryMinutes]: {
			type: 'number',
			default: 5,
			minimum: 2,
			description: localize('chat.nextActionPrediction.check.everyMinutes', "Check a working session at least this often, in minutes, while it has new activity."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionCheckEveryMinutesConfigKey, configuredOnly: true },
		},
		[NextActionPredictionNotificationsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.notifications.enabled', "Call you from outside VS Code (window attention and an OS notification) when NAP suggests a course correction while a session works. Follows `#chat.notifyWindowOnConfirmation#`."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
		},
		[NextActionPredictionOptionSettingId.Intention]: {
			type: 'string',
			editPresentation: EditPresentationTypes.Multiline,
			default: 'Help me keep my agents on track with what I actually asked for, and write my next message the way I would.',
			description: localize('chat.nextActionPrediction.intention', "What you want from NAP, in your own words. A specific intention shapes what it suggests."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionIntentionConfigKey, configuredOnly: true },
		},
		[NextActionPredictionIncludeUnsentInputSettingId]: {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.context.includeUnsentInput', "Let NAP read what you have typed but not sent in a session's input, so it can finish your message."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionIncludeUnsentInputConfigKey },
		},
		[NextActionPredictionOptionSettingId.WorkIq]: {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.workiq.enabled', "Include your Teams chats, meetings, mail and documents through Work IQ."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionWorkIqConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.SummarizerModel]: {
			type: 'string',
			default: 'gpt-6-luna',
			description: localize('chat.nextActionPrediction.models.summarizer', "The model that summarizes the older turns of long sessions."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: AgentHostNextActionPredictionSummarizerModelConfigKey, configuredOnly: true },
		},
		[NextActionPredictionOptionSettingId.ReasoningEffort]: {
			type: 'string',
			enum: ['none', 'low', 'medium', 'high'],
			default: 'low',
			description: localize('chat.nextActionPrediction.reasoningEffort', "How much the suggestion model reasons before it answers."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: AgentHostNextActionPredictionReasoningEffortConfigKey, configuredOnly: true },
		},
		[NextActionPredictionHarnessAnswerQuestionsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.answerQuestions', "In autopilot, let Next Action Prediction answer the agent's questions with the reply it predicts for you, instead of telling the agent you are away. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, configuredOnly: true },
		},
		[NextActionPredictionHarnessApplySteersSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.applySteers', "In autopilot, let Next Action Prediction send its suggested corrections to the running agent itself. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionHarnessApplySteersConfigKey, configuredOnly: true },
		},
	},
});

Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
	key: NextActionPredictionLegacyIncludeUnsentInputSettingId,
	includeApplication: true,
	migrateFn: value => [[NextActionPredictionLegacyIncludeUnsentInputSettingId, { value: undefined }], [NextActionPredictionIncludeUnsentInputSettingId, { value }]],
}]);

registerSingleton(IChatSessionObserverService, ChatSessionObserverService, InstantiationType.Delayed);
registerSingleton(IChatDraftRequestService, ChatDraftRequestService, InstantiationType.Delayed);
registerSingleton(IChatInputSuggestionService, ChatInputSuggestionService, InstantiationType.Delayed);
registerSingleton(IChatSessionAttentionService, ChatSessionAttentionService, InstantiationType.Delayed);

/** Keeps each chat widget's `chatSessionHasDraftRequest` key current, for the draft keyboard actions. */
class ChatDraftRequestContextContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.chatDraftRequestContext';

	private readonly widgets = this._register(new DisposableMap<IChatWidget>());

	constructor(
		@IChatWidgetService widgetService: IChatWidgetService,
		@IChatDraftRequestService private readonly drafts: IChatDraftRequestService,
	) {
		super();
		for (const w of widgetService.getAllWidgets()) {
			this.track(w);
		}
		this._register(widgetService.onDidAddWidget(w => this.track(w)));
		this._register(widgetService.onDidRemoveWidget(w => this.widgets.deleteAndDispose(w)));
	}

	private track(widget: IChatWidget): void {
		if (this.widgets.has(widget)) {
			return;
		}
		const store = new DisposableStore();
		const key = ChatContextKeys.hasDraftRequest.bindTo(widget.scopedContextKeyService);
		const update = () => {
			const session = widget.viewModel?.sessionResource;
			key.set(!!session && this.drafts.getDrafts(session).length > 0);
		};
		update();
		store.add(widget.onDidChangeViewModel(update));
		store.add(this.drafts.onDidChangeDrafts(uri => {
			if (uri.toString() === widget.viewModel?.sessionResource.toString()) {
				update();
			}
		}));
		store.add({ dispose: () => key.reset() });
		this.widgets.set(widget, store);
	}
}

registerWorkbenchContribution2(ChatDraftRequestContextContribution.ID, ChatDraftRequestContextContribution, WorkbenchPhase.AfterRestored);
