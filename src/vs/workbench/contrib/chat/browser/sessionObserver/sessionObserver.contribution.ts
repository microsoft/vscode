/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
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
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey } from '../../../../../platform/agentHost/common/agentHostSchema.js';

/**
 * The switch for Next Action Prediction (NAP), which the Copilot runtime serves to agent sessions: it drafts the next
 * message to a session and steers sessions while they run. Only a value the user sets reaches the runtime: unset, the
 * runtime's rollout decides (on for staff), so the default shown here is the one staff get (CLIENTS.md 3.1).
 */
export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
/** Whether a new steer for a session out of view raises a notification. */
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
/** In autopilot, whether NAP answers the agent's questions for the user, and applies its steers itself. */
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

/** The user's consent to NAP reading their Work IQ mail, chats and meetings. */
export const NextActionPredictionWorkIqSettingId = 'chat.nextActionPrediction.workiq.enabled';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[NextActionPredictionEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.enabled', "Suggest the next message or a correction in Copilot agent sessions. When you explicitly enable this setting, VS Code also shares unsent drafts and other chat sessions with the Copilot runtime for these suggestions. When unset, suggestions follow the runtime rollout without sharing this additional data."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionEnabledConfigKey, configuredOnly: true },
		},
		[NextActionPredictionNotificationsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.notifications.enabled', "Call you from outside VS Code (window attention and an OS notification) when NAP suggests a course correction while a session works. Follows `#chat.notifyWindowOnConfirmation#`."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
		},
		[NextActionPredictionWorkIqSettingId]: {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.workiq.enabled', "Include your Teams chats, meetings, mail and documents through Work IQ."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionWorkIqConfigKey, configuredOnly: true },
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
