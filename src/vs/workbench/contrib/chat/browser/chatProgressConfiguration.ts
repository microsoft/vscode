/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IConfigurationPropertySchema } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationKeyValuePairs, ConfigurationMigration, Extensions, IConfigurationMigrationRegistry } from '../../../common/configuration.js';
import { ChatConfiguration, ChatProgressAnimation, ChatProgressVerbosity, ChatResponseStats, ChatResponseStatsTokens } from '../common/constants.js';

const legacyPersistentProgressSetting = 'chat.experimental.persistentProgress';
const legacyPersistentProgressVerbositySetting = 'chat.experimental.persistentProgressVerbosity';

export const chatProgressConfigurationProperties = {
	[ChatConfiguration.ProgressBorder]: {
		type: 'boolean',
		default: false,
		markdownDescription: localize('chat.progressBorder.enabled', "Controls whether an animated border shows around the chat input while the agent is working, instead of pinning the {0} indicator above the input when it scrolls out of view. The border does not show when reduced motion is enabled.", `\`#${ChatConfiguration.PersistentProgress}#\``),
	},
	[ChatConfiguration.PersistentProgress]: {
		type: 'string',
		default: ChatProgressAnimation.Draw,
		enum: Object.values(ChatProgressAnimation),
		enumItemLabels: [
			localize('chat.progressAnimation.off.label', "Off"),
			localize('chat.progressAnimation.draw.label', "Draw"),
			localize('chat.progressAnimation.drawMonochrome.label', "Draw (Monochrome)"),
			localize('chat.progressAnimation.drawMonochromeNoIcon.label', "Draw (Monochrome, No Icon)"),
		],
		enumDescriptions: [
			localize('chat.progressAnimation.off', "Hide the indicator and use the legacy rendering of reasoning and tool calls."),
			localize('chat.progressAnimation.draw', "Show the indicator with an animated VS Code icon in color."),
			localize('chat.progressAnimation.drawMonochrome', "Show the indicator with an animated VS Code icon in grayscale."),
			localize('chat.progressAnimation.drawMonochromeNoIcon', "Show the indicator without an icon."),
		],
		markdownDescription: localize('chat.experimental.persistentProgress', "Controls the progress indicator that stays at the bottom of a response until it finishes. It also reports subagents and background commands that are still running. Use {0} to choose how much detail reasoning and tool calls show.", `\`#${ChatConfiguration.PersistentProgressVerbosity}#\``),
		tags: ['preview'],
		experiment: { mode: 'auto', name: `config.${legacyPersistentProgressSetting}` },
	},
	[ChatConfiguration.PersistentProgressVerbosity]: {
		type: 'string',
		default: ChatProgressVerbosity.Compact,
		enum: Object.values(ChatProgressVerbosity),
		enumItemLabels: [
			localize('chat.progressVerbosity.verbose.label', "Verbose"),
			localize('chat.progressVerbosity.compact.label', "Compact"),
			localize('chat.progressVerbosity.conversation.label', "Conversation"),
			localize('chat.progressVerbosity.folded.label', "Folded"),
		],
		enumDescriptions: [
			localize('chat.progressVerbosity.verbose', "Keep reasoning and tool calls expanded."),
			localize('chat.progressVerbosity.compact', "Preview reasoning and tool calls while they run, then collapse each group into one row that you can expand."),
			localize('chat.progressVerbosity.conversation', "Collapse the reasoning and tool calls between response text into one section. Its header names the current step while it runs, then summarizes what the section did."),
			localize('chat.progressVerbosity.folded', "Append each reasoning and tool-call group as a collapsed row while the response runs to avoid mid-turn layout shifts, then collapse intermediate steps once it finishes while keeping manually expanded items open."),
		],
		markdownDescription: localize('chat.experimental.persistentProgressVerbosity', "Controls how much detail reasoning and tool calls show in a response. Has no effect when {0} is Off.", `\`#${ChatConfiguration.PersistentProgress}#\``),
		tags: ['preview'],
		experiment: { mode: 'auto', name: `config.${legacyPersistentProgressVerbositySetting}` },
	},
	[ChatConfiguration.ResponseStats]: {
		type: 'string',
		default: ChatResponseStats.ProgressWithMessage,
		enum: Object.values(ChatResponseStats),
		enumItemLabels: [
			localize('chat.responseStats.off.label', "Off"),
			localize('chat.responseStats.title.label', "Title"),
			localize('chat.responseStats.progress.label', "Progress"),
			localize('chat.responseStats.progressWithMessage.label', "Progress with Message"),
		],
		enumDescriptions: [
			localize('chat.responseStats.off', "Do not show them."),
			localize('chat.responseStats.title', "Show them after the chat's title."),
			localize('chat.responseStats.progress', "Show them in the progress indicator, in place of its rotating phrase."),
			localize('chat.responseStats.progressWithMessage', "Show them in the progress indicator, after its message."),
		],
		markdownDescription: localize('chat.responseStats', "Controls where chat shows the agent's working time and output tokens while a response runs. Unless Off, a finished response also shows its working time in its footer. Progress and Progress with Message need {0} to be on. Use {1} to choose how tokens show.", `\`#${ChatConfiguration.PersistentProgress}#\``, `\`#${ChatConfiguration.ResponseStatsTokens}#\``),
		tags: ['experimental'],
	},
	[ChatConfiguration.ResponseStatsTokens]: {
		type: 'string',
		default: ChatResponseStatsTokens.Count,
		enum: Object.values(ChatResponseStatsTokens),
		enumItemLabels: [
			localize('chat.responseStatsTokens.speed.label', "Speed"),
			localize('chat.responseStatsTokens.count.label', "Count"),
		],
		enumDescriptions: [
			localize('chat.responseStatsTokens.speed', "Show the output speed of the latest model call in tokens per second (tk/s), when the agent reports its timing."),
			localize('chat.responseStatsTokens.count', "Show the output tokens of the response so far."),
		],
		markdownDescription: localize('chat.responseStatsTokens', "Controls how {0} reports output tokens.", `\`#${ChatConfiguration.ResponseStats}#\``),
		tags: ['experimental'],
	},
} satisfies Record<string, IConfigurationPropertySchema>;

const legacyThinkingDeprecationMessage = localize('chat.agent.thinking.deprecation', "This setting will be deprecated in a future release. Use {0} and {1} to control thinking and progress presentation instead.", `\`#${ChatConfiguration.PersistentProgress}#\``, `\`#${ChatConfiguration.PersistentProgressVerbosity}#\``);

export const legacyChatThinkingConfigurationProperties = {
	[ChatConfiguration.ThinkingGenerateTitles]: {
		type: 'boolean',
		default: true,
		description: localize('chat.agent.thinking.generateTitles', "Generate a summary only when a live thinking section finishes with its header in view. A single extracted reasoning heading is used directly without a model request; multiple headings are used as summary input. Opening a chat, returning to it, scrolling or expanding existing sections never generates titles. Sections that finish off-screen or in background chats keep their existing title or Finished thinking. Conversation sections never use a reasoning heading or a generated summary as their title."),
	},
	[ChatConfiguration.TerminalToolsInThinking]: {
		type: 'boolean',
		default: true,
		markdownDescription: localize('chat.agent.thinking.terminalTools', "When enabled, terminal tool calls are displayed inside the thinking dropdown with a simplified view."),
		markdownDeprecationMessage: legacyThinkingDeprecationMessage,
		tags: ['experimental'],
	},
	[ChatConfiguration.ThinkingPhrases]: {
		type: 'object',
		default: {
			mode: 'append',
			phrases: []
		},
		properties: {
			mode: {
				type: 'string',
				enum: ['replace', 'append'],
				default: 'append',
				description: localize('chat.agent.thinking.phrases.mode', "'replace' replaces all default phrases entirely; 'append' adds your phrases to all default categories.")
			},
			phrases: {
				type: 'array',
				items: { type: 'string' },
				default: [],
				description: localize('chat.agent.thinking.phrases.phrases', "Custom loading messages to show during thinking, working progress, terminal, and tool operations.")
			}
		},
		additionalProperties: false,
		markdownDescription: localize('chat.agent.thinking.phrases', "Customize the loading messages shown during agent thinking and progress indicators. Use `\"mode\": \"replace\"` to use only your phrases, or `\"mode\": \"append\"` to add them to the defaults."),
	},
} satisfies Record<string, IConfigurationPropertySchema>;

Registry.as<IConfigurationMigrationRegistry>(Extensions.ConfigurationMigration).registerConfigurationMigrations([
	{
		key: ChatConfiguration.PersistentProgress,
		legacyKey: legacyPersistentProgressSetting,
		migrate: (value: unknown) => typeof value === 'string' && ['weave', 'orbit', 'accordion', 'dial', 'ribbon'].includes(value) ? ChatProgressAnimation.Draw : value,
	},
	{
		key: ChatConfiguration.PersistentProgressVerbosity,
		legacyKey: legacyPersistentProgressVerbositySetting,
		migrate: (value: unknown) => value === 'notVerbose' ? ChatProgressVerbosity.Compact : value,
	},
].flatMap<ConfigurationMigration>(({ key, legacyKey, migrate }) => [{
	key: legacyKey,
	includeApplication: true,
	migrateFn: (value, accessor) => {
		if (value === undefined) {
			return [];
		}
		const pairs: ConfigurationKeyValuePairs = [[legacyKey, { value: undefined }]];
		if (accessor(key) === undefined) {
			pairs.push([key, { value: migrate(value) }]);
		}
		return pairs;
	},
}, {
	key,
	includeApplication: true,
	migrateFn: value => {
		const migrated = migrate(value);
		return migrated === value ? [] : { value: migrated };
	},
}]));
