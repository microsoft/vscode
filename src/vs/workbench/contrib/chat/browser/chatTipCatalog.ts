/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { localize } from '../../../../nls.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../platform/contextkey/common/contextkeys.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { ChatConfiguration, ChatModeKind, OPEN_AGENTS_WINDOW_COMMAND_ID, OPEN_AGENTS_WINDOW_PRECONDITION, OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID, TURN_ON_COMPUTER_USE_COMMAND_ID } from '../common/constants.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { localChatSessionType } from '../common/chatSessionsService.js';
import { ITipExclusionConfig } from './chatTipEligibilityTracker.js';
import { TipTrackingCommands } from './chatTipStorageKeys.js';
import { ChatInputCanScheduleContext, SessionIsCreatedContext } from '../../sessions/common/contextkeys.js';
import { SEND_IN_BACKGROUND_COMMAND_ID } from '../../sessions/common/sessionCommands.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../sessions/common/sessionConfig.js';
import { ChatAutomationsEnabledContext } from '../common/automations/automationsEnabled.js';
import { COPILOT_CLI_LOCAL_AH_SCHEME } from './copilotCliEventsUri.js';
import {
	GENERATE_AGENT_COMMAND_ID,
	GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID,
	GENERATE_PROMPT_COMMAND_ID,
	GENERATE_SKILL_COMMAND_ID,
	INSERT_FORK_CONVERSATION_COMMAND_ID,
	INSERT_TROUBLESHOOT_COMMAND_ID,
} from './actions/chatActions.js';

export const enum ChatTipTier {
	Foundational = 'foundational',
	Qol = 'qol',
}

/**
 * Treatment names for tip messages overridable via the workbench assignment service.
 */
export const enum ChatTipExperiment {
	OpenAgentsWindowTip = 'openagentswindowtip',
	/**
	 * Selects the copy of `tip.computerUse`: `plain` or `example`, and any other value shows the technical copy.
	 */
	ComputerUseTipCopy = 'chatComputerUseTipCopy',
}

/**
 * Context provided to tip builders for dynamic message construction.
 */
export interface ITipBuildContext {
	/**
	 * Keybinding service for looking up keyboard shortcuts.
	 */
	readonly keybindingService: IKeybindingService;
	/**
	 * Treatment values keyed by treatment name (see {@link ChatTipExperiment}): a message template for
	 * {@link ChatTipExperiment.OpenAgentsWindowTip}, or the copy variant of a tip's {@link ITipDefinition.copyTreatment}.
	 * Builders should fall back to their default localized strings when a treatment is not set.
	 */
	readonly experimentalTipMessages: ReadonlyMap<string, string>;
}

/**
 * Gets the display label for a command, looking it up from MenuRegistry.
 * Falls back to extracting a readable name from the command ID.
 */
export function getCommandLabel(commandId: string): string {
	const command = MenuRegistry.getCommand(commandId);
	if (command?.title) {
		// Handle both string and ILocalizedString formats
		return typeof command.title === 'string' ? command.title : command.title.value;
	}
	// Fallback: extract readable name from command ID
	// e.g., 'workbench.action.chat.openEditSession' -> 'openEditSession'
	const parts = commandId.split('.');
	return parts[parts.length - 1];
}

/**
 * Formats a keybinding for display in a tip message.
 * Returns empty string if no keybinding is bound.
 */
function formatKeybinding(ctx: ITipBuildContext, commandId: string): string {
	const kb = ctx.keybindingService.lookupKeybinding(commandId);
	return kb ? ` (${kb.getLabel()})` : '';
}

/**
 * Extracts command IDs from command: links in a markdown string.
 * Used to automatically populate enabledCommands for trusted markdown.
 */
export function extractCommandIds(markdown: string): string[] {
	const commandPattern = /\[.*?\]\(command:([^?\s)]+)/g;
	const commands = new Set<string>();
	let match;
	while ((match = commandPattern.exec(markdown)) !== null) {
		commands.add(match[1]);
	}
	return [...commands];
}

/**
 * Interface for tip definitions in the catalog.
 */
export interface ITipDefinition extends ITipExclusionConfig {
	readonly id: string;
	readonly tier: ChatTipTier;
	/**
	 * Optional priority for ordering tips within the same tier.
	 * Lower values are shown first.
	 */
	readonly priority?: number;
	/**
	 * Builds the tip message dynamically at runtime.
	 * This enables keybindings and command labels to be looked up fresh.
	 * The returned MarkdownString should NOT include the "Tip:" prefix.
	 */
	buildMessage(ctx: ITipBuildContext): MarkdownString;
	/**
	 * When clause expression that determines if this tip is eligible to be shown.
	 * A `config.*` key here gates a rollout without an experiment trigger. Put the setting of an A/B experiment in
	 * {@link experimentSetting} instead, so that every arm logs the trigger.
	 */
	readonly when?: ContextKeyExpression;
	/**
	 * A boolean experiment-controlled setting that makes this tip part of an A/B experiment. Everything else about the
	 * tip, `when` and exclusions included, must be the same in every arm, so don't exclude it on its own link command.
	 *
	 * The tip then enters only through the welcome pick, never through navigation or replacement. When the pick lands on
	 * it, ignoring the setting and the tip's own dismissal, the setting's experiment trigger is logged, unless the user
	 * configured the setting. The tip shows only while the setting is `true` and the user hasn't dismissed it; otherwise
	 * the pick is made again without it.
	 */
	readonly experimentSetting?: string;
	/**
	 * The treatment that selects this tip's copy, passed to {@link buildMessage} in
	 * {@link ITipBuildContext.experimentalTipMessages}. The tip is not eligible until the treatment's first read finished,
	 * in every arm, so that it is never picked, and its experiment trigger never logged, before its copy is known.
	 */
	readonly copyTreatment?: ChatTipExperiment;
	/**
	 * Command IDs that must be registered for this tip to be eligible.
	 */
	readonly requiresCommands?: readonly string[];
	/**
	 * Chat mode names that must be available in the current widget for this tip to
	 * be eligible.
	 */
	readonly requiresModeNames?: readonly string[];
	/**
	 * Chat model IDs for which this tip is eligible (lowercase).
	 */
	readonly onlyWhenModelIds?: readonly string[];
	/**
	 * Setting keys that, if changed from default, make this tip ineligible.
	 */
	readonly excludeWhenSettingsChanged?: readonly string[];
	/**
	 * Command IDs that dismiss this tip when clicked from the tip markdown.
	 */
	readonly dismissWhenCommandsClicked?: readonly string[];
}

// -----------------------------------------------------------------------------
// Tip Catalog
// -----------------------------------------------------------------------------

/**
 * Static catalog of tips. Tips are built dynamically at runtime to enable
 * keybindings and command labels to be resolved fresh.
 */
export const TIP_CATALOG: readonly ITipDefinition[] = [
	{
		id: 'tip.switchToAuto',
		tier: ChatTipTier.Foundational,
		priority: 0,
		buildMessage(_ctx) {
			return new MarkdownString(
				localize(
					'tip.switchToAuto',
					"Using GPT-4.1? Try switching to [Auto](command:workbench.action.chat.openModelPicker \"Open Model Picker\") in the model picker for better coding performance."
				)
			);
		},
		onlyWhenModelIds: ['gpt-4.1'],
	},
	{
		id: 'tip.init',
		tier: ChatTipTier.Foundational,
		priority: 50,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID);
			return new MarkdownString(
				localize(
					'tip.init',
					"Use [{0}](command:{1} \"Run /init\"){2} to generate or update a workspace instructions file for AI coding agents.",
					'/init',
					GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID,
					kb
				)
			);
		},
		when: ChatContextKeys.chatSessionType.isEqualTo(localChatSessionType),
		excludeWhenCommandsExecuted: [
			GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID,
			TipTrackingCommands.CreateAgentInstructionsUsed,
		],
	},
	{
		id: 'tip.createPrompt',
		tier: ChatTipTier.Foundational,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, GENERATE_PROMPT_COMMAND_ID);
			return new MarkdownString(
				localize(
					'tip.createPrompt',
					"Use [{0}](command:{1} \"Run /create-prompt\"){2} to generate a reusable prompt file with the agent.",
					'/create-prompt',
					GENERATE_PROMPT_COMMAND_ID,
					kb
				)
			);
		},
		when: ChatContextKeys.chatSessionType.isEqualTo(localChatSessionType),
		excludeWhenCommandsExecuted: [
			GENERATE_PROMPT_COMMAND_ID,
			TipTrackingCommands.CreatePromptUsed,
		],
	},
	{
		id: 'tip.createAgent',
		tier: ChatTipTier.Foundational,
		priority: 30,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, GENERATE_AGENT_COMMAND_ID);
			return new MarkdownString(
				localize(
					'tip.createAgent',
					"Use [{0}](command:{1} \"Run /create-agent\"){2} to scaffold a custom agent for your workflow.",
					'/create-agent',
					GENERATE_AGENT_COMMAND_ID,
					kb
				)
			);
		},
		when: ChatContextKeys.chatSessionType.isEqualTo(localChatSessionType),
		excludeWhenCommandsExecuted: [
			GENERATE_AGENT_COMMAND_ID,
			TipTrackingCommands.CreateAgentUsed,
		],
	},
	{
		id: 'tip.createSkill',
		tier: ChatTipTier.Foundational,
		priority: 40,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, GENERATE_SKILL_COMMAND_ID);
			return new MarkdownString(
				localize(
					'tip.createSkill',
					"Use [{0}](command:{1} \"Run /create-skill\"){2} to create a skill the agent can load when relevant.",
					'/create-skill',
					GENERATE_SKILL_COMMAND_ID,
					kb
				)
			);
		},
		when: ChatContextKeys.chatSessionType.isEqualTo(localChatSessionType),
		excludeWhenCommandsExecuted: [
			GENERATE_SKILL_COMMAND_ID,
			TipTrackingCommands.CreateSkillUsed,
		],
	},
	{
		id: 'tip.planMode',
		tier: ChatTipTier.Foundational,
		priority: 20,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, 'workbench.action.chat.openPlan');
			return new MarkdownString(
				localize(
					'tip.planMode',
					"Try the [{0}](command:workbench.action.chat.open?%5B%7B%22mode%22%3A%22Plan%22%7D%5D \"Start Plan Mode\"){1} to research and plan before implementing changes.",
					'Plan agent',
					kb
				)
			);
		},
		when: ChatContextKeys.chatModeName.notEqualsTo('Plan'),
		requiresModeNames: ['Plan'],
		excludeWhenCommandsExecuted: ['workbench.action.chat.openPlan'],
		excludeWhenModesUsed: ['Plan'],
	},
	{
		id: 'tip.attachFiles',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.attachFiles', "Reference files or folders with # to give the agent more context about the task.")
			);
		},
		excludeWhenCommandsExecuted: [
			'workbench.action.chat.attachContext',
			'workbench.action.chat.attachFile',
			'workbench.action.chat.attachFolder',
			'workbench.action.chat.attachSelection',
			TipTrackingCommands.AttachFilesReferenceUsed,
		],
	},
	{
		id: 'tip.codeActions',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.codeActions', "Select a code block in the editor and right-click to access more AI actions.")
			);
		},
		when: IsSessionsWindowContext.negate(),
		excludeWhenCommandsExecuted: ['inlineChat.start'],
	},
	{
		id: 'tip.undoChanges',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.undoChanges', "Hover a previous request and select \"Restore Checkpoint\" to undo changes after that point in the chat conversation.")
			);
		},
		when: ContextKeyExpr.and(
			ChatContextKeys.chatSessionType.isEqualTo(localChatSessionType),
			ContextKeyExpr.or(
				ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
				ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Edit),
			),
		),
		excludeWhenCommandsExecuted: ['workbench.action.chat.restoreCheckpoint', 'workbench.action.chat.restoreLastCheckpoint'],
	},
	{
		id: 'tip.messageQueueing',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.messageQueueing', "Steer the agent mid-task by sending follow-up messages. They queue and apply in order.")
			);
		},
		when: ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
		excludeWhenCommandsExecuted: ['workbench.action.chat.queueMessage', 'workbench.action.chat.steerWithMessage'],
	},
	{
		id: 'tip.sendInBackground',
		tier: ChatTipTier.Qol,
		buildMessage(ctx) {
			return new MarkdownString(
				localize(
					'tip.sendInBackground',
					"Use Send in Background{0} to start a new session without opening it. [Customize the shortcut](command:workbench.action.openGlobalKeybindings?{1} \"Open Keyboard Shortcuts\").",
					formatKeybinding(ctx, SEND_IN_BACKGROUND_COMMAND_ID),
					encodeURIComponent(JSON.stringify([SEND_IN_BACKGROUND_COMMAND_ID])),
				)
			);
		},
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(`config.${ChatConfiguration.SendInBackgroundTipEnabled}`, true),
			IsSessionsWindowContext,
			ChatContextKeys.enabled,
			SessionIsCreatedContext.negate(),
		),
		requiresCommands: [SEND_IN_BACKGROUND_COMMAND_ID],
		excludeWhenCommandsExecuted: [SEND_IN_BACKGROUND_COMMAND_ID],
	},
	{
		id: 'tip.btw',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.btw', "Use `/btw <question>` to ask a side question without adding it to the current conversation.")
			);
		},
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(`config.${ChatConfiguration.BtwTipEnabled}`, true),
			IsSessionsWindowContext,
			ContextKeyExpr.has('sessionIsCreated'),
			ContextKeyExpr.not('sessionIsArchived'),
			ContextKeyExpr.has('sessionSupportsSideChat'),
		),
		excludeWhenCommandsExecuted: [TipTrackingCommands.BtwUsed],
	},
	{
		id: 'tip.automate',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.automate', "Use `/automate` to have the agent walk you through turning a task into a recurring automation.")
			);
		},
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(`config.${ChatConfiguration.AutomateTipEnabled}`, true),
			IsSessionsWindowContext,
			ChatContextKeys.enabled,
			ChatAutomationsEnabledContext,
		),
		excludeWhenToolsInvoked: ['vscode_configureAutomation'],
	},
	{
		id: 'tip.sendLater',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.sendLater', "Ask the agent to send a request later using natural language, like \"check the build in 10 minutes\".")
			);
		},
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(`config.${SESSIONS_SEND_LATER_ENABLED_SETTING}`, true),
			IsSessionsWindowContext,
			ChatContextKeys.enabled,
			ChatAutomationsEnabledContext,
			ChatInputCanScheduleContext,
		),
	},
	{
		id: 'tip.forkConversation',
		tier: ChatTipTier.Qol,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, INSERT_FORK_CONVERSATION_COMMAND_ID);
			return new MarkdownString(
				localize(
					'tip.forkConversation',
					"Use [{0}](command:{1} \"Run /fork\"){2} to branch the conversation. Explore a different approach without losing the original context.",
					'/fork',
					INSERT_FORK_CONVERSATION_COMMAND_ID,
					kb
				)
			);
		},
		excludeWhenCommandsExecuted: [
			INSERT_FORK_CONVERSATION_COMMAND_ID,
			'workbench.action.chat.forkConversation',
			TipTrackingCommands.ForkConversationUsed,
		],
	},
	{
		id: 'tip.mermaid',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.mermaid', "Ask the agent to draw an architectural diagram or flow chart. It can render Mermaid diagrams directly in chat.")
			);
		},
		when: ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
		excludeWhenToolsInvoked: ['renderMermaidDiagram'],
	},
	{
		id: 'tip.subagents',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize('tip.subagents', "Have another task to work on? Start a new session to run multiple agents at once.")
			);
		},
		when: ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
		excludeWhenToolsInvoked: ['runSubagent'],
	},
	{
		id: 'tip.thinkingPhrases',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize(
					'tip.thinkingPhrases',
					"Customize the loading messages shown while the agent works with [{0}](command:workbench.action.openSettings?%5B%22{1}%22%5D \"Open Settings\").",
					'thinking phrases',
					ChatConfiguration.ThinkingPhrases
				)
			);
		},
		when: ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
		excludeWhenSettingsChanged: [ChatConfiguration.ThinkingPhrases],
		dismissWhenCommandsClicked: ['workbench.action.openSettings'],
	},
	{
		id: 'tip.autoAcceptDelay',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize(
					'tip.autoAcceptDelay',
					"Configure [{0}](command:workbench.action.openSettings?%5B%22chat.editing.autoAcceptDelay%22%5D \"Open Settings\") to automatically accept changes from the agent after a short countdown.",
					'auto-accept delay'
				)
			);
		},
		when: ContextKeyExpr.and(
			IsSessionsWindowContext.negate(),
			ContextKeyExpr.or(
				ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
				ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Edit),
			),
		),
		excludeWhenSettingsChanged: ['chat.editing.autoAcceptDelay'],
		dismissWhenCommandsClicked: ['workbench.action.openSettings'],
	},
	{
		id: 'tip.troubleshoot',
		tier: ChatTipTier.Qol,
		buildMessage(ctx) {
			const kb = formatKeybinding(ctx, INSERT_TROUBLESHOOT_COMMAND_ID);
			return new MarkdownString(
				localize(
					'tip.troubleshoot',
					"Something not working? Type [{0}](command:{1} \"Run /troubleshoot\"){2} <question> to diagnose issues from debug logs.",
					'/troubleshoot',
					INSERT_TROUBLESHOOT_COMMAND_ID,
					kb
				)
			);
		},
		when: ChatContextKeys.chatSessionType.isEqualTo(localChatSessionType),
		excludeWhenToolsInvoked: ['listDebugEvents'],
	},
	{
		id: 'tip.computerUse',
		tier: ChatTipTier.Qol,
		experimentSetting: ChatConfiguration.ComputerUseTipEnabled,
		copyTreatment: ChatTipExperiment.ComputerUseTipCopy,
		buildMessage(ctx) {
			switch (ctx.experimentalTipMessages.get(ChatTipExperiment.ComputerUseTipCopy)) {
				case 'plain':
					return new MarkdownString(
						localize(
							'tip.computerUse.plain',
							"[Turn on Computer Use](command:{0} \"Turn On Computer Use\") so Copilot can work in other apps, like Excel or Figma. It asks before using each app.",
							TURN_ON_COMPUTER_USE_COMMAND_ID
						)
					);
				case 'example':
					return new MarkdownString(
						localize(
							'tip.computerUse.example',
							"[Turn on Computer Use](command:{0} \"Turn On Computer Use\"), then ask Copilot to \"open my team deck in PowerPoint and fix any text that runs off the slide.\" It works in the app like you would.",
							TURN_ON_COMPUTER_USE_COMMAND_ID
						)
					);
				default:
					return new MarkdownString(
						localize(
							'tip.computerUse',
							"Working with an app that has no CLI or API? [Turn on Computer Use](command:{0} \"Turn On Computer Use\") so Copilot can click and type in it.",
							TURN_ON_COMPUTER_USE_COMMAND_ID
						)
					);
			}
		},
		// Only the local Agent Host publishes `off`, and only on macOS and Windows, which have a build of the plugin.
		when: ContextKeyExpr.and(
			ChatContextKeys.enabled,
			ChatContextKeys.chatSessionType.isEqualTo(COPILOT_CLI_LOCAL_AH_SCHEME),
			ChatContextKeys.computerUseAvailability.isEqualTo('off'),
		),
	},
	{
		id: 'tip.agentsWindow',
		tier: ChatTipTier.Qol,
		buildMessage(ctx) {
			const defaultMessage = localize(
				'tip.agentsWindow',
				"Work across multiple projects at once in the [Agents window](command:{0} \"Open Agents Window\").",
				OPEN_AGENTS_WINDOW_COMMAND_ID
			);
			const experimentalTemplate = ctx.experimentalTipMessages.get(ChatTipExperiment.OpenAgentsWindowTip);
			const message = experimentalTemplate
				? experimentalTemplate.replace(/\{0\}/g, OPEN_AGENTS_WINDOW_COMMAND_ID)
				: defaultMessage;
			return new MarkdownString(message);
		},
		when: ContextKeyExpr.and(IsWebContext.negate(), OPEN_AGENTS_WINDOW_PRECONDITION),
		excludeWhenCommandsExecuted: [
			OPEN_AGENTS_WINDOW_COMMAND_ID,
			OPEN_WORKSPACE_IN_AGENTS_WINDOW_COMMAND_ID,
		],
	},
	{
		id: 'tip.defaultPermissions',
		tier: ChatTipTier.Qol,
		buildMessage() {
			return new MarkdownString(
				localize(
					'tip.defaultPermissions',
					"Configure [{0}](command:workbench.action.openSettings?%5B%22{1}%22%5D \"Open Settings\") to start new sessions in Bypass Approvals or Autopilot mode.",
					'default permissions',
					ChatConfiguration.DefaultPermissionLevel
				)
			);
		},
		when: ContextKeyExpr.or(
			ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
			ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Edit),
		),
		excludeWhenSettingsChanged: [ChatConfiguration.DefaultPermissionLevel],
		dismissWhenCommandsClicked: ['workbench.action.openSettings'],
	},
];
