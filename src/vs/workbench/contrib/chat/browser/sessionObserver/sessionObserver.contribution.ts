/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { NextActionPredictionEnabledSettingId, NextActionPredictionHarnessAnswerQuestionsSettingId, NextActionPredictionHarnessApplySteersSettingId, NextActionPredictionNotificationsSettingId, NextActionPredictionSuggestOnRequestSettingId, NextActionPredictionWorkIqSettingId } from '../../common/sessionObserver/chatSessionObserver.js';
import '../agentSessions/agentHost/agentHostNextActionPredictionActions.js';
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionEnabledDefault, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionSuggestAnswersConfigKey, AgentHostNextActionPredictionSuggestPlanReviewsConfigKey, AgentHostNextActionPredictionSuggestRedraftsConfigKey, AgentHostNextActionPredictionSuggestRepliesConfigKey, AgentHostNextActionPredictionSuggestSteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey } from '../../../../../platform/agentHost/common/agentHostSchema.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[NextActionPredictionEnabledSettingId]: {
			type: 'boolean',
			default: AgentHostNextActionPredictionEnabledDefault,
			disallowConfigurationDefault: true,
			description: localize('chat.nextActionPrediction.enabled', "Suggest the next message or a correction in Copilot agent sessions. Suggestions can draw on your other chats. When enabled, also shares with the Copilot runtime the unsent drafts of participating Copilot chats and, from other agents' chats in the same agent host updated in the last 7 days, their titles, repositories and branches and their first and last three exchanges: your messages and the agent's final replies."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionEnabledConfigKey },
		},
		[NextActionPredictionNotificationsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.notifications.enabled', "Call you from outside Velocity (window attention and an OS notification) when Next Action Prediction suggests a course correction while a session works. Follows `#chat.notifyWindowOnConfirmation#`."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
		},
		[NextActionPredictionWorkIqSettingId]: {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.workiq.enabled', "Include your Teams chats, meetings, mail and documents through Work IQ."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionWorkIqConfigKey },
		},
		[NextActionPredictionHarnessAnswerQuestionsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.answerQuestions', "In autopilot, let Next Action Prediction answer the agent's questions with the reply it predicts for you, instead of telling the agent you are away. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey },
		},
		[NextActionPredictionHarnessApplySteersSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.applySteers', "In autopilot, let Next Action Prediction send its suggested corrections to the running agent itself. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionHarnessApplySteersConfigKey },
		},
		'chat.nextActionPrediction.suggest.replies': {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.suggest.replies', "Suggest a reply when the agent hands back. A suggestion you ask for is not affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionSuggestRepliesConfigKey },
		},
		'chat.nextActionPrediction.suggest.steers': {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.suggest.steers', "Suggest a correction while the agent works. A suggestion you ask for is not affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionSuggestSteersConfigKey },
		},
		'chat.nextActionPrediction.suggest.redrafts': {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.suggest.redrafts', "Suggest how to continue the message you are typing. A suggestion you ask for is not affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionSuggestRedraftsConfigKey },
		},
		'chat.nextActionPrediction.suggest.answers': {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.suggest.answers', "Suggest answers to the agent's questions. A suggestion you ask for is not affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionSuggestAnswersConfigKey },
		},
		'chat.nextActionPrediction.suggest.planReviews': {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.suggest.planReviews', "Suggest a response to the agent's plan. A suggestion you ask for is not affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostNextActionPredictionSuggestPlanReviewsConfigKey },
		},
		[NextActionPredictionSuggestOnRequestSettingId]: {
			type: 'boolean',
			description: localize('chat.nextActionPrediction.suggest.onRequest', "Suggest a message when you ask for one with Suggest Next Message. Automatic suggestions are not affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
		},
	},
});
