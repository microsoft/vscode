/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../../base/common/errors.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { isHighSurrogate } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ModelRouterEnabledSettingId } from '../../../../../platform/agentHost/common/modelRouterConfig.js';
import { isSameModelReference, type IModelRouterRoute } from '../../../../../platform/agentHost/common/modelRouter.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { MANAGE_CHAT_COMMAND_ID, MODEL_ROUTERS_EDITOR_ID } from '../../common/constants.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { ModelRoutersEditor } from './modelRoutersEditor.js';
import { ADD_DECISION_TO_MODEL_ROUTE_COMMAND_ID, EDIT_DECISION_MODEL_ROUTER_COMMAND_ID, hasModelRoutersEditor, IModelRouterDecisionTarget } from './modelRoutersEditorInput.js';
import { isModelRouterListed, ModelRoutersViewModel } from './modelRoutersViewModel.js';

/** The router a decision's button is for, as it is now: buttons stay in a chat after a router or a setting changes. */
interface IDecisionRouter {
	readonly name: string;
	readonly file: URI;
	/** Whether the Model Routers editor of this window lists the router, and can open it. */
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

/** The most of a message that is added to a route's wording. */
const MAX_ADDED_TEXT_LENGTH = 300;

/**
 * A message as an example request of a route: one line of the route's wording, however it was typed, and a
 * short one, as the wording is sent with every decision.
 */
export function modelRouteExampleOf(message: string): string {
	const line = message.replace(/\s+/g, ' ').trim();
	if (line.length <= MAX_ADDED_TEXT_LENGTH) {
		return line;
	}
	// Not half of a character that takes two code units.
	const end = isHighSurrogate(line.charCodeAt(MAX_ADDED_TEXT_LENGTH - 1)) ? MAX_ADDED_TEXT_LENGTH - 1 : MAX_ADDED_TEXT_LENGTH;
	return `${line.slice(0, end).trimEnd()}…`;
}

interface IRoutePickItem extends IQuickPickItem {
	readonly route: number;
}

/** Whether a route of the file is the one a turn ran on. Only a sure match counts: a name, or a model the route alone lists. */
function isDecisionRoute(route: IModelRouterRoute, routes: readonly IModelRouterRoute[], target: IModelRouterDecisionTarget): boolean {
	if (target.routeName !== undefined) {
		return route.name === target.routeName;
	}
	const lists = (candidate: IModelRouterRoute) => !candidate.name && candidate.models.some(model => isSameModelReference(model, target.routeModel ?? ''));
	return lists(route) && routes.filter(lists).length === 1;
}

/**
 * Adds the message a decision was about to the wording of a route the user picks, in the form, where it is
 * theirs to change and save. The pick and the form show one reading of the file, so that saving checks the
 * file against what was picked from.
 */
async function addDecisionToModelRoute(accessor: ServicesAccessor, target: IModelRouterDecisionTarget): Promise<void> {
	const commandService = accessor.get(ICommandService);
	const notificationService = accessor.get(INotificationService);
	const quickInputService = accessor.get(IQuickInputService);
	const instantiationService = accessor.get(IInstantiationService);
	const router = findDecisionRouter(accessor, target);
	if (!router) {
		return;
	}
	const store = new DisposableStore();
	try {
		const viewModel = store.add(instantiationService.createInstance(ModelRoutersViewModel));
		const item = router.inEditor ? viewModel.routers.find(candidate => isEqual(candidate.file, router.file)) : undefined;
		if (!item || !viewModel.canEdit(item)) {
			notificationService.info(localize('modelRouterDecision.cannotChange', "{0} can't be changed from this window. Use Edit Router to open it.", router.name));
			return;
		}
		const read = await viewModel.readRouter(item);
		const routes = read.router.routes;
		const picked = await quickInputService.pick<IRoutePickItem>(routes.map((route, index) => ({
			route: index,
			label: route.name ?? localize('modelRouterDecision.routePosition', "Route {0}: {1}", index + 1, route.models.join(', ')),
			description: isDecisionRoute(route, routes, target) ? localize('modelRouterDecision.routeUsed', "Originally used") : undefined,
			detail: route.when,
		})), {
			title: localize('modelRouterDecision.pickRoute.title', "Add as Example"),
			placeHolder: localize('modelRouterDecision.pickRoute', "Pick the route of {0} this message is an example of", basename(read.file)),
			matchOnDetail: true,
		});
		if (!picked) {
			return;
		}
		const editor = await openModelRoutersEditor(commandService);
		if (!editor) {
			notificationService.info(localize('modelRouterDecision.noEditor', "Model Routers could not be opened."));
			return;
		}
		editor.openRouterWithAddition(read, { route: picked.route, text: modelRouteExampleOf(target.text) });
	} catch (error) {
		notificationService.error(localize('modelRouterDecision.addFailed', "The message could not be added to {0}. {1}", router.name, getErrorMessage(error)));
	} finally {
		store.dispose();
	}
}

/** Registers what the buttons of a routing decision do. */
export function registerModelRouterDecisionCommands(): IDisposable {
	const store = new DisposableStore();
	store.add(CommandsRegistry.registerCommand(EDIT_DECISION_MODEL_ROUTER_COMMAND_ID, (accessor, target: IModelRouterDecisionTarget) => editDecisionModelRouter(accessor, target)));
	store.add(CommandsRegistry.registerCommand(ADD_DECISION_TO_MODEL_ROUTE_COMMAND_ID, (accessor, target: IModelRouterDecisionTarget) => addDecisionToModelRoute(accessor, target)));
	return store;
}
