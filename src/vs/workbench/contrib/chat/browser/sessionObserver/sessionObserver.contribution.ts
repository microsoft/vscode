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
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionIncludeUnsentInputConfigKey } from '../../../../../platform/agentHost/common/agentHostSchema.js';

/**
 * The feature flag for Next Action Prediction (NAP), which the Copilot runtime serves to agent sessions: it drafts the
 * next message to a session and steers sessions while they run. Off by default, so the build can carry NAP while it is
 * dogfooded, and experiments can turn it on at startup.
 */
export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
/** Whether the text the user typed but hasn't sent reaches NAP, so it can complete it. */
export const NextActionPredictionIncludeUnsentInputSettingId = 'chat.nextActionPrediction.includeUnsentInput';
/** Whether a new steer for a session out of view raises a notification. */
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
/** In autopilot, whether NAP answers the agent's questions for the user, and applies its steers itself. */
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[NextActionPredictionEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.enabled', "Enable Next Action Prediction, which drafts the next message to your agent sessions and suggests a correction while they run. Copilot sessions in the agent host take it up at once; other sessions after a reload."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			agentHost: { key: AgentHostNextActionPredictionEnabledConfigKey },
		},
		[NextActionPredictionIncludeUnsentInputSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.includeUnsentInput', "Let Next Action Prediction read what you have typed but not sent, so its suggestion can complete it. When off, it sees only how long the text is."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionIncludeUnsentInputConfigKey },
		},
		[NextActionPredictionNotificationsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.notifications.enabled', "Show a notification when Next Action Prediction suggests a correction for a session you aren't looking at."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
		},
		[NextActionPredictionHarnessAnswerQuestionsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.answerQuestions', "In autopilot, let Next Action Prediction answer the agent's questions with the reply it predicts for you, instead of telling the agent you are away. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey },
		},
		[NextActionPredictionHarnessApplySteersSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.applySteers', "In autopilot, let Next Action Prediction send its suggested corrections to the running agent itself. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionHarnessApplySteersConfigKey },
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
