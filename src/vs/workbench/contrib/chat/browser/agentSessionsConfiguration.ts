/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../nls.js';
import { AgentHostAutoArchiveMergedSessionsAfterDaysConfigKey, AgentHostAutoDeleteArchivedMergedSessionsAfterDaysConfigKey } from '../../../../platform/agentHost/common/agentHostSchema.js';
import { AgentHostActiveAgentTitleGenerationSettingId, AgentHostDeferredTitleGenerationSettingId, AgentHostTitleGenerationSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { CopilotCliConfigKey, CopilotImageGenerationEnabledSettingId, CopilotImageGenerationModelSettingId } from '../../../../platform/agentHost/common/copilotCliConfig.js';
import { migrateLegacyImageGenerationSetting } from '../../../../platform/agentHost/common/imageGenerationConfiguration.js';
import { migrateLegacyTitleGenerationSettings } from '../../../../platform/agentHost/common/titleGenerationConfiguration.js';
import { AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING, AgentHostCopilotM365EnabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationPropertySchema, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import product from '../../../../platform/product/common/product.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationKeyValuePairs, Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry } from '../../../common/configuration.js';
import { AGENT_SESSION_CLEANUP_SETTINGS_TAG, ChatConfiguration, ChatViewSessionsOpenChatIn, CopilotHarnessIntroductionMode, DEFAULT_AGENTS_HANDOFF_TIP_DELAY_SECONDS, HarnessSwitchFeedbackSurveyFrequency } from '../common/constants.js';

const legacyAutoArchiveMergedSessionsAfterDaysSetting = 'chat.agentSessions.autoArchiveMergedSessionsAfterDays';
const legacyOpenSessionsInEditorSetting = 'chat.agentSessions.openInEditor';
const legacyAutoDeleteArchivedMergedSessionsAfterDaysSetting = 'chat.agentSessions.autoDeleteArchivedMergedSessionsAfterDays';

export const agentsWindowHandoffConfigurationProperties = {
	[ChatConfiguration.AgentsWindowBannerEnabled]: {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('chat.agentsWindowBanner.enabled', "Show occasional invitations to continue or manage running Agent Host chats in the Agents Window. Invitations are hidden for users who have created at least three sessions in the Agents Window and created their latest session within the past 30 days."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.AgentsWindowBannerDeveloperMode]: {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('chat.agentsWindowBanner.developerMode', "Preview one Agents Window invitation per window reload, ignoring experiment enablement, previous dismissals, frequency limits, and Agents Window usage. Activity requirements and delays still apply. Previews do not update invitation history or experiment telemetry."),
		tags: ['experimental', 'advanced'],
	},
	[ChatConfiguration.AgentsWindowBannerRevealCurrentSession]: {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		markdownDescription: nls.localize('chat.agentsWindowBanner.revealCurrentSession', "Open the invited chat when using an Agents Window invitation. When disabled, show the New Session view instead. When `#onboarding.enabled#` is enabled, highlight the invited session in the sessions list, followed by the New Session button if this setting is enabled."),
		tags: ['experimental', 'advanced'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.OpenInAgentsWindowTransferDraft]: {
		type: 'boolean',
		description: nls.localize('chat.openInAgentsWindow.transferDraft', "Copy the prompt and attachments from a new chat when explicitly opening the new-session view in the Agents Window. Existing drafts in the Agents Window are preserved."),
		default: true,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.AgentsParallelWorkBannerEnabled]: {
		type: 'boolean',
		description: nls.localize('chat.agentsParallelWorkBanner.enabled', "Show an invitation to work in parallel in the Agents Window when starting a new Agent Host chat while another Agent Host session is running."),
		default: false,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
		deprecationMessage: nls.localize('chat.agentsParallelWorkBanner.deprecated', "Use chat.agentsWindowBanner.enabled instead."),
	},
	[ChatConfiguration.CopilotHarnessIntroductionMode]: {
		type: 'string',
		enum: [CopilotHarnessIntroductionMode.Off, CopilotHarnessIntroductionMode.NewSession, CopilotHarnessIntroductionMode.AfterRequest],
		enumDescriptions: [
			nls.localize('chat.copilotHarnessIntroduction.off', "Do not show the Copilot harness introduction."),
			nls.localize('chat.copilotHarnessIntroduction.newSession', "Show the introduction when a new Copilot harness session starts."),
			nls.localize('chat.copilotHarnessIntroduction.afterRequest', "Show the introduction after the first request is submitted in a new Copilot harness session."),
		],
		description: nls.localize('chat.copilotHarnessIntroduction.mode', "Controls when the introduction to the new Copilot experience is shown."),
		default: product.quality === 'insider' ? CopilotHarnessIntroductionMode.NewSession : CopilotHarnessIntroductionMode.Off,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.HarnessSwitchFeedbackSurveyEnabled]: {
		type: 'boolean',
		description: nls.localize('chat.harnessSwitchFeedbackSurvey.enabled', "Show a feedback survey after switching from the Copilot harness to the Local harness."),
		default: false,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.HarnessSwitchFeedbackSurveyFrequency]: {
		type: 'string',
		enum: [HarnessSwitchFeedbackSurveyFrequency.Once, HarnessSwitchFeedbackSurveyFrequency.Weekly, HarnessSwitchFeedbackSurveyFrequency.Always],
		enumDescriptions: [
			nls.localize('chat.harnessSwitchFeedbackSurvey.frequency.once', "Show the survey once."),
			nls.localize('chat.harnessSwitchFeedbackSurvey.frequency.weekly', "Show the survey at most once a week."),
			nls.localize('chat.harnessSwitchFeedbackSurvey.frequency.always', "Show the survey after every switch."),
		],
		markdownDescription: nls.localize('chat.harnessSwitchFeedbackSurvey.frequency', "Controls how often the feedback survey is shown after switching from the Copilot harness to the Local harness. Requires `#chat.harnessSwitchFeedbackSurvey.enabled#`."),
		default: HarnessSwitchFeedbackSurveyFrequency.Once,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.LocalHarnessSwitchNoticeEnabled]: {
		type: 'boolean',
		description: nls.localize('chat.localHarnessSwitchNotice.enabled', "Show a notice that the Local harness is deprecated after switching from the Copilot harness to the Local harness, with an action to switch back. When the switch shows a feedback survey, the notice follows it. Where your organization keeps the Local harness as the default, every new Local harness chat shows the notice. A dismissed notice is not shown again."),
		default: false,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.LocalHarnessMigrationNoticeEnabled]: {
		type: 'boolean',
		description: nls.localize('chat.localHarnessMigrationNotice.enabled', "Show a notice in Local harness chats with requests that the Local harness is deprecated, with an action to move the chat to the Copilot harness. A dismissed notice is not shown again."),
		default: false,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[ChatConfiguration.AgentsHandoffTipDelaySeconds]: {
		type: 'number',
		minimum: 0,
		default: DEFAULT_AGENTS_HANDOFF_TIP_DELAY_SECONDS,
		markdownDescription: nls.localize('chat.agentsHandoffTip.delaySeconds', "Controls the delay, in seconds, after the latest user message before offering to continue an in-progress session in the Agents Window. Requires `#chat.agentsHandoffTip.mode#` to be `default` or `custom`."),
		tags: ['experimental', 'advanced'],
		experiment: { mode: 'auto' },
		deprecationMessage: nls.localize('chat.agentsHandoffTip.delayDeprecated', "Agents Window invitation delays are now controlled independently for each scenario."),
	},
} satisfies Record<string, IConfigurationPropertySchema>;

for (const key of [ChatConfiguration.AgentsParallelWorkBannerEnabled, ChatConfiguration.AgentsHandoffTipMode]) {
	Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
		key,
		includeApplication: true,
		migrateFn: (value, accessor) => {
			if (value === undefined) {
				return [];
			}
			const pairs: ConfigurationKeyValuePairs = [[key, { value: undefined }]];
			if (accessor(ChatConfiguration.AgentsWindowBannerEnabled) === undefined) {
				const parallel = key === ChatConfiguration.AgentsParallelWorkBannerEnabled ? value : accessor(ChatConfiguration.AgentsParallelWorkBannerEnabled);
				const handoff = key === ChatConfiguration.AgentsHandoffTipMode ? value : accessor(ChatConfiguration.AgentsHandoffTipMode);
				pairs.push([ChatConfiguration.AgentsWindowBannerEnabled, { value: parallel !== false && handoff !== 'hidden' }]);
			}
			return pairs;
		},
	}]);
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[AgentHostCopilotM365EnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.copilot.m365.enabled', "Enable Microsoft 365 Copilot access and account choice for Copilot Agent Host sessions. When disabled, Microsoft sign-in continues to use GitHub Copilot only.\n\nChanging this setting requires restarting VS Code. It does not switch your active account or service; sign out and sign back in to change accounts."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'startup' },
			agentHost: { key: CopilotCliConfigKey.M365Enabled },
		},
		[AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING]: {
			type: 'boolean',
			description: nls.localize('chat.agentsWindowTitleBarIcons.enabled', "Controls whether the Open in Agents and Open in Editor title-bar buttons use the VS Code codicon designs instead of the branded icons."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'onExP'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.AgentsPickerInAttachContextMenu]: {
			type: 'boolean',
			default: false,
			agentsWindow: { default: true },
			scope: ConfigurationScope.WINDOW,
			description: nls.localize('chat.agentsPickerInAttachContextMenu', "Controls whether the Agent picker appears in Add Context for chat inputs in the editor and Agents windows when the default agent is selected. While a non-default agent is selected, the picker appears in its usual position."),
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.AutoMarkAsDoneMergedSessionsAfterDays]: {
			type: 'integer',
			minimum: 0,
			default: 0,
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview', AGENT_SESSION_CLEANUP_SETTINGS_TAG],
			markdownDescription: nls.localize('autoMarkAsDoneMergedSessions.description', "After a session with a merged pull request has been inactive for this many days, mark it as Done. Eligible worktrees are safely removed. Set to 0 to disable automatic marking."),
			agentHost: { key: AgentHostAutoArchiveMergedSessionsAfterDaysConfigKey },
		},
		[ChatConfiguration.AutoDeleteMarkedAsDoneMergedSessionsAfterDays]: {
			type: 'integer',
			minimum: 0,
			default: 0,
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview', AGENT_SESSION_CLEANUP_SETTINGS_TAG],
			markdownDescription: nls.localize('autoDeleteMarkedAsDoneMergedSessions.description', "After a session with a merged pull request is automatically marked Done, wait this many additional days, then permanently delete the session. Eligible retained worktrees are safely removed first. Set to 0 to disable permanent deletion."),
			agentHost: { key: AgentHostAutoDeleteArchivedMergedSessionsAfterDaysConfigKey },
		},
	},
});

Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
	key: 'sessions.automations.showSharedByOthers',
	includeApplication: true,
	migrateFn: () => ({ value: undefined }),
}, {
	key: legacyOpenSessionsInEditorSetting,
	migrateUserSettingsSeparately: true,
	migrateFn: (value, accessor) => {
		const pairs: ConfigurationKeyValuePairs = [[legacyOpenSessionsInEditorSetting, { value: undefined }]];
		if (typeof value === 'boolean' && accessor(ChatConfiguration.ChatViewSessionsOpenChatIn) === undefined) {
			pairs.push([ChatConfiguration.ChatViewSessionsOpenChatIn, { value: value ? ChatViewSessionsOpenChatIn.EditorArea : ChatViewSessionsOpenChatIn.ChatPanel }]);
		}
		return pairs;
	},
}, {
	key: legacyAutoArchiveMergedSessionsAfterDaysSetting,
	includeApplication: true,
	migrateFn: (value, accessor) => {
		const pairs: ConfigurationKeyValuePairs = [[legacyAutoArchiveMergedSessionsAfterDaysSetting, { value: undefined }]];
		if (accessor(ChatConfiguration.AutoMarkAsDoneMergedSessionsAfterDays) === undefined) {
			pairs.push([ChatConfiguration.AutoMarkAsDoneMergedSessionsAfterDays, { value }]);
		}
		return pairs;
	},
}, {
	key: legacyAutoDeleteArchivedMergedSessionsAfterDaysSetting,
	includeApplication: true,
	migrateFn: (value, accessor) => {
		const pairs: ConfigurationKeyValuePairs = [[legacyAutoDeleteArchivedMergedSessionsAfterDaysSetting, { value: undefined }]];
		if (accessor(ChatConfiguration.AutoDeleteMarkedAsDoneMergedSessionsAfterDays) === undefined) {
			pairs.push([ChatConfiguration.AutoDeleteMarkedAsDoneMergedSessionsAfterDays, { value }]);
		}
		return pairs;
	},
}]);

for (const key of [AgentHostDeferredTitleGenerationSettingId, AgentHostActiveAgentTitleGenerationSettingId]) {
	Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
		key,
		includeApplication: true,
		migrateFn: (value, accessor) => {
			const pairs: ConfigurationKeyValuePairs = [[key, { value: undefined }]];
			if (accessor(AgentHostTitleGenerationSettingId) === undefined) {
				const strategy = migrateLegacyTitleGenerationSettings(
					key === AgentHostDeferredTitleGenerationSettingId ? value : accessor(AgentHostDeferredTitleGenerationSettingId),
					key === AgentHostActiveAgentTitleGenerationSettingId ? value : accessor(AgentHostActiveAgentTitleGenerationSettingId),
				);
				if (strategy !== undefined) {
					pairs.push([AgentHostTitleGenerationSettingId, { value: strategy }]);
				}
			}
			return pairs;
		},
	}]);
}

Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
	key: CopilotImageGenerationEnabledSettingId,
	includeApplication: true,
	migrateFn: (value, accessor) => {
		const pairs: ConfigurationKeyValuePairs = [[CopilotImageGenerationEnabledSettingId, { value: undefined }]];
		const model = migrateLegacyImageGenerationSetting(value);
		if (model !== undefined && accessor(CopilotImageGenerationModelSettingId) === undefined) {
			pairs.push([CopilotImageGenerationModelSettingId, { value: model }]);
		}
		return pairs;
	},
}]);
