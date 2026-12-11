/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../../base/common/errors.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/resources.js';
import { isHighSurrogate } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../../platform/agentHost/common/agent.js';
import { ModelRouterEnabledSettingId, ModelRouterSkillName } from '../../../../../platform/agentHost/common/modelRouterConfig.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { MANAGE_CHAT_COMMAND_ID, MODEL_ROUTERS_EDITOR_ID } from '../../common/constants.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { startCopilotChatWithPrompt } from '../agentSessions/copilotChatPrompt.js';
import { IChatWidgetService } from '../chat.js';
import { ModelRoutersEditor } from './modelRoutersEditor.js';
import { EDIT_DECISION_MODEL_ROUTER_COMMAND_ID, hasModelRoutersEditor, IModelRouterDecisionTarget, TUNE_DECISION_MODEL_ROUTER_COMMAND_ID } from './modelRoutersEditorInput.js';
import { getModelRouterTuningModel, isModelRouterListed } from './modelRoutersViewModel.js';

/** The router a decision's button is for, as it is now: buttons stay in a chat after a router or a setting changes. */
interface IDecisionRouter {
	readonly name: string;
	readonly file: URI;
	/** Whether the Model Routers editor of this window lists the router, which is then this window's own agent's to open and to change. */
	readonly inEditor: boolean;
}

/** Finds the router among the models of the chat the decision was made in. The user is told when there is nothing to open. */
function findDecisionRouter(accessor: ServicesAccessor, target: IModelRouterDecisionTarget): IDecisionRouter | undefined {
	const notificationService = accessor.get(INotificationService);
	const languageModelsService = accessor.get(ILanguageModelsService);
	const metadata = languageModelsService.lookupLanguageModel(target.model);
	if (!metadata?.modelRouterRoutes) {
		notificationService.info(localize('modelRouterDecision.noRouter', "This model router is no longer available."));
		return undefined;
	}
	if (!metadata.detailsResource) {
		notificationService.info(localize('modelRouterDecision.noFile', "{0} has no file that can be opened from this window.", metadata.name));
		return undefined;
	}
	const file = URI.revive(metadata.detailsResource);
	// The editor lists the routers of this window's own agent. A router this window registered with another host is
	// read from a file here, which the editor only lists when this window's own agent has the router too.
	const inEditor = accessor.get(IConfigurationService).getValue(ModelRouterEnabledSettingId) === true
		&& hasModelRoutersEditor()
		&& isModelRouterListed(languageModelsService, file);
	return { name: metadata.name, file, inEditor };
}

async function openModelRoutersEditor(commandService: ICommandService): Promise<ModelRoutersEditor | undefined> {
	const pane = await commandService.executeCommand(MANAGE_CHAT_COMMAND_ID, undefined, SessionType.AgentHostCopilot, MODEL_ROUTERS_EDITOR_ID);
	return pane instanceof ModelRoutersEditor ? pane : undefined;
}

/** Opens the router that made a decision: in the Model Routers editor, or as its file where that editor does not list it. */
async function editDecisionModelRouter(accessor: ServicesAccessor, target: IModelRouterDecisionTarget): Promise<void> {
	const commandService = accessor.get(ICommandService);
	const editorService = accessor.get(IEditorService);
	const router = findDecisionRouter(accessor, target);
	if (!router) {
		return;
	}
	const editor = router.inEditor ? await openModelRoutersEditor(commandService) : undefined;
	if (editor) {
		await editor.openRouter(router.file);
	} else {
		await editorService.openEditor({ resource: router.file, options: { pinned: true } });
	}
}

/** The most of a message that a request about its decision quotes. */
const MAX_QUOTED_MESSAGE_LENGTH = 300;

/** A message on one line, however it was typed, and a short one. */
export function quoteDecisionMessage(message: string): string {
	const line = message.replace(/\s+/g, ' ').trim();
	if (line.length <= MAX_QUOTED_MESSAGE_LENGTH) {
		return line;
	}
	// Not half of a character that takes two code units.
	const end = isHighSurrogate(line.charCodeAt(MAX_QUOTED_MESSAGE_LENGTH - 1)) ? MAX_QUOTED_MESSAGE_LENGTH - 1 : MAX_QUOTED_MESSAGE_LENGTH;
	return `${line.slice(0, end).trimEnd()}…`;
}

/**
 * What a decision did with a message and why, as the start of a request to the model router skill. It ends where
 * the user says what should have happened. How well the routes matched the message on its own follows, as the
 * router can have done something else with the turn. A message that stayed because it continues earlier work
 * says that no route's wording decides that, so the skill does not reword a route for it.
 */
export function describeDecisionForTuning(target: IModelRouterDecisionTarget, fileName: string): string {
	const line = quoteDecisionMessage(target.text);
	const message = line ? `"${line}"` : localize('modelRouterDecision.tune.noText', "a message with no text");
	const did = describeDecisionOutcome(target, fileName, message);
	if (!target.matches?.length) {
		return did;
	}
	const matches = target.matches.map(match => localize('modelRouterDecision.tune.match', "{0} {1}%", match.route, match.percent)).join(', ');
	return localize('modelRouterDecision.tune.withMatches', "{0} On its own, the message matched: {1}.", did, matches);
}

function describeDecisionOutcome({ action, reason, route }: IModelRouterDecisionTarget, fileName: string, message: string): string {
	switch (reason) {
		case 'carriedOn': return localize('modelRouterDecision.tune.continues', "In {0}, {1} stayed on the {2} route because it continues earlier work, which no route's wording decides.", fileName, message, route);
		case 'wentBack': return localize('modelRouterDecision.tune.wentBack', "In {0}, {1} went back to the {2} route because it continues earlier work there, which no route's wording decides.", fileName, message, route);
		case 'movedUp': return localize('modelRouterDecision.tune.movedUp', "In {0}, {1} continues earlier work on a low-cost model, and moved up to the {2} route because it clearly matched it.", fileName, message, route);
		case 'unsureNewWork': return localize('modelRouterDecision.tune.unsureNewWork', "In {0}, {1} matched a route on a cheaper model, but the router was not sure enough that it starts new work to move the chat, so it stayed on the {2} route, which no route's wording decides.", fileName, message, route);
		case 'routeUnavailable': return localize('modelRouterDecision.tune.cannotUse', "In {0}, {1} matched a route that can't be used, so the chat stayed on the {2} route.", fileName, message, route);
		case 'chatTooLong': return localize('modelRouterDecision.tune.tooLong', "In {0}, {1} matched a route whose model the chat was too long for, so the chat stayed on the {2} route, which no route's wording decides.", fileName, message, route);
		case 'noClearFit':
		case 'noRouteWon':
		case 'noAnswer': return action === 'usedFirst'
			? localize('modelRouterDecision.tune.unclear.first', "In {0}, {1} matched no route clearly, so it ran on {2}, the first route.", fileName, message, route)
			: localize('modelRouterDecision.tune.unclear.stayed', "In {0}, {1} matched no route clearly, so the chat stayed on the {2} route.", fileName, message, route);
		case 'freshPick':
		case 'newWork':
		case 'sameRouteWon': return localize('modelRouterDecision.tune.matched', "In {0}, {1} went to the {2} route.", fileName, message, route);
	}
}

/**
 * Starts a chat with the model router skill about a decision, with what the router did filled in and not sent,
 * for the user to say what should have happened. The skill changes the router's file, which only this window's
 * own agent can reach. The chat starts on the model the router falls back to, not on the router it is about.
 */
async function tuneDecisionModelRouter(accessor: ServicesAccessor, target: IModelRouterDecisionTarget): Promise<void> {
	const commandService = accessor.get(ICommandService);
	const chatWidgetService = accessor.get(IChatWidgetService);
	const notificationService = accessor.get(INotificationService);
	const languageModelsService = accessor.get(ILanguageModelsService);
	const isSessionsWindow = !!accessor.get(IWorkbenchEnvironmentService).isSessionsWindow;
	const router = findDecisionRouter(accessor, target);
	if (!router) {
		return;
	}
	if (!router.inEditor) {
		notificationService.info(localize('modelRouterDecision.cannotTune', "{0} can't be tuned from this window. Use Edit Manually to open it.", router.name));
		return;
	}
	try {
		await startCopilotChatWithPrompt(`/${ModelRouterSkillName} ${describeDecisionForTuning(target, basename(router.file))} `, isSessionsWindow, commandService, chatWidgetService, COPILOT_CLI_AGENT_PROVIDER_ID, getModelRouterTuningModel(languageModelsService, router.file));
	} catch (error) {
		notificationService.error(localize('modelRouterDecision.tuneFailed', "The chat to tune {0} could not be started. {1}", router.name, getErrorMessage(error)));
	}
}

/** Registers what the buttons of a routing decision do. */
export function registerModelRouterDecisionCommands(): IDisposable {
	const store = new DisposableStore();
	store.add(CommandsRegistry.registerCommand(EDIT_DECISION_MODEL_ROUTER_COMMAND_ID, (accessor, target: IModelRouterDecisionTarget) => editDecisionModelRouter(accessor, target)));
	store.add(CommandsRegistry.registerCommand(TUNE_DECISION_MODEL_ROUTER_COMMAND_ID, (accessor, target: IModelRouterDecisionTarget) => tuneDecisionModelRouter(accessor, target)));
	return store;
}
