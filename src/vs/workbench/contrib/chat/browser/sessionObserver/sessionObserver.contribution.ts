/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IChatSessionAttentionService, NextActionPredictionEnabledSettingId, NextActionPredictionHarnessAnswerQuestionsSettingId, NextActionPredictionHarnessApplySteersSettingId, NextActionPredictionNotificationsSettingId, NextActionPredictionWorkIqSettingId } from '../../common/sessionObserver/chatSessionObserver.js';
import { ChatSessionAttentionService } from './chatSessionAttentionService.js';
import '../agentSessions/agentHost/agentHostNextActionPredictionActions.js';
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionEnabledDefault, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey } from '../../../../../platform/agentHost/common/agentHostSchema.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[NextActionPredictionEnabledSettingId]: {
			type: 'boolean',
			default: AgentHostNextActionPredictionEnabledDefault,
			disallowConfigurationDefault: true,
			description: localize('chat.nextActionPrediction.enabled', "Suggest the next message or a correction in Copilot agent sessions. When enabled, also shares unsent drafts from participating Copilot chats and transcripts of other chats with the Copilot runtime."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			tags: ['experimental', 'advanced'],
			agentHost: { key: AgentHostNextActionPredictionEnabledConfigKey, configuredOnly: true, offWhenAIFeaturesDisabled: true },
		},
		[NextActionPredictionNotificationsSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.notifications.enabled', "Call you from outside VS Code (window attention and an OS notification) when Next Action Prediction suggests a course correction while a session works. Follows `#chat.notifyWindowOnConfirmation#`."),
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
			agentHost: { key: AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, configuredOnly: true, offWhenAIFeaturesDisabled: true },
		},
		[NextActionPredictionHarnessApplySteersSettingId]: {
			type: 'boolean',
			markdownDescription: localize('chat.nextActionPrediction.harness.applySteers', "In autopilot, let Next Action Prediction send its suggested corrections to the running agent itself. Copilot sessions in the agent host only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: AgentHostNextActionPredictionHarnessApplySteersConfigKey, configuredOnly: true, offWhenAIFeaturesDisabled: true },
		},
	},
});

registerSingleton(IChatSessionAttentionService, ChatSessionAttentionService, InstantiationType.Delayed);
