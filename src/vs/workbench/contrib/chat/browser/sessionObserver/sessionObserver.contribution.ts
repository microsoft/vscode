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
import { AgentHostNextActionPredictionCheckEveryMinutesConfigKey, AgentHostNextActionPredictionCheckEveryRequestsConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionIntentionConfigKey, AgentHostNextActionPredictionModelConfigKey, AgentHostNextActionPredictionReasoningEffortConfigKey, AgentHostNextActionPredictionReplyConfigKey, AgentHostNextActionPredictionSteerConfigKey, AgentHostNextActionPredictionSummarizerModelConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, agentHostNextActionPredictionSettingConfigKey } from '../../../../../platform/agentHost/common/agentHostSchema.js';

/**
 * The switch for Next Action Prediction (NAP), which the Copilot runtime serves to agent sessions: it drafts the next
 * message to a session and steers sessions while they run. Only a value the user sets reaches the runtime: unset, the
 * runtime's own default, flag and experiment arm decide, off by default (CLIENTS.md 3.1).
 */
export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
/** Whether NAP may read the text the user typed but hasn't sent (0.6.7's `context.includeUnsentInput`); the runtime applies it. */
export const NextActionPredictionIncludeUnsentInputSettingId = 'chat.nextActionPrediction.context.includeUnsentInput';
const NextActionPredictionLegacyIncludeUnsentInputSettingId = 'chat.nextActionPrediction.includeUnsentInput';
/** Whether a new steer for a session out of view raises a notification; the runtime decides it. */
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
/** In autopilot, whether NAP answers the agent's questions for the user, and applies its steers itself. */
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

/**
 * The 0.6.7 extension's settings the runtime has a typed option for, under the same keys (`nextActionPrediction.<key>`
 * there), with its descriptions and defaults. Each writes its option directly, and only once the user sets it: the
 * default shown here is the runtime's (CLIENTS.md 6.11). Every other 0.6.7 setting is registered below under its own
 * key too, visible or hidden as 0.6.7 had it, and reaches the runtime under `settings`.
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
			markdownDescription: localize('chat.nextActionPrediction.enabled', "Enable Next Action Prediction, which drafts the next message to your agent sessions and suggests a correction while they run. Copilot sessions in the agent host take it up at once. Unset, its experiment decides."),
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
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('notifications.enabled'), configuredOnly: true },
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
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.includeUnsentInput'), configuredOnly: true },
		},
		'chat.nextActionPrediction.triggers.typing': {
			type: 'boolean',
			default: true,
			markdownDescription: localize('chat.nextActionPrediction.triggers.typing', "When you pause while typing in a session's input, suggest the rest of your message as ghost text. Needs `#chat.nextActionPrediction.context.includeUnsentInput#`."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('triggers.typing'), configuredOnly: true },
		},
		'chat.nextActionPrediction.triggers.ownEdits': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.triggers.ownEdits', "When you edit files of a session that waits for you, suggest its next message again once you pause, so it can mention your change."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('triggers.ownEdits'), configuredOnly: true },
		},
		'chat.nextActionPrediction.learning.enabled': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.learning.enabled', "Learn as you go: NAP sees how you answered its recent suggestions, your words beside its own, and follows your taste. Kept on this machine."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('learning.enabled'), configuredOnly: true },
		},
		'chat.nextActionPrediction.activity.enabled': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.activity.enabled', "Read what you do in VS Code (where you click, what you select, type, copy and paste, which sessions, files, pages and terminals you work in) so suggestions follow what you are doing. Secrets are masked and password fields are never recorded. Kept on this machine."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('activity.enabled'), configuredOnly: true },
		},
		'chat.nextActionPrediction.activity.retentionDays': {
			type: 'number',
			default: 14,
			minimum: 1,
			description: localize('chat.nextActionPrediction.activity.retentionDays', "Days to keep your recorded VS Code activity and its summaries on this machine."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('activity.retentionDays'), configuredOnly: true },
		},
		'chat.nextActionPrediction.github.sessionItems': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.github.sessionItems', "For a session in a GitHub repository, show the model its pull request with reviews and comments, failed checks on its branch, and related issues and pull requests."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('github.sessionItems'), configuredOnly: true },
		},
		'chat.nextActionPrediction.logging.prompts': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.logging.prompts', "Keep each suggestion's prompt and response in NAP's logs on this machine, for the exports you share with the NAP team."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('logging.prompts'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.sessionBudgetTokens': {
			type: 'number',
			default: 30000,
			description: localize('chat.nextActionPrediction.context.sessionBudgetTokens', "How much of a session's transcript NAP reads, in tokens."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.sessionBudgetTokens'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.includeReasoning': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.context.includeReasoning', "Let NAP read the agent's reasoning."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.includeReasoning'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.oversize': {
			type: 'string',
			enum: ['A', 'B', 'C'],
			enumDescriptions: [
				localize('chat.nextActionPrediction.context.oversize.A', "Its start and end."),
				localize('chat.nextActionPrediction.context.oversize.B', "Its start and end, with a summary of the middle."),
				localize('chat.nextActionPrediction.context.oversize.C', "A summary of all of it."),
			],
			default: 'B',
			description: localize('chat.nextActionPrediction.context.oversize', "How a very long message or output is shortened for the model."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.oversize'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.layout': {
			type: 'string',
			enum: ['cache', 'classic'],
			enumDescriptions: [
				localize('chat.nextActionPrediction.context.layout.cache', "What changes least first, so checks of a session read most of the prompt from the model's cache."),
				localize('chat.nextActionPrediction.context.layout.classic', "The context, the session, the moment, then the instructions."),
			],
			default: 'cache',
			description: localize('chat.nextActionPrediction.context.layout', "The order of NAP's prompt."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.layout'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.questionStyle': {
			type: 'string',
			enum: ['v0', 'q1', 'q2', 'q3', 'q4'],
			default: 'q4',
			description: localize('chat.nextActionPrediction.context.questionStyle', "How a session's open question reads to the model."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.questionStyle'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.search': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.context.search', "Also search what NAP has read for related sessions and GitHub and Work IQ items."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.search'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.retrieval': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.context.retrieval', "Search every source for context relevant to the moment and show it in full."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.retrieval'), configuredOnly: true },
		},
		'chat.nextActionPrediction.context.relatedPassages': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.context.relatedPassages', "Show the model the parts of your related sessions that match this one."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('context.relatedPassages'), configuredOnly: true },
		},
		'chat.nextActionPrediction.learning.relevantOutcomes': {
			type: 'boolean',
			default: false,
			markdownDescription: localize('chat.nextActionPrediction.learning.relevantOutcomes', "Show the model NAP's earlier suggestions relevant to the moment, with how you answered them. Needs `#chat.nextActionPrediction.learning.enabled#`."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('learning.relevantOutcomes'), configuredOnly: true },
		},
		'chat.nextActionPrediction.learning.steerExamples': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.learning.steerExamples', "Show the model what you wanted sent at past moments like this one, beside what NAP suggested there."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('learning.steerExamples'), configuredOnly: true },
		},
		'chat.nextActionPrediction.learning.similarMoments': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.learning.similarMoments', "Show the model what you sent at similar moments in your other sessions."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('learning.similarMoments'), configuredOnly: true },
		},
		'chat.nextActionPrediction.learning.tasteGuide': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.learning.tasteGuide', "Show the model a short guide to your taste, distilled in the background from how you answered its suggestions."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('learning.tasteGuide'), configuredOnly: true },
		},
		'chat.nextActionPrediction.learning.tasteModel': {
			type: 'string',
			default: 'gpt-6.1-sol',
			description: localize('chat.nextActionPrediction.learning.tasteModel', "The model that distills your taste guide."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('learning.tasteModel'), configuredOnly: true },
		},
		'chat.nextActionPrediction.models.poll': {
			type: 'string',
			enum: ['', 'gpt-6.1-sol', 'gpt-6.1-terra', 'claude-opus-5.5'],
			default: '',
			description: localize('chat.nextActionPrediction.models.poll', "The model for checks while a session works, when set. Otherwise every check uses the suggestion model."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('models.poll'), configuredOnly: true },
		},
		'chat.nextActionPrediction.models.steerConfirm': {
			type: 'string',
			enum: ['', 'gpt-6.1-sol', 'gpt-6.1-terra', 'claude-opus-5.5'],
			default: '',
			description: localize('chat.nextActionPrediction.models.steerConfirm', "When set with the check model, a course correction it suggests is decided again by this model, whose answer stands."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('models.steerConfirm'), configuredOnly: true },
		},
		'chat.nextActionPrediction.models.oversize': {
			type: 'string',
			default: 'gpt-6-luna',
			description: localize('chat.nextActionPrediction.models.oversize', "The model that summarizes very long messages and outputs."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('models.oversize'), configuredOnly: true },
		},
		'chat.nextActionPrediction.mustOffer': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.mustOffer', "When a session finishes its turn or asks you something, always suggest a message. Checks while it works may still suggest nothing."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('mustOffer'), configuredOnly: true },
		},
		'chat.nextActionPrediction.shadow': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.shadow', "Decide and log, but show nothing."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('shadow'), configuredOnly: true },
		},
		'chat.nextActionPrediction.steer.gate': {
			type: 'number',
			default: 0,
			minimum: 0,
			maximum: 1,
			description: localize('chat.nextActionPrediction.steer.gate', "When above 0, a course correction is shown only when a fast model gives at least this probability that you would send one now."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('steer.gate'), configuredOnly: true },
		},
		'chat.nextActionPrediction.triggers.commands': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.triggers.commands', "When you run a command in the folder of a session that waits for you, suggest its next message again once you pause."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('triggers.commands'), configuredOnly: true },
		},
		'chat.nextActionPrediction.budget.maxDecisionsPerDay': {
			type: 'number',
			default: 2000,
			description: localize('chat.nextActionPrediction.budget.maxDecisionsPerDay', "The most suggestions NAP considers a day, across all sessions. The last fifth is kept for sessions that finish their turn."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('budget.maxDecisionsPerDay'), configuredOnly: true },
		},
		'chat.nextActionPrediction.github.beyondRepo': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.github.beyondRepo', "For a session outside a GitHub repository, show the model issues and pull requests on its topic that involve you, from any repository."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('github.beyondRepo'), configuredOnly: true },
		},
		'chat.nextActionPrediction.summarizer.enabled': {
			type: 'boolean',
			default: true,
			description: localize('chat.nextActionPrediction.summarizer.enabled', "Summarize the older parts of long sessions in the background, so NAP reads them in full context."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('summarizer.enabled'), configuredOnly: true },
		},
		'chat.nextActionPrediction.activity.inPrompt': {
			type: 'boolean',
			default: true,
			markdownDescription: localize('chat.nextActionPrediction.activity.inPrompt', "Show the model a compact summary of your last hour in VS Code. Needs `#chat.nextActionPrediction.activity.enabled#`."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('activity.inPrompt'), configuredOnly: true },
		},
		'chat.nextActionPrediction.activity.render': {
			type: 'string',
			enum: ['compact', 'detail'],
			enumDescriptions: [
				localize('chat.nextActionPrediction.activity.render.compact', "A line per stretch of the last hour, then your latest moves."),
				localize('chat.nextActionPrediction.activity.render.detail', "Also every move of the last 20 minutes in detail."),
			],
			default: 'compact',
			description: localize('chat.nextActionPrediction.activity.render', "How your recent VS Code activity reads to the model."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('activity.render'), configuredOnly: true },
		},
		'chat.nextActionPrediction.activity.summarizerModel': {
			type: 'string',
			default: 'gpt-6-luna',
			description: localize('chat.nextActionPrediction.activity.summarizerModel', "The model that summarizes your VS Code activity in the background."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('activity.summarizerModel'), configuredOnly: true },
		},
		'chat.nextActionPrediction.telemetry.restrictedContent': {
			type: 'boolean',
			default: true,
			markdownDescription: localize('chat.nextActionPrediction.telemetry.restrictedContent', "In a build with NAP's restricted telemetry, also send each suggestion's prompt, response and what you sent, to improve NAP. Needs `#telemetry.telemetryLevel#` at `all` and `#chat.nextActionPrediction.logging.prompts#`."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('telemetry.restrictedContent'), configuredOnly: true },
		},
		'chat.nextActionPrediction.experiments.definitions': {
			type: 'array',
			items: { type: 'object' },
			default: [],
			description: localize('chat.nextActionPrediction.experiments.definitions', "Local variants of NAP's settings: [{ name, unit: 'install' | 'session', arms: [{ id, weight, config }] }]."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('experiments.definitions'), configuredOnly: true },
		},
		'chat.nextActionPrediction.experiments.optOut': {
			type: 'boolean',
			default: false,
			description: localize('chat.nextActionPrediction.experiments.optOut', "Opt out of NAP's local variants."),
			scope: ConfigurationScope.APPLICATION,
			included: false,
			agentHost: { key: agentHostNextActionPredictionSettingConfigKey('experiments.optOut'), configuredOnly: true },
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
