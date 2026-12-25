/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { AGENT_HOST_ENABLED_CONTEXT_KEY } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { AgentHostComputerUseEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { RemoteNameContext } from '../../../../common/contextkeys.js';
import { RUN_ONBOARDING_TRYOUT_COMMAND_ID } from '../../../onboarding/common/onboardingTryout.js';
import { ChatContextKeys } from '../actions/chatContextKeys.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection, IAICustomizationMarketplaceOpenTarget } from '../aiCustomizationWorkspaceService.js';
import { ChatModeKind, ENABLE_COMPUTER_USE_COMMAND_ID, OPEN_AGENTS_WINDOW_PRECONDITION, SHOW_AGENTS_WINDOW_ENTRY_POINT_COMMAND_ID, TURN_ON_COMPUTER_USE_COMMAND_ID } from '../constants.js';
import { AgentsWindowTryout } from '../onboarding/agentsWindowTryouts.js';
import agentsWindowIllustration from './illustrations/agentsWindow.js';
import automationsIllustration from './illustrations/automations.js';
import browserIllustration from './illustrations/browser.js';
import chatEditorsIllustration from './illustrations/chatEditors.js';
import checkpointsIllustration from './illustrations/checkpoints.js';
import computerUseIllustration from './illustrations/computerUse.js';
import connectorsIllustration from './illustrations/connectors.js';
import { ILevelUpIllustration } from './illustrations/illustrationKit.js';
import instructionsIllustration from './illustrations/instructions.js';
import queueAndSteerIllustration from './illustrations/queueAndSteer.js';
import skillsIllustration from './illustrations/skills.js';
import worktreesIllustration from './illustrations/worktrees.js';
import { ILevelUpTopicGroups, LevelUpGoal, LevelUpLevel, LevelUpStage } from './levelUpGroupings.js';
import { IDetectedWorkspaceConnector, ILevelUpConnector } from './levelUpWorkspaceConnectors.js';

/** Runs an existing command with fixed arguments. */
export interface ILevelUpAction {
	/** Identifies what the action does in telemetry, so it never changes. */
	readonly id: string;
	readonly label: string;
	readonly commandId: string;
	readonly args?: readonly unknown[];
	/** The name of a Copilot connector, whose logo the action shows. */
	readonly connector?: string;
	/** Whether the {@link connector} is suggested because the workspace uses its service. */
	readonly suggestedForWorkspace?: boolean;
	/** When the action applies. Actions that don't apply are not shown. */
	readonly when?: ContextKeyExpression;
}

/** A step of how to use a technique, optionally starting with an emphasized term. */
export interface ILevelUpStep {
	readonly term?: string;
	readonly text: string;
}

/** A technique, which belongs to one group in each grouping. Within a group, topics keep their order in the list of topics. */
export interface ILevelUpTopic extends ILevelUpTopicGroups {
	readonly id: string;
	/** The short name in the list of topics. */
	readonly keyword: string;
	readonly title: string;
	readonly summary: string;
	/** The heading of the steps. Defaults to "How to use it". */
	readonly stepsTitle?: string;
	readonly steps: readonly ILevelUpStep[];
	readonly tip?: string;
	/** Shown as buttons. The first one is the primary action. */
	readonly actions?: readonly ILevelUpAction[];
	/** Shown as links after the buttons. */
	readonly links?: readonly ILevelUpAction[];
	readonly illustration: () => ILevelUpIllustration;
	/** Describes what the illustration shows, for screen readers. */
	readonly illustrationLabel: string;
	/** When the topic applies. Topics that don't apply are not shown. */
	readonly when?: ContextKeyExpression;
}

const agentsWindowAvailable = ContextKeyExpr.and(IsWebContext.negate(), OPEN_AGENTS_WINDOW_PRECONDITION);

/** The window has a local Agent Host, whose Copilot chats can offer Computer Use. */
const localAgentHost = ContextKeyExpr.and(AGENT_HOST_ENABLED_CONTEXT_KEY, IsWebContext.negate(), RemoteNameContext.isEqualTo(''));

/** Opens chat in Agent mode with a prompt for the user to finish, without sending it. */
function startPrompt(id: string, label: string, prompt: string): ILevelUpAction {
	return { id, label, commandId: 'workbench.action.chat.open', args: [{ mode: ChatModeKind.Agent, query: prompt, isPartialQuery: true }] };
}

function connect(connector: ILevelUpConnector, suggestedForWorkspace: boolean): ILevelUpAction {
	return {
		id: 'connect',
		label: localize('levelUp.connectors.connect', "Connect {0}", connector.displayName),
		connector: connector.name,
		suggestedForWorkspace,
		commandId: AICustomizationManagementCommands.OpenMarketplace,
		args: [{ section: AICustomizationManagementSection.McpServers, connectorName: connector.name, connectorDisplayName: connector.displayName, connect: true } satisfies IAICustomizationMarketplaceOpenTarget],
	};
}

const FIGMA_CONNECTOR = 'githubcopilotfigmamcp';
const SUGGESTED_CONNECTOR_COUNT = 3;

/** Connectors that are useful in most projects, most relevant first. The first three tell the story of the illustration. */
function getFeaturedConnectors(): readonly ILevelUpConnector[] {
	return [
		{ name: 'workiqmcp', displayName: 'Work IQ', example: localize('levelUp.connectors.workIq', "\"What did we decide about the checkout page in yesterday's meeting?\"") },
		{ name: FIGMA_CONNECTOR, displayName: 'Figma', example: localize('levelUp.connectors.figma', "\"Build the new checkout page from the Figma design.\"") },
		{ name: 'githubcopilotslackmcp', displayName: 'Slack', example: localize('levelUp.connectors.slack', "\"Tell the team in #checkout that it's ready for review.\"") },
		{ name: 'githubcopilotatlassianrovomcp', displayName: 'Atlassian Rovo', example: localize('levelUp.connectors.atlassian', "\"Which Jira bugs are still open for the checkout page?\"") },
		{ name: 'githubcopilotnotionmcp', displayName: 'Notion', example: localize('levelUp.connectors.notion', "\"Add the new checkout page to the release notes in Notion.\"") },
		{ name: 'githubcopilotlinearmcp', displayName: 'Linear', example: localize('levelUp.connectors.linear', "\"Create Linear issues for the follow-ups from this change.\"") },
	];
}

/**
 * Picks the connectors to suggest, leaving out the ones that are connected: the first one for a service that the
 * workspace uses, then the featured ones.
 */
function suggestConnectors(workspaceConnectors: readonly IDetectedWorkspaceConnector[], connected: ReadonlySet<string>) {
	const workspaceConnector = workspaceConnectors.find(detected => !connected.has(detected.connector.name));
	// The workspace's connector takes the place of Figma, the other connector for building things
	const featured = getFeaturedConnectors().filter(connector => !workspaceConnector || connector.name !== FIGMA_CONNECTOR);
	const candidates = workspaceConnector ? [workspaceConnector.connector, ...featured] : featured;
	const suggested = candidates.filter(connector => !connected.has(connector.name)).slice(0, SUGGESTED_CONNECTOR_COUNT);
	// With few connectors left to connect, the examples also show how to use connected ones
	const examples = [...suggested, ...candidates.filter(connector => connected.has(connector.name))].slice(0, SUGGESTED_CONNECTOR_COUNT);
	return { workspaceConnector, suggested, examples };
}

export interface ILevelUpTopicsOptions {
	/** Connectors for services that the workspace uses, most relevant first. */
	readonly workspaceConnectors?: readonly IDetectedWorkspaceConnector[];
	/** The names of the connectors that the user has connected, which are not suggested again. */
	readonly connectedConnectors?: ReadonlySet<string>;
}

export function getLevelUpTopics(options?: ILevelUpTopicsOptions): readonly ILevelUpTopic[] {
	const { workspaceConnector, suggested, examples } = suggestConnectors(options?.workspaceConnectors ?? [], options?.connectedConnectors ?? new Set());
	return [
		{
			id: 'checkpoints',
			level: LevelUpLevel.Beginner,
			goal: LevelUpGoal.StayInControl,
			stage: LevelUpStage.QuickWins,
			keyword: localize('levelUp.checkpoints.keyword', "Checkpoints"),
			title: localize('levelUp.checkpoints.title', "Undo agent changes with checkpoints"),
			summary: localize('levelUp.checkpoints.summary', "Every request you send saves a checkpoint: a snapshot of your files right before the agent starts working. If a change goes the wrong way, you don't have to undo it by hand. Restore the checkpoint, and your files go back to how they were."),
			steps: [
				{ text: localize('levelUp.checkpoints.step1', "Hover over a request in the chat and select Restore Checkpoint.") },
				{ text: localize('levelUp.checkpoints.step2', "The edits of that request and the ones after it are undone.") },
				{ text: localize('levelUp.checkpoints.step3', "Send a new request to continue from the checkpoint.") },
			],
			tip: localize('levelUp.checkpoints.tip', "Checkpoints make it safe to experiment. Try the bold idea first; you can always go back."),
			illustration: checkpointsIllustration,
			illustrationLabel: localize('levelUp.checkpoints.illustration', "An agent edits a file twice. Restoring the checkpoint before the second request undoes its edits and removes it from the chat. A new prompt is sent instead, and the new request makes different edits."),
			when: ContextKeyExpr.has('config.chat.checkpoints.enabled'),
		},
		{
			id: 'queueAndSteer',
			level: LevelUpLevel.Beginner,
			goal: LevelUpGoal.StayInControl,
			stage: LevelUpStage.QuickWins,
			keyword: localize('levelUp.queueAndSteer.keyword', "Queue and Steer"),
			title: localize('levelUp.queueAndSteer.title', "Keep talking while the agent works"),
			summary: localize('levelUp.queueAndSteer.summary', "You don't have to wait for a request to finish before you send the next message. Type it while the agent works, and decide whether it should change what the agent is doing now or wait for its turn."),
			steps: [
				{ term: localize('levelUp.queueAndSteer.steer', "Steer with Message"), text: localize('levelUp.queueAndSteer.steerText', "joins the running request after the agent's next step, so the agent can change course right away.") },
				{ term: localize('levelUp.queueAndSteer.queue', "Add to Queue"), text: localize('levelUp.queueAndSteer.queueText', "waits, and is sent as soon as the current request is done.") },
			],
			tip: localize('levelUp.queueAndSteer.tip', "Queue up the next few tasks before you take a break, and come back to all of them done."),
			illustration: queueAndSteerIllustration,
			illustrationLabel: localize('levelUp.queueAndSteer.illustration', "While the agent works, one follow-up steers the running request and another waits in the queue until the request is done."),
		},
		{
			id: 'chatEditors',
			level: LevelUpLevel.Beginner,
			goal: LevelUpGoal.WorkInParallel,
			stage: LevelUpStage.QuickWins,
			keyword: localize('levelUp.chatEditors.keyword', "Chat Editors"),
			title: localize('levelUp.chatEditors.title', "Follow several chats side by side"),
			summary: localize('levelUp.chatEditors.summary', "A chat doesn't have to stay in the side bar. Move it into the editor area, and it becomes a tab like any file. Start another chat next to it, and follow both while they work, side by side."),
			steps: [
				{ text: localize('levelUp.chatEditors.step1', "In the Chat view, open More Actions (...) and select Move Chat into Editor Area.") },
				{ text: localize('levelUp.chatEditors.step2', "The Chat view is free again: start the next chat there, or open another one with New Chat Editor.") },
				{ text: localize('levelUp.chatEditors.step3', "Drag the tabs to arrange chats side by side, like files.") },
			],
			tip: localize('levelUp.chatEditors.tip', "Give each chat one topic. Short, focused chats get better answers than one long chat about everything."),
			actions: [{ id: 'newChatEditor', label: localize('levelUp.chatEditors.open', "New Chat Editor"), commandId: 'workbench.action.openChat' }],
			illustration: chatEditorsIllustration,
			illustrationLabel: localize('levelUp.chatEditors.illustration', "A chat moves from the Chat view into the editor area. The user starts a second chat in the Chat view, and both chats work side by side."),
		},
		{
			id: 'instructions',
			level: LevelUpLevel.Intermediate,
			goal: LevelUpGoal.CustomizeAgent,
			stage: LevelUpStage.MakeItYours,
			keyword: localize('levelUp.instructions.keyword', "Instructions"),
			title: localize('levelUp.instructions.title', "Teach the agent your project's rules"),
			summary: localize('levelUp.instructions.summary', "Instructions are files that tell the agent how you want it to work. The agent reads them with every request, so you stop repeating yourself and get results that fit from the start."),
			steps: [
				{ term: localize('levelUp.instructions.project', "For a project,"), text: localize('levelUp.instructions.projectText', "add rules to a file in your repository, such as AGENTS.md: \"Use the components in src/ui instead of plain HTML\" or \"Never put API keys or passwords in code\". Everyone who works on the project gets the same results.") },
				{ term: localize('levelUp.instructions.user', "For yourself,"), text: localize('levelUp.instructions.userText', "add user instructions that apply in every project: \"Keep responses short and simple\", \"Ask before you add a new dependency\", or \"Explain your plan before you change more than a few files\".") },
			],
			tip: localize('levelUp.instructions.tip', "Keep each rule short and specific. When you correct the agent on the same thing twice, it's a rule worth adding."),
			actions: [startPrompt('createInstructions', localize('levelUp.instructions.create', "Create Instructions"), localize('levelUp.instructions.prompt', "Create an instruction file that ensures that "))],
			links: [{ id: 'showInstructions', label: localize('levelUp.instructions.open', "Show my instructions"), commandId: AICustomizationManagementCommands.OpenEditor, args: [AICustomizationManagementSection.Instructions] }],
			illustration: instructionsIllustration,
			illustrationLabel: localize('levelUp.instructions.illustration', "The agent answers a question with a very long explanation. The user adds the instruction \"Keep responses short and simple\". The agent uses the instruction for the next question, and answers in two lines."),
		},
		{
			id: 'skills',
			level: LevelUpLevel.Intermediate,
			goal: LevelUpGoal.CustomizeAgent,
			stage: LevelUpStage.MakeItYours,
			keyword: localize('levelUp.skills.keyword', "Skills"),
			title: localize('levelUp.skills.title', "Turn repeated requests into skills"),
			summary: localize('levelUp.skills.summary', "A skill teaches the agent how to do one task well, such as writing release notes or adding an API endpoint. Unlike instructions, the agent loads a skill only when a request needs it. So you can have many skills, and a short request is enough to use one."),
			steps: [
				{ text: localize('levelUp.skills.step1', "Notice when you explain the same task in chat again and again.") },
				{ text: localize('levelUp.skills.step2', "Turn it into a skill: describe the steps, the files involved, and what done looks like.") },
				{ text: localize('levelUp.skills.step3', "Next time, just ask. The agent finds the matching skill on its own.") },
			],
			actions: [startPrompt('createSkill', localize('levelUp.skills.create', "Create a Skill"), localize('levelUp.skills.prompt', "Create a skill for "))],
			links: [{ id: 'showSkills', label: localize('levelUp.skills.browse', "Show my skills"), commandId: AICustomizationManagementCommands.OpenEditor, args: [AICustomizationManagementSection.Skills] }],
			illustration: skillsIllustration,
			illustrationLabel: localize('levelUp.skills.illustration', "The user explains in a long request, twice, how to write the release notes. The steps become a skill, and from then on \"Write the release notes\" is enough: the agent uses the skill on its own."),
		},
		{
			id: 'connectors',
			level: LevelUpLevel.Intermediate,
			goal: LevelUpGoal.CustomizeAgent,
			stage: LevelUpStage.MakeItYours,
			keyword: localize('levelUp.connectors.keyword', "Connectors"),
			title: localize('levelUp.connectors.title', "Connect the tools you use every day"),
			summary: localize('levelUp.connectors.summary', "Connectors bring what lives in your other tools into chat. Connect a tool once, and the agent can look up your meetings and emails, read designs, and talk to your team for you, instead of you copying things over."),
			stepsTitle: localize('levelUp.connectors.stepsTitle', "Then just ask"),
			steps: examples.map(connector => ({ term: connector.displayName, text: connector.example })),
			tip: workspaceConnector && (workspaceConnector.evidenceKind === 'file'
				? localize('levelUp.connectors.workspaceFile', "Your workspace has {0}, so {1} is a good connector to start with.", workspaceConnector.evidence, workspaceConnector.connector.displayName)
				: localize('levelUp.connectors.workspacePackage', "Your workspace uses {0}, so {1} is a good connector to start with.", workspaceConnector.evidence, workspaceConnector.connector.displayName)),
			actions: suggested.map(connector => connect(connector, connector === workspaceConnector?.connector)),
			links: [{ id: 'browseConnectors', label: localize('levelUp.connectors.browse', "Browse all connectors"), commandId: AICustomizationManagementCommands.OpenMarketplace, args: [{ section: AICustomizationManagementSection.McpServers, sourceId: 'copilotConnectors' } satisfies IAICustomizationMarketplaceOpenTarget] }],
			illustration: connectorsIllustration,
			illustrationLabel: localize('levelUp.connectors.illustration', "After connecting Work IQ, Figma, and Slack, the agent finds what a meeting decided about the checkout page, builds the page from its Figma design, and tells the team on Slack that it's ready."),
			when: ContextKeyExpr.has('config.chat.customizations.copilotConnectors.enabled'),
		},
		{
			id: 'browser',
			level: LevelUpLevel.Intermediate,
			goal: LevelUpGoal.Automate,
			stage: LevelUpStage.QuickWins,
			keyword: localize('levelUp.browser.keyword', "Browser"),
			title: localize('levelUp.browser.title', "Let the agent test its own work"),
			summary: localize('levelUp.browser.summary', "You don't have to test everything the agent builds. When it works on something for the web, such as a website, have it check every change in the integrated browser. It opens the page, clicks through it, finds what's broken, and fixes it before it hands the result back to you."),
			steps: [
				{ term: localize('levelUp.browser.ask', "Ask for it:"), text: localize('levelUp.browser.askText', "\"Build a signup page, and test every change in the browser.\" Add it to your instructions, and you never have to ask again.") },
				{ term: localize('levelUp.browser.share', "Share the browser:"), text: localize('levelUp.browser.shareText', "you both see the pages the agent opens. To share a page you opened yourself, select Share with Agent.") },
				{ term: localize('levelUp.browser.point', "Point at things:"), text: localize('levelUp.browser.pointText', "select Add Element to Chat in the browser, then click the part of the page you mean.") },
			],
			actions: [{ id: 'openBrowser', label: localize('levelUp.browser.open', "Open Browser"), commandId: 'workbench.action.browser.open' }],
			illustration: browserIllustration,
			illustrationLabel: localize('levelUp.browser.illustration', "The agent opens its form in the integrated browser, finds a bug, fixes it, and confirms that the form works. Then the user selects the form's button in the browser and asks to make it bigger and green, and the agent changes it."),
			when: ContextKeyExpr.and(IsWebContext.negate(), ContextKeyExpr.has('config.workbench.browser.enableChatTools')),
		},
		{
			id: 'agentsWindow',
			level: LevelUpLevel.Advanced,
			goal: LevelUpGoal.WorkInParallel,
			stage: LevelUpStage.ScaleUp,
			keyword: localize('levelUp.agentsWindow.keyword', "Agents Window"),
			title: localize('levelUp.agentsWindow.title', "Run several agents at once"),
			summary: localize('levelUp.agentsWindow.summary', "The Agents window is made for working with many agents at once, across all your projects. Instead of waiting for the agent to finish a task, start the next one right away. Every task gets its own session that keeps running in the background, and you step in only when one needs you."),
			steps: [
				{ text: localize('levelUp.agentsWindow.step1', "Start a session for each task, in any of your projects.") },
				{ text: localize('levelUp.agentsWindow.step2', "The sessions list shows which ones are working, done, or waiting for your answer.") },
				{ text: localize('levelUp.agentsWindow.step3', "Review the changes of a session when it's done, and keep the ones you like.") },
			],
			actions: [{ id: 'openAgentsWindow', label: localize('levelUp.agentsWindow.open', "Open Agents Window"), commandId: SHOW_AGENTS_WINDOW_ENTRY_POINT_COMMAND_ID }],
			illustration: agentsWindowIllustration,
			illustrationLabel: localize('levelUp.agentsWindow.illustration', "Three sessions in three projects work at the same time in the Agents window. One asks for approval, gets it, and all three finish."),
			when: agentsWindowAvailable,
		},
		{
			id: 'worktrees',
			level: LevelUpLevel.Advanced,
			goal: LevelUpGoal.WorkInParallel,
			stage: LevelUpStage.ScaleUp,
			keyword: localize('levelUp.worktrees.keyword', "Worktrees"),
			title: localize('levelUp.worktrees.title', "Give each agent its own copy of your code"),
			summary: localize('levelUp.worktrees.summary', "Get more done by running several tasks at the same time, without them getting in each other's way. With a worktree, an agent works in its own copy of your code, on its own branch, while your main folder stays as it is. As soon as a task is ready, merge it, while the others keep working."),
			steps: [
				{ text: localize('levelUp.worktrees.step1', "When you start a session in the Agents window, choose New Worktree instead of Branch.") },
				{ text: localize('levelUp.worktrees.step2', "Every session is a chat: keep asking for changes until you like the result.") },
				{ text: localize('levelUp.worktrees.step3', "Merge a session as soon as it's ready. The others keep working.") },
			],
			tip: localize('levelUp.worktrees.tip', "After you send a task, think of another change the agent could make at the same time. Choose New Worktree when you send it, then switch between both tasks whenever one of them needs you."),
			illustration: worktreesIllustration,
			illustrationLabel: localize('levelUp.worktrees.illustration', "In the Agents window, the user sends three tasks one after the other, each in a new worktree. While the others work, the user asks the first session for a change, then merges it. The other sessions are merged as soon as they're done."),
			when: agentsWindowAvailable,
		},
		{
			id: 'computerUse',
			level: LevelUpLevel.Advanced,
			goal: LevelUpGoal.Automate,
			stage: LevelUpStage.ScaleUp,
			keyword: localize('levelUp.computerUse.keyword', "Computer Use"),
			title: localize('levelUp.computerUse.title', "Let the agent use your other apps"),
			summary: localize('levelUp.computerUse.summary', "Some work happens outside Velocity, in apps without a connector, such as a phone simulator or the desktop app you're building. With Computer Use, the agent sees and controls the apps on your computer like you do: it takes screenshots, clicks, and types."),
			steps: [
				{ term: localize('levelUp.computerUse.turnOn', "Turn it on:"), text: localize('levelUp.computerUse.turnOnText', "use the button below, or type /computer on in a Copilot chat. It stays on until you type /computer off.") },
				{ term: localize('levelUp.computerUse.ask', "Ask for it:"), text: localize('levelUp.computerUse.askText', "\"Run the app in the simulator, and check that signing in works.\"") },
				{ term: localize('levelUp.computerUse.approve', "Approve each app:"), text: localize('levelUp.computerUse.approveText', "the agent uses an app only after you allow it.") },
			],
			tip: localize('levelUp.computerUse.tip', "On macOS, Computer Use needs the Accessibility and Screen Recording permissions to control apps and capture their windows. The first time, it shows you how to grant them."),
			actions: [
				// Offered only once the host says that the organization allows it. The setting hides the button as soon as it changes.
				{ id: 'enableComputerUse', label: localize('levelUp.computerUse.enable', "Enable Computer Use"), commandId: ENABLE_COMPUTER_USE_COMMAND_ID, when: ContextKeyExpr.and(ChatContextKeys.computerUseAvailability.isEqualTo('disabled'), ContextKeyExpr.not(`config.${AgentHostComputerUseEnabledSettingId}`)) },
				{ id: 'turnOnComputerUse', label: localize('levelUp.computerUse.open', "Turn On Computer Use"), commandId: TURN_ON_COMPUTER_USE_COMMAND_ID, when: ChatContextKeys.computerUseAvailability.isEqualTo('off') },
			],
			illustration: computerUseIllustration,
			illustrationLabel: localize('levelUp.computerUse.illustration', "The user asks the agent to run the app in the simulator and check that signing in works, and turns on Computer Use when the agent asks. The agent takes a screenshot of the simulator, fills in the sign-in form, signs in, and reports that signing in works."),
			// An organization that turned Computer Use off hides it. While the host can't tell, as while it switches Computer Use on, the topic stays without its buttons.
			when: ContextKeyExpr.and(localAgentHost, ChatContextKeys.computerUseAvailability.notEqualsTo('blocked')),
		},
		{
			id: 'automations',
			level: LevelUpLevel.Advanced,
			goal: LevelUpGoal.Automate,
			stage: LevelUpStage.ScaleUp,
			keyword: localize('levelUp.automations.keyword', "Automations"),
			title: localize('levelUp.automations.title', "Put recurring work on autopilot"),
			summary: localize('levelUp.automations.summary', "Automations start a session on a schedule, with a prompt you write once. Use them for the work that comes back every day or week, such as a summary of what you did this week to share with your team, and find the results waiting for you."),
			steps: [
				{ text: localize('levelUp.automations.step1', "Describe the task, such as \"Summarize the emails I got yesterday\", and choose when it should run, such as every morning at 9:00.") },
				{ text: localize('levelUp.automations.step2', "Every run is a new session that you can review, continue, or archive.") },
			],
			tip: localize('levelUp.automations.tip', "Automations get more useful with connectors: with Work IQ, an automation can read your emails and meetings, and with Slack, it can post a summary for your team."),
			actions: [{ id: 'createAutomation', label: localize('levelUp.automations.create', "Create an Automation"), commandId: RUN_ONBOARDING_TRYOUT_COMMAND_ID, args: [AgentsWindowTryout.Automations] }],
			illustration: automationsIllustration,
			illustrationLabel: localize('levelUp.automations.illustration', "The user creates an automation that summarizes yesterday's emails every morning at 9:00. Each morning, a new session starts and does the work on its own."),
			when: ContextKeyExpr.and(agentsWindowAvailable, ContextKeyExpr.has('config.chat.automations.enabled')),
		},
	];
}
