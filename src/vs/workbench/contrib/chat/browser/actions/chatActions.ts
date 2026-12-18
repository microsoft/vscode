/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { alert } from '../../../../../base/browser/ui/aria/aria.js';
import { WorkbenchActionExecutedClassification, WorkbenchActionExecutedEvent } from '../../../../../base/common/actions.js';
import { coalesce } from '../../../../../base/common/arrays.js';
import { disposableTimeout, raceTimeout, timeout } from '../../../../../base/common/async.js';
import { autorun, observableFromEvent, ObservablePromise } from '../../../../../base/common/observable.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { safeIntl } from '../../../../../base/common/date.js';
import { Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { DisposableMap, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { language } from '../../../../../base/common/platform.js';
import { basename } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorAction2 } from '../../../../../editor/browser/editorExtensions.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, ICommandPaletteOptions, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsLinuxContext, IsWindowsContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import product from '../../../../../platform/product/common/product.js';
import { GitHubPaths, IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { ViewContainerLocation } from '../../../../common/views.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ACTIVE_GROUP, AUX_WINDOW_GROUP, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { NewTabButtonEntryAction, NewTabButtonHidden } from '../../../../browser/parts/editor/newTabButton.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { EXTENSIONS_CATEGORY, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { SCMHistoryItemChangeRangeContentProvider, ScmHistoryItemChangeRangeUriFields } from '../../../scm/browser/scmHistoryChatContext.js';
import { ISCMService } from '../../../scm/common/scm.js';
import { IChatAgentResult, IChatAgentService } from '../../common/participants/chatAgents.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatInputNoticeHubService } from '../widget/input/chatInputNoticeHub.js';
import { ModifiedFileEntryState } from '../../common/editing/chatEditingService.js';
import { IChatModel, IChatResponseModel } from '../../common/model/chatModel.js';
import { ChatMode, IChatMode, IChatModes, IChatModeService, isBuiltinChatMode } from '../../common/chatModes.js';
import { agentReg } from '../../common/requestParser/chatRequestParser.js';
import { ElicitationState, IChatService, IChatToolInvocation } from '../../common/chatService/chatService.js';
import { formatAgentFeedbackPrompt, IChatRequestVariableEntry, isAgentFeedbackVariableEntry, ISCMHistoryItemChangeRangeVariableEntry, ISCMHistoryItemChangeVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { IChatRequestViewModel, IChatResponseViewModel, isRequestVM } from '../../common/model/chatViewModel.js';
import { IChatViewHostService } from '../chatViewHost.js';
import { IChatWidgetHistoryService } from '../../common/widget/chatWidgetHistoryService.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatProgressAnimation, ChatProgressVerbosity, getDefaultNewChatSessionTypeAndReason } from '../../common/constants.js';
import { ILanguageModelChatSelector, ILanguageModelsService } from '../../common/languageModels.js';
import { CopilotUsageExtensionFeatureId } from '../../common/languageModelStats.js';
import { ILanguageModelToolsConfirmationService } from '../../common/tools/languageModelToolsConfirmationService.js';
import { ILanguageModelToolsService, IToolData, IToolSet, isToolSet, ToolAndToolSetEnablementMap } from '../../common/tools/languageModelToolsService.js';
import { ChatViewId, IChatWidget, IChatWidgetService, isIChatViewViewContext } from '../chat.js';
import { IChatEditorOptions } from '../widgetHosts/editor/chatEditor.js';
import { ChatEditorInput, showClearEditingSessionConfirmation } from '../widgetHosts/editor/chatEditorInput.js';
import { convertBufferToScreenshotVariable } from '../attachments/chatScreenshotContext.js';
import { getChatSessionType, getNewChatSessionResource } from '../../common/model/chatUri.js';
import { isAgentHostSessionResource, localChatSessionType } from '../../common/chatSessionsService.js';
import { COPILOT_HOOKS_REFERENCE_URL, getDocumentationUrl, PromptsType } from '../../common/promptSyntax/promptTypes.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ChatViewPane } from '../widgetHosts/viewPane/chatViewPane.js';

export const CHAT_CATEGORY = localize2('chat.category', 'Chat');

/** Opens host-wide tool approvals for an agent host session; resolves false when the host is unavailable. */
export const MANAGE_AGENT_HOST_TOOL_APPROVALS_COMMAND_ID = '_chat.agentHost.manageToolApprovals';

const COPILOT_CLI_AGENT_HOST_PROVIDER_ID = 'copilotcli';

export const ACTION_ID_NEW_CHAT = `workbench.action.chat.newChat`;
export const ACTION_ID_NEW_EDIT_SESSION = `workbench.action.chat.newEditSession`;
export const ACTION_ID_OPEN_CHAT = 'workbench.action.openChat';
export const CHAT_OPEN_ACTION_ID = 'workbench.action.chat.open';
export const CHAT_SETUP_ACTION_ID = 'workbench.action.chat.triggerSetup';
export const CHAT_SETUP_SUPPORT_ANONYMOUS_ACTION_ID = 'workbench.action.chat.triggerSetupSupportAnonymousAction';
const TOGGLE_CHAT_ACTION_ID = 'workbench.action.chat.toggle';

export const GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID = 'workbench.action.chat.generateAgentInstructions';
export const GENERATE_ON_DEMAND_INSTRUCTIONS_COMMAND_ID = 'workbench.action.chat.generateOnDemandInstructions';
export const GENERATE_PROMPT_COMMAND_ID = 'workbench.action.chat.generatePrompt';
export const GENERATE_SKILL_COMMAND_ID = 'workbench.action.chat.generateSkill';
export const GENERATE_AGENT_COMMAND_ID = 'workbench.action.chat.generateAgent';
export const GENERATE_HOOK_COMMAND_ID = 'workbench.action.chat.generateHook';
export const INSERT_FORK_CONVERSATION_COMMAND_ID = 'workbench.action.chat.insertForkConversationCommand';
export const INSERT_TROUBLESHOOT_COMMAND_ID = 'workbench.action.chat.insertTroubleshootCommand';

/** Opens a customization request using skills only when the destination chat is Local. */
export async function openCustomizationChat(accessor: ServicesAccessor, type: PromptsType | 'init', workspaceFolder?: URI, preferences?: string): Promise<void> {
	const commandService = accessor.get(ICommandService);
	const widgetService = accessor.get(IChatWidgetService);
	const widget = await widgetService.revealWidget();
	if (!widget) {
		return;
	}

	const sessionResource = widget.viewModel?.sessionResource;
	let query: string;
	let documentation: IChatRequestVariableEntry | undefined;
	if (sessionResource && getChatSessionType(sessionResource) === localChatSessionType) {
		query = type === 'init' ? preferences ? `/init ${preferences}` : '/init' : `/create-${type} `;
	} else {
		const documentationUrl = type === PromptsType.hook ? COPILOT_HOOKS_REFERENCE_URL : getDocumentationUrl(type === 'init' ? PromptsType.instructions : type);
		const documentationResource = URI.parse(documentationUrl);
		documentation = {
			kind: 'generic',
			id: documentationUrl,
			name: localize('generateCustomization.documentation', "Documentation"),
			icon: Codicon.book,
			value: documentationResource,
			references: [{ reference: documentationResource, kind: 'reference' }],
		};
		switch (type) {
			case 'init':
				query = preferences
					? localize('generateCustomizations.request', "Generate agent customizations. {0}", preferences)
					: localize('generateInstructions.request', "Analyze this codebase and create agent instructions for it. Follow the attached documentation.");
				break;
			case PromptsType.instructions:
				query = localize('generateOnDemandInstructions.request', "Create a new on-demand instructions file. Ask me for the instructions name and purpose and user or workspace location. Do not ask further but come up with a first draft. Check {0}. Finish with a file link to the generated instructions.\n", documentationUrl);
				break;
			case PromptsType.prompt:
				query = localize('generatePrompt.request', "Create a new reusable prompt file. Ask me for the prompt name and purpose and user or workspace location. Do not ask further but come up with a first draft. Check {0}. Finish with a file link to the generated prompt.\n", documentationUrl);
				break;
			case PromptsType.skill:
				query = localize('generateSkill.request', "Create a new skill with a SKILL.md file. Ask me for the skill name and purpose and user or workspace location. Do not ask further but come up with a first draft. Check {0}. Finish with a file link to the generated skill.\n", documentationUrl);
				break;
			case PromptsType.agent:
				query = localize('generateAgent.request', "Create a new custom agent file. Ask me for the agent name and purpose and user or workspace location. Do not ask further but come up with a first draft. Check {0}. Finish with a file link to the generated agent.\n", documentationUrl);
				break;
			case PromptsType.hook:
				query = localize('generateHook.request', "Create a new hook in the GitHub Copilot hooks format. Ask me for the hook name and purpose and user or workspace location. Do not ask further but come up with a first draft. Put a workspace hook in a .json file in .github/hooks at the root of the git repository, and a user hook in the hooks folder of the Copilot home: ~/.copilot/hooks by default, or $COPILOT_HOME/hooks when COPILOT_HOME is set. Follow {0}: use \"version\": 1 and camelCase event names such as preToolUse, not PascalCase names such as PreToolUse. Finish with a file link to the generated hook.\n", documentationUrl);
				break;
		}
	}

	const isPartialQuery = type !== 'init';
	// Only immediate submission needs the documentation up front; otherwise it would be inserted into the old draft.
	if (documentation && !isPartialQuery) {
		widget.attachmentModel.addContext(documentation);
	}
	await commandService.executeCommand(CHAT_OPEN_ACTION_ID, {
		mode: 'agent',
		query,
		isPartialQuery,
		attachFiles: workspaceFolder ? [workspaceFolder] : undefined,
	} satisfies IChatViewOpenOptions);
	if (documentation && isPartialQuery) {
		widget.attachmentModel.addContext(documentation);
	}
}

const defaultChat = {
	provider: product.defaultChatAgent?.provider ?? { enterprise: { id: '' } },
	completionsAdvancedSetting: product.defaultChatAgent?.completionsAdvancedSetting ?? '',
	completionsMenuCommand: product.defaultChatAgent?.completionsMenuCommand ?? '',
};

/** Options of `workbench.action.newChatWindow`. */
export interface INewChatWindowOptions {
	/** The name of the agent (mode) the new chat starts with, e.g. a custom agent contributed by an extension. */
	readonly mode?: string;
	/** Text to put into the chat input, without sending it. */
	readonly query?: string;
	/** Options of the new window, merged over the defaults (compact, 640x640). */
	readonly auxiliary?: IEditorOptions['auxiliary'];
}

/**
 * Resolves the named mode once the widget offers it, or `undefined` after the timeout or when the widget goes away.
 * Custom agents may still be loading in a new window: they arrive by replacing the modes or by changing them in place.
 */
function waitForChatMode(widget: IChatWidget, widgetService: IChatWidgetService, requested: string | IChatMode, timeoutMs: number): Promise<IChatMode | undefined> {
	function findMode(modes: IChatModes): IChatMode | undefined {
		if (typeof requested === 'string') {
			return modes.findModeByName(requested);
		}
		// Match the registered agent across widgets, then use the same name precedence as registration.
		const custom = modes.custom;
		return custom.find(mode => mode.id === requested.id)
			?? custom.findLast(mode => mode.name.get() === requested.name.get());
	}

	// Before model binding the input can still offer cached local modes, not the destination's modes.
	const waitForModel = typeof requested !== 'string' && !widget.viewModel;
	const initial = waitForModel ? undefined : findMode(widget.input.currentChatModesObs.get());
	if (initial) {
		return Promise.resolve(initial);
	}
	return new Promise(resolve => {
		const store = new DisposableStore();
		const settle = (mode: IChatMode | undefined) => {
			store.dispose();
			resolve(mode);
		};
		const viewModel = waitForModel ? observableFromEvent(widget, widget.onDidChangeViewModel, () => widget.viewModel) : undefined;
		store.add(autorun(reader => {
			if (viewModel && !viewModel.read(reader)) {
				return;
			}
			const modes = widget.input.currentChatModesObs.read(reader);
			reader.store.add(modes.onDidChange(() => {
				const mode = findMode(modes);
				if (mode) {
					settle(mode);
				}
			}));
			const mode = findMode(modes);
			if (mode) {
				settle(mode);
			}
		}));
		store.add(widgetService.onDidRemoveWidget(removed => {
			if (removed === widget) {
				settle(undefined);
			}
		}));
		disposableTimeout(() => settle(undefined), timeoutMs, store);
	});
}

export interface IChatViewOpenOptions {
	/**
	 * The query for chat.
	 */
	query: string;
	/**
	 * Prefill the query without sending it. Undo restores any draft it replaces.
	 */
	isPartialQuery?: boolean;
	/**
	 * A list of tools IDs with `canBeReferencedInPrompt` that will be resolved and attached if they exist.
	 */
	toolIds?: string[];
	/**
	 * Any previous chat requests and responses that should be shown in the chat view.
	 */
	previousRequests?: IChatViewOpenRequestEntry[];
	/**
	 * Whether a screenshot of the focused window should be taken and attached
	 */
	attachScreenshot?: boolean;
	/**
	 * A list of file URIs to attach to the chat as context.
	 */
	attachFiles?: (URI | { uri: URI; range: IRange })[];
	/**
	 * A list of source control history item changes to attach to the chat as context.
	 */
	attachHistoryItemChanges?: { uri: URI; historyItemId: string }[];
	/**
	 * A list of source control history item change ranges to attach to the chat as context.
	 */
	attachHistoryItemChangeRanges?: {
		start: { uri: URI; historyItemId: string };
		end: { uri: URI; historyItemId: string };
	}[];
	/**
	 * The mode ID or name to open the chat in.
	 */
	mode?: ChatModeKind | string;

	/**
	 * The language model selector to use for the chat.
	 * An Error will be thrown if there's no match. If there are multiple
	 * matches, the first match will be used.
	 *
	 * Examples:
	 *
	 * ```
	 * {
	 *   id: 'claude-sonnet-4',
	 *   vendor: 'copilot'
	 * }
	 * ```
	 *
	 * Use `claude-sonnet-4` from any vendor:
	 *
	 * ```
	 * {
	 *   id: 'claude-sonnet-4',
	 * }
	 * ```
	 */
	modelSelector?: ILanguageModelChatSelector;

	/**
	 * Wait to resolve the command until the chat response reaches a terminal state (complete, error, or pending user confirmation, etc.).
	 */
	blockOnResponse?: boolean;

	/**
	 * A list of tool identifiers to include. When specified alone, only these tools will be enabled.
	 * Identifiers can be tool IDs, tool reference names (`toolReferenceName`),
	 * toolset IDs, or toolset reference names (`referenceName`).
	 * When a toolset identifier matches, all tools in that toolset are included.
	 * Can be combined with `toolsExclude` for fine-grained control.
	 */
	toolsInclude?: string[];

	/**
	 * A list of tool identifiers to exclude. When specified alone, all tools except these will be enabled.
	 * Identifiers can be tool IDs, tool reference names (`toolReferenceName`),
	 * toolset IDs, or toolset reference names (`referenceName`).
	 * When a toolset identifier matches, all tools in that toolset are excluded.
	 * Can be combined with `toolsInclude` - exclusions are applied after inclusions.
	 * Explicit tool references in `toolsInclude` override toolset exclusions,
	 * but explicit tool exclusions always win.
	 */
	toolsExclude?: string[];

	/**
	 * Submits `query` without taking over the input box, keeping any draft the user
	 * has typed and omitting its attachments from the request. For maintenance
	 * commands such as `/compact` that are not user messages.
	 *
	 * Mutually exclusive with `attachScreenshot`, `attachFiles`,
	 * `attachHistoryItemChanges`, `attachHistoryItemChangeRanges` and `toolIds`:
	 * those attach context via the input box, which this option deliberately
	 * excludes from the request.
	 */
	preserveInput?: boolean;
}

export interface IChatViewOpenRequestEntry {
	request: string;
	response: string;
}

const OPEN_CHAT_QUOTA_EXCEEDED_DIALOG = 'workbench.action.chat.openQuotaExceededDialog';

/** Whether opening chat with `opts`, or in `mode`, asks for what only local chat serves: Ask or Edit mode, or a chat participant. */
function requiresLocalChat(opts: IChatViewOpenOptions | undefined, mode: IChatMode | undefined, chatAgentService: IChatAgentService): boolean {
	const kind = opts?.mode ?? mode?.kind;
	if (kind === ChatModeKind.Ask || kind === ChatModeKind.Edit) {
		return true;
	}
	// Only a registered participant needs local chat: a query may start with `@` for other reasons, such as a decorator
	const name = opts?.query?.trimStart().match(agentReg)?.[1];
	return !!name && (chatAgentService.getAgentsByName(name).length > 0 || !!chatAgentService.getAgentByFullyQualifiedId(name));
}

abstract class OpenChatGlobalAction extends Action2 {
	constructor(overrides: Pick<ICommandPaletteOptions, 'keybinding' | 'title' | 'id' | 'menu'>, private readonly mode?: IChatMode, precondition?: ContextKeyExpression) {
		super({
			...overrides,
			icon: Codicon.chatSparkle,
			f1: true,
			category: CHAT_CATEGORY,
			precondition: ContextKeyExpr.and(
				ChatContextKeys.Setup.hidden.negate(),
				ChatContextKeys.Setup.disabledInWorkspace.negate(),
				precondition,
			)
		});
	}

	override async run(accessor: ServicesAccessor, opts?: string | IChatViewOpenOptions): Promise<IChatAgentResult & { type?: 'confirmation' } | undefined> {
		opts = typeof opts === 'string' ? { query: opts } : opts;

		const widgetService = accessor.get(IChatWidgetService);
		// The Agents view shows sessions, not local chat: what only local chat serves is not available there. The Ask and Edit
		// mode actions are disabled by their precondition; this covers what a precondition cannot see, the arguments, such as
		// a mode or a chat participant that the caller asks for.
		if (accessor.get(IContextKeyService).getContextKeyValue<boolean>(ChatContextKeys.agentsViewActive.key) && requiresLocalChat(opts, this.mode, accessor.get(IChatAgentService))) {
			accessor.get(INotificationService).info(localize('chat.localChatUnavailable', "Ask and Edit modes and chat participants are not available while the Agents view is enabled."));
			return;
		}

		const chatService = accessor.get(IChatService);
		const toolsService = accessor.get(ILanguageModelToolsService);
		const hostService = accessor.get(IHostService);
		const chatAgentService = accessor.get(IChatAgentService);
		const instaService = accessor.get(IInstantiationService);
		const commandService = accessor.get(ICommandService);
		const fileService = accessor.get(IFileService);
		const languageModelService = accessor.get(ILanguageModelsService);
		const scmService = accessor.get(ISCMService);
		const logService = accessor.get(ILogService);
		const configurationService = accessor.get(IConfigurationService);

		let chatWidget = widgetService.lastFocusedWidget;
		// When this was invoked to switch to a mode via keybinding, and some chat widget is focused, use that one.
		// Otherwise, open the view.
		if (!this.mode || !chatWidget || !isAncestorOfActiveElement(chatWidget.domNode)) {
			chatWidget = await widgetService.revealWidget();
		}

		if (!chatWidget) {
			return;
		}

		let switchToMode = this.mode;
		if (opts?.mode) {
			switchToMode = chatWidget.input.currentChatModesObs.get().findModeByName(opts.mode);
		} else if (switchToMode && !isBuiltinChatMode(switchToMode)) {
			// A newly revealed widget may still be loading its own custom modes.
			switchToMode = await waitForChatMode(chatWidget, widgetService, switchToMode, 5000);
			if (!switchToMode) {
				return;
			}
		}
		if (switchToMode) {
			await this.handleSwitchToMode(switchToMode, chatWidget, instaService, commandService);
		}

		if (opts?.modelSelector) {
			const ids = await languageModelService.selectLanguageModels(opts.modelSelector);
			const id = ids.sort().at(0);
			if (!id) {
				throw new Error(`No language models found matching selector: ${JSON.stringify(opts.modelSelector)}.`);
			}

			const model = languageModelService.lookupLanguageModel(id);
			if (!model) {
				throw new Error(`Language model not loaded: ${id}.`);
			}

			chatWidget.input.setCurrentLanguageModel({ metadata: model, identifier: id }, true);
		}

		if (opts?.toolsInclude || opts?.toolsExclude) {
			const model = chatWidget.input.selectedLanguageModel.get()?.metadata;
			const allTools = Array.from(toolsService.getTools(model));
			const allToolSets = Array.from(toolsService.getToolSetsForModel(model));

			const result = computeToolEnablementMap({
				allTools,
				allToolSets,
				toolsInclude: opts.toolsInclude,
				toolsExclude: opts.toolsExclude,
			});

			for (const identifier of result.unknownIdentifiers) {
				logService.warn(`Tool filtering: Unknown identifier '${identifier}' - no matching tool or toolset found.`);
			}

			chatWidget.input.selectedToolsModel.set(result.enablementMap, true);
		}

		if (opts?.previousRequests?.length && chatWidget.viewModel) {
			for (const { request, response } of opts.previousRequests) {
				chatService.addCompleteRequest(chatWidget.viewModel.sessionResource, request, undefined, 0, { message: response });
			}
		}

		const partialQuery = opts?.isPartialQuery ? opts.query : undefined;
		if (partialQuery && !chatWidget.viewModel) {
			// Restoring the model would clear the input, but the model may never arrive if the chat cannot load.
			const viewModelChanged = Event.toPromise(chatWidget.onDidChangeViewModel);
			await raceTimeout(viewModelChanged, 5000, () => viewModelChanged.cancel());
		}

		// Resolve context before prefilling so a late attachment cannot edit the draft restored by Undo.
		const pendingAttachments: IChatRequestVariableEntry[] = [];
		const attach = (entry: IChatRequestVariableEntry) => {
			if (partialQuery) {
				pendingAttachments.push(entry);
			} else {
				chatWidget.attachmentModel.addContext(entry);
			}
		};
		if (opts?.attachScreenshot) {
			const screenshot = await hostService.getScreenshot();
			if (screenshot) {
				attach(convertBufferToScreenshotVariable(screenshot));
			}
		}
		if (opts?.attachFiles) {
			for (const file of opts.attachFiles) {
				const uri = file instanceof URI ? file : file.uri;
				const range = file instanceof URI ? undefined : file.range;

				if (!await fileService.exists(uri)) {
					continue;
				}
				if (partialQuery) {
					const entry = await chatWidget.attachmentModel.resolveFile(uri, range);
					if (entry) {
						pendingAttachments.push(entry);
					}
				} else {
					chatWidget.attachmentModel.addFile(uri, range);
				}
			}
		}
		if (opts?.attachHistoryItemChanges) {
			for (const historyItemChange of opts.attachHistoryItemChanges) {
				const repository = scmService.getRepository(URI.file(historyItemChange.uri.path));
				const historyProvider = repository?.provider.historyProvider.get();
				if (!historyProvider) {
					continue;
				}

				const historyItem = await historyProvider.resolveHistoryItem(historyItemChange.historyItemId);
				if (!historyItem) {
					continue;
				}

				attach({
					id: historyItemChange.uri.toString(),
					name: `${basename(historyItemChange.uri)}`,
					value: historyItemChange.uri,
					historyItem: historyItem,
					kind: 'scmHistoryItemChange'
				} satisfies ISCMHistoryItemChangeVariableEntry);
			}
		}
		if (opts?.attachHistoryItemChangeRanges) {
			for (const historyItemChangeRange of opts.attachHistoryItemChangeRanges) {
				const repository = scmService.getRepository(URI.file(historyItemChangeRange.end.uri.path));
				const historyProvider = repository?.provider.historyProvider.get();
				if (!repository || !historyProvider) {
					continue;
				}

				const [historyItemStart, historyItemEnd] = await Promise.all([
					historyProvider.resolveHistoryItem(historyItemChangeRange.start.historyItemId),
					historyProvider.resolveHistoryItem(historyItemChangeRange.end.historyItemId),
				]);
				if (!historyItemStart || !historyItemEnd) {
					continue;
				}

				const uri = historyItemChangeRange.end.uri.with({
					scheme: SCMHistoryItemChangeRangeContentProvider.scheme,
					query: JSON.stringify({
						repositoryId: repository.id,
						start: historyItemStart.id,
						end: historyItemChangeRange.end.historyItemId
					} satisfies ScmHistoryItemChangeRangeUriFields)
				});

				attach({
					id: uri.toString(),
					name: `${basename(uri)}`,
					value: uri,
					historyItemChangeStart: {
						uri: historyItemChangeRange.start.uri,
						historyItem: historyItemStart
					},
					historyItemChangeEnd: {
						uri: historyItemChangeRange.end.uri,
						historyItem: {
							...historyItemEnd,
							displayId: historyItemChangeRange.end.historyItemId
						}
					},
					kind: 'scmHistoryItemChangeRange'
				} satisfies ISCMHistoryItemChangeRangeVariableEntry);
			}
		}

		let resp: Promise<IChatResponseModel | undefined> | undefined;
		if (partialQuery) {
			chatWidget.input.showScrollbarUntilAccept();
			chatWidget.setInput(partialQuery, { undoable: true });
			if (pendingAttachments.length) {
				// Remove the draft's pills before addContext deduplicates against the attachments they own.
				const inlineAttachments = chatWidget.input.inlineAttachments;
				if (inlineAttachments && pendingAttachments.some(entry => inlineAttachments.isShownInline(entry))) {
					inlineAttachments.flushPendingChanges();
				}
				chatWidget.attachmentModel.addContext(...pendingAttachments);
			}
		} else if (opts?.query) {
			if (!chatWidget.viewModel) {
				await Event.toPromise(chatWidget.onDidChangeViewModel);
			}
			await waitForDefaultAgent(chatAgentService, chatWidget.input.currentModeKind);
			if (opts.preserveInput) {
				// Submit the query directly so the user's draft is never overwritten.
				resp = chatWidget.acceptInput(opts.query, { preserveInput: true });
			} else {
				chatWidget.setInput(opts.query);
				resp = chatWidget.acceptInput();
			}
		}

		if (opts?.toolIds && opts.toolIds.length > 0) {
			for (const toolId of opts.toolIds) {
				const tool = toolsService.getTool(toolId);
				if (tool) {
					chatWidget.attachmentModel.addContext({
						id: tool.id,
						name: tool.displayName,
						fullName: tool.displayName,
						value: undefined,
						icon: ThemeIcon.isThemeIcon(tool.icon) ? tool.icon : undefined,
						kind: 'tool'
					});
				}
			}
		}

		chatWidget.focusInput();

		if (opts?.blockOnResponse) {
			const response = await resp;
			if (response) {
				const autoReplyEnabled = configurationService.getValue<boolean>(ChatConfiguration.AutoReply);
				await new Promise<void>(resolve => {
					const d = response.onDidChange(async () => {
						if (response.isComplete) {
							d.dispose();
							resolve();
							return;
						}

						const pendingConfirmation = response.isPendingConfirmation.get();
						if (pendingConfirmation) {
							// Check if the pending confirmation is a question carousel that will be auto-replied.
							// Only question carousels are auto-replied; other confirmation types (tool approvals,
							// elicitations, etc.) should cause us to resolve immediately.
							const hasPendingQuestionCarousel = response.response.value.some(
								part => part.kind === 'questionCarousel' && !part.isUsed
							);
							if (autoReplyEnabled && hasPendingQuestionCarousel) {
								// Auto-reply will handle this question carousel, keep waiting
								return;
							}
							d.dispose();
							resolve();
						}
					});
				});

				const confirmationInfo = getPendingConfirmationInfo(response);
				if (confirmationInfo) {
					return { ...response.result, ...confirmationInfo };
				}
				return { ...response.result };
			}
		}

		return undefined;
	}

	private async handleSwitchToMode(switchToMode: IChatMode, chatWidget: IChatWidget, instaService: IInstantiationService, commandService: ICommandService): Promise<void> {
		const currentMode = chatWidget.input.currentModeKind;

		if (switchToMode) {
			const model = chatWidget.viewModel?.model;
			const chatModeCheck = model ? await instaService.invokeFunction(handleModeSwitch, currentMode, switchToMode.kind, model.getRequests().length, model) : { needToClearSession: false };
			if (!chatModeCheck) {
				return;
			}
			chatWidget.input.setChatMode(switchToMode.id, true, true);

			if (chatModeCheck.needToClearSession) {
				await commandService.executeCommand(ACTION_ID_NEW_CHAT);
			}
		}
	}
}

async function waitForDefaultAgent(chatAgentService: IChatAgentService, mode: ChatModeKind): Promise<void> {
	const defaultAgent = chatAgentService.getDefaultAgent(ChatAgentLocation.Chat, mode);
	if (defaultAgent) {
		return;
	}

	await Promise.race([
		Event.toPromise(Event.filter(chatAgentService.onDidChangeAgents, () => {
			const defaultAgent = chatAgentService.getDefaultAgent(ChatAgentLocation.Chat, mode);
			return Boolean(defaultAgent);
		})),
		timeout(60_000).then(() => { throw new Error('Timed out waiting for default agent'); })
	]);
}

/**
 * Information about a pending confirmation in a chat response.
 */
export type IChatPendingConfirmationInfo =
	| { type: 'confirmation'; kind: 'toolInvocation'; toolId: string }
	| { type: 'confirmation'; kind: 'toolPostApproval'; toolId: string }
	| { type: 'confirmation'; kind: 'confirmation'; title: string; data: unknown }
	| { type: 'confirmation'; kind: 'questionCarousel'; questions: unknown[] }
	| { type: 'confirmation'; kind: 'elicitation'; title: string };

/**
 * Extracts detailed information about the pending confirmation from a chat response.
 * Returns undefined if there is no pending confirmation.
 */
function getPendingConfirmationInfo(response: IChatResponseModel): IChatPendingConfirmationInfo | undefined {
	for (const part of response.response.value) {
		if (part.kind === 'toolInvocation') {
			const state = part.state.get();
			if (state.type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
				return {
					type: 'confirmation',
					kind: 'toolInvocation',
					toolId: part.toolId,
				};
			}
			if (state.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
				return {
					type: 'confirmation',
					kind: 'toolPostApproval',
					toolId: part.toolId,
				};
			}
		}
		if (part.kind === 'confirmation' && !part.isUsed) {
			return {
				type: 'confirmation',
				kind: 'confirmation',
				title: part.title,
				data: part.data,
			};
		}
		if (part.kind === 'questionCarousel' && !part.isUsed) {
			return {
				type: 'confirmation',
				kind: 'questionCarousel',
				questions: part.questions,
			};
		}
		if (part.kind === 'elicitation2' && part.state.get() === ElicitationState.Pending) {
			const title = part.title;
			return {
				type: 'confirmation',
				kind: 'elicitation',
				title: typeof title === 'string' ? title : title.value,
			};
		}
	}
	return undefined;
}

class PrimaryOpenChatGlobalAction extends OpenChatGlobalAction {
	constructor() {
		super({
			id: CHAT_OPEN_ACTION_ID,
			title: localize2('openChat', "Open Chat"),
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyI,
				mac: {
					primary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.KeyI
				}
			},
			menu: [{
				id: MenuId.ChatTitleBarMenu,
				group: 'a_open',
				order: 1
			}]
		});
	}
}

export function getOpenChatActionIdForMode(mode: IChatMode): string {
	return `workbench.action.chat.open${mode.name.get()}`;
}

export function registerCustomModeActions(chatWidgetService: IChatWidgetService, chatModeService: IChatModeService): IDisposable {
	const store = new DisposableStore();
	const actions = store.add(new DisposableMap<string, IDisposable & { mode: IChatMode }>());

	function sync(modes: IChatModes): void {
		// The last custom mode with a given name wins, but never shadows a builtin.
		const byName = new Map(modes.custom.map(mode => [mode.name.get(), mode]));
		for (const mode of modes.builtin) {
			byName.delete(mode.name.get());
		}
		for (const [name, action] of actions) {
			if (byName.get(name) !== action.mode) {
				actions.deleteAndDispose(name);
			}
		}
		for (const [name, mode] of byName) {
			if (!actions.has(name)) {
				const registration = registerAction2(class extends ModeOpenChatGlobalAction {
					constructor() { super(mode); }
				});
				actions.set(name, { mode, dispose: () => registration.dispose() });
			}
		}
	}

	const focusedWidget = observableFromEvent(chatWidgetService, chatWidgetService.onDidChangeFocusedSession, () => chatWidgetService.lastFocusedWidget);
	let localModes: ObservablePromise<IChatModes> | undefined;
	store.add(autorun(reader => {
		const chatModes = focusedWidget.read(reader)?.input.currentChatModesObs.read(reader)
			?? (localModes ??= new ObservablePromise(chatModeService.getLocalModes())).resolvedValue.read(reader);
		if (!chatModes) {
			actions.clearAndDisposeAll();
			return;
		}
		reader.store.add(chatModes.onDidChange(() => sync(chatModes)));
		sync(chatModes);
	}));
	return store;
}

export abstract class ModeOpenChatGlobalAction extends OpenChatGlobalAction {
	constructor(mode: IChatMode, keybinding?: ICommandPaletteOptions['keybinding']) {
		super({
			id: getOpenChatActionIdForMode(mode),
			title: localize2('openChatMode', "Open Chat ({0})", mode.label.get()),
			keybinding
		}, mode, mode.kind === ChatModeKind.Ask || mode.kind === ChatModeKind.Edit ? ChatContextKeys.agentsViewActive.negate() : undefined);
	}
}

/**
 * Registers the chat view mode choices and their View Mode submenu.
 */
export function registerChatViewModeActions(): IDisposable {
	const store = new DisposableStore();

	for (const [order, { mode, title }] of [
		{ mode: ChatProgressVerbosity.Compact, title: localize2('chat.viewMode.compact', "Compact") },
		{ mode: ChatProgressVerbosity.Verbose, title: localize2('chat.viewMode.verbose', "Verbose") },
		{ mode: ChatProgressVerbosity.Conversation, title: localize2('chat.viewMode.conversation', "Conversation") },
	].entries()) {
		store.add(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: `workbench.action.chat.viewMode.${mode}`,
					title,
					category: CHAT_CATEGORY,
					precondition: ChatContextKeys.enabled,
					toggled: ContextKeyExpr.and(
						ContextKeyExpr.notEquals(`config.${ChatConfiguration.PersistentProgress}`, ChatProgressAnimation.Off),
						ContextKeyExpr.equals(`config.${ChatConfiguration.PersistentProgressVerbosity}`, mode),
					),
					menu: {
						id: MenuId.ChatViewMode,
						group: '1_state',
						order,
						when: ChatContextKeys.enabled,
					},
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				const configurationService = accessor.get(IConfigurationService);
				const updatePreference = (key: ChatConfiguration, value: string) => configurationService.updateValue(key, value,
					configurationService.inspect(key).workspaceValue === undefined ? ConfigurationTarget.USER : ConfigurationTarget.WORKSPACE);
				await updatePreference(ChatConfiguration.PersistentProgressVerbosity, mode);
				if (configurationService.getValue<string>(ChatConfiguration.PersistentProgress) === ChatProgressAnimation.Off) {
					await updatePreference(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
				}
			}
		}));
	}

	store.add(MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
		submenu: MenuId.ChatViewMode,
		title: localize2('chat.viewMode', "View Mode"),
		group: '3_configure',
		order: 14,
		when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.equals('view', ChatViewId)),
	}));

	return store;
}

export function registerChatActions() {
	/**
	 * Returns the resource and creation metadata for a brand-new chat editor,
	 * honoring the remembered harness preference and then the configured default.
	 */
	function getNewChatEditorInput(accessor: ServicesAccessor): { resource: URI; options: IChatEditorOptions } {
		const resolved = getDefaultNewChatSessionTypeAndReason(accessor);
		return {
			resource: getNewChatSessionResource(resolved.sessionType),
			options: { pinned: true, sessionTypeSelectionReason: resolved.selectionReason },
		};
	}

	registerAction2(PrimaryOpenChatGlobalAction);
	registerAction2(class extends ModeOpenChatGlobalAction {
		constructor() { super(ChatMode.Ask); }
	});
	registerAction2(class extends ModeOpenChatGlobalAction {
		constructor() {
			super(ChatMode.Agent, {
				when: ContextKeyExpr.has(`config.${ChatConfiguration.AgentEnabled}`),
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyI,
				linux: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyI
				}
			},);
		}
	});
	registerAction2(class extends ModeOpenChatGlobalAction {
		constructor() { super(ChatMode.Edit); }
	});

	registerAction2(class ToggleChatAction extends Action2 {
		constructor() {
			super({
				id: TOGGLE_CHAT_ACTION_ID,
				title: localize2('toggleChat', "Toggle Chat"),
				category: CHAT_CATEGORY
			});
		}

		async run(accessor: ServicesAccessor) {
			const widgetService = accessor.get(IChatWidgetService);
			if (await accessor.get(IChatViewHostService).toggle()) {
				(await widgetService.revealWidget())?.focusInput();
			}
		}
	});


	registerAction2(class NewChatEditorAction extends Action2 {
		constructor() {
			super({
				id: ACTION_ID_OPEN_CHAT,
				title: localize2('interactiveSession.open', "New Chat Editor"),
				icon: Codicon.plus,
				f1: true,
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
				keybinding: {
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.CtrlCmd | KeyCode.KeyN,
					when: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.inChatEditor)
				},
				menu: [{
					id: MenuId.ChatTitleBarMenu,
					group: 'b_new',
					order: 0
				}, {
					id: MenuId.ChatNewMenu,
					group: '2_new',
					order: 2
				}, {
					id: MenuId.EditorTitle,
					group: 'navigation',
					when: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), NewTabButtonHidden, ChatContextKeys.newChatButtonExperimentIcon.notEqualsTo('copilot'), ChatContextKeys.newChatButtonExperimentIcon.notEqualsTo('new-session'), ChatContextKeys.newChatButtonExperimentIcon.notEqualsTo('comment')),
					order: 1
				}],
			});
		}

		async run(accessor: ServicesAccessor) {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			await widgetService.openSession(input.resource, ACTIVE_GROUP, input.options);
		}
	});

	registerAction2(class NewChatEditorFromNewTabButtonAction extends NewTabButtonEntryAction {
		constructor() {
			super({
				id: ACTION_ID_OPEN_CHAT + '.fromNewTabButton',
				title: localize2('interactiveSession.open', "New Chat Editor"),
				icon: Codicon.commentDiscussion,
				order: 3,
				when: ChatContextKeys.enabled
			});
		}

		protected override openTab(accessor: ServicesAccessor, group: IEditorGroup, options: IEditorOptions): Promise<unknown> {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			return widgetService.openSession(input.resource, group, { ...input.options, ...options });
		}
	});

	registerAction2(class NewChatEditorCopilotIconAction extends Action2 {
		constructor() {
			super({
				id: ACTION_ID_OPEN_CHAT + '.copilotIcon',
				title: localize2('interactiveSession.open', "New Chat Editor"),
				icon: Codicon.copilot,
				f1: false,
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
				menu: [{
					id: MenuId.EditorTitle,
					group: 'navigation',
					when: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), NewTabButtonHidden, ChatContextKeys.newChatButtonExperimentIcon.isEqualTo('copilot')),
					order: 1
				}],
			});
		}

		async run(accessor: ServicesAccessor) {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			await widgetService.openSession(input.resource, ACTIVE_GROUP, input.options);
		}
	});

	registerAction2(class NewChatEditorNewSessionIconAction extends Action2 {
		constructor() {
			super({
				id: ACTION_ID_OPEN_CHAT + '.newSessionIcon',
				title: localize2('interactiveSession.open', "New Chat Editor"),
				icon: Codicon.newSession,
				f1: false,
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
				menu: [{
					id: MenuId.EditorTitle,
					group: 'navigation',
					when: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), NewTabButtonHidden, ChatContextKeys.newChatButtonExperimentIcon.isEqualTo('new-session')),
					order: 1
				}],
			});
		}

		async run(accessor: ServicesAccessor) {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			await widgetService.openSession(input.resource, ACTIVE_GROUP, input.options);
		}
	});

	registerAction2(class NewChatEditorCommentIconAction extends Action2 {
		constructor() {
			super({
				id: ACTION_ID_OPEN_CHAT + '.commentIcon',
				title: localize2('interactiveSession.open', "New Chat Editor"),
				icon: Codicon.comment,
				f1: false,
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
				menu: [{
					id: MenuId.EditorTitle,
					group: 'navigation',
					when: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), NewTabButtonHidden, ChatContextKeys.newChatButtonExperimentIcon.isEqualTo('comment')),
					order: 1
				}],
			});
		}

		async run(accessor: ServicesAccessor) {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			await widgetService.openSession(input.resource, ACTIVE_GROUP, input.options);
		}
	});

	registerAction2(class NewChatEditorToSideAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.openChatToSide',
				title: localize2('interactiveSession.openToSide', "New Chat Editor to the Side"),
				f1: true,
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
			});
		}

		async run(accessor: ServicesAccessor) {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			await widgetService.openSession(input.resource, SIDE_GROUP, input.options);
		}
	});

	registerAction2(class NewChatWindowAction extends Action2 {
		constructor() {
			super({
				id: `workbench.action.newChatWindow`,
				title: localize2('interactiveSession.newChatWindow', "New Chat Window"),
				f1: true,
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
				menu: [{
					id: MenuId.ChatTitleBarMenu,
					group: 'b_new',
					order: 1
				}, {
					id: MenuId.ChatNewMenu,
					group: '2_new',
					order: 3
				}]
			});
		}

		async run(accessor: ServicesAccessor, options?: INewChatWindowOptions) {
			const widgetService = accessor.get(IChatWidgetService);
			const input = getNewChatEditorInput(accessor);
			const widget = await widgetService.openSession(input.resource, AUX_WINDOW_GROUP, { ...input.options, auxiliary: { compact: true, bounds: { width: 640, height: 640 }, ...options?.auxiliary } });
			if (!widget) {
				return;
			}
			if (options?.query !== undefined) {
				// Before waiting for the agent, so that what the user types meanwhile is kept.
				widget.setInput(options.query);
			}
			if (options?.mode) {
				const mode = await waitForChatMode(widget, widgetService, options.mode, 5000);
				if (mode) {
					widget.input.setChatMode(mode.id, false);
				}
			}
		}
	});

	registerAction2(class ClearChatInputHistoryAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.clearInputHistory',
				title: localize2('interactiveSession.clearHistory.label', "Clear Input History"),
				precondition: ChatContextKeys.enabled,
				category: CHAT_CATEGORY,
				f1: true,
			});
		}
		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			const historyService = accessor.get(IChatWidgetHistoryService);
			historyService.clearHistory();
		}
	});

	registerAction2(class FocusChatAction extends EditorAction2 {
		constructor() {
			super({
				id: 'chat.action.focus',
				title: localize2('actions.interactiveSession.focus', 'Focus Chat List'),
				precondition: ContextKeyExpr.and(ChatContextKeys.inChatInput),
				category: CHAT_CATEGORY,
				keybinding: [
					// On mac, require that the cursor is at the top of the input, to avoid stealing cmd+up to move the cursor to the top
					{
						when: ContextKeyExpr.and(ChatContextKeys.inputCursorAtTop, ChatContextKeys.inQuickChat.negate()),
						primary: KeyMod.CtrlCmd | KeyCode.UpArrow,
						weight: KeybindingWeight.EditorContrib,
					},
					// On win/linux, ctrl+up can always focus the chat list
					{
						when: ContextKeyExpr.and(ContextKeyExpr.or(IsWindowsContext, IsLinuxContext), ChatContextKeys.inQuickChat.negate()),
						primary: KeyMod.CtrlCmd | KeyCode.UpArrow,
						weight: KeybindingWeight.EditorContrib,
					},
					{
						when: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.inQuickChat),
						primary: KeyMod.CtrlCmd | KeyCode.DownArrow,
						weight: KeybindingWeight.WorkbenchContrib,
					}
				]
			});
		}

		runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor): void | Promise<void> {
			const editorUri = editor.getModel()?.uri;
			if (editorUri) {
				const widgetService = accessor.get(IChatWidgetService);
				widgetService.getWidgetByInputUri(editorUri)?.focusResponseItem();
			}
		}
	});

	registerAction2(class FocusMostRecentlyFocusedChatAction extends EditorAction2 {
		constructor() {
			super({
				id: 'workbench.chat.action.focusLastFocused',
				title: localize2('actions.interactiveSession.focusLastFocused', 'Focus Last Focused Chat List Item'),
				precondition: ContextKeyExpr.and(ChatContextKeys.inChatInput),
				category: CHAT_CATEGORY,
				keybinding: [
					// On mac, require that the cursor is at the top of the input, to avoid stealing cmd+up to move the cursor to the top
					{
						when: ContextKeyExpr.and(ChatContextKeys.inputCursorAtTop, ChatContextKeys.inQuickChat.negate()),
						primary: KeyMod.CtrlCmd | KeyCode.UpArrow | KeyMod.Shift,
						weight: KeybindingWeight.EditorContrib + 1,
					},
					// On win/linux, ctrl+up can always focus the chat list
					{
						when: ContextKeyExpr.and(ContextKeyExpr.or(IsWindowsContext, IsLinuxContext), ChatContextKeys.inQuickChat.negate()),
						primary: KeyMod.CtrlCmd | KeyCode.UpArrow | KeyMod.Shift,
						weight: KeybindingWeight.EditorContrib + 1,
					},
					{
						when: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.inQuickChat),
						primary: KeyMod.CtrlCmd | KeyCode.DownArrow | KeyMod.Shift,
						weight: KeybindingWeight.WorkbenchContrib + 1,
					}
				]
			});
		}

		runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor): void | Promise<void> {
			const editorUri = editor.getModel()?.uri;
			if (editorUri) {
				const widgetService = accessor.get(IChatWidgetService);
				widgetService.getWidgetByInputUri(editorUri)?.focusResponseItem(true);
			}
		}
	});

	registerAction2(class FocusChatInputAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.focusInput',
				title: localize2('interactiveSession.focusInput.label', "Focus Chat Input"),
				f1: false,
				keybinding: [
					{
						primary: KeyMod.CtrlCmd | KeyCode.DownArrow,
						weight: KeybindingWeight.WorkbenchContrib,
						when: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.inChatInput.negate(), ChatContextKeys.inQuickChat.negate()),
					},
					{
						when: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.inChatInput.negate(), ChatContextKeys.inQuickChat),
						primary: KeyMod.CtrlCmd | KeyCode.UpArrow,
						weight: KeybindingWeight.WorkbenchContrib,
					}
				]
			});
		}
		run(accessor: ServicesAccessor, ...args: unknown[]) {
			const widgetService = accessor.get(IChatWidgetService);
			widgetService.lastFocusedWidget?.focusInput();
		}
	});

	registerAction2(class FocusTodosViewAction extends Action2 {
		static readonly ID = 'workbench.action.chat.focusTodosView';

		constructor() {
			super({
				id: FocusTodosViewAction.ID,
				title: localize2('interactiveSession.focusTodosView.label', "Toggle Focus Between TODOs and Input"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent),
				keybinding: [{
					weight: KeybindingWeight.WorkbenchContrib + 1,
					primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyT,
					when: ContextKeyExpr.or(
						ContextKeyExpr.and(ChatContextKeys.inChatInput, ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent)),
						ContextKeyExpr.and(ChatContextKeys.inChatTodoList, ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Agent))
					),
				}]
			});
		}

		run(accessor: ServicesAccessor): void {
			const widgetService = accessor.get(IChatWidgetService);
			const widget = widgetService.lastFocusedWidget;

			if (!widget || !widget.toggleTodosViewFocus()) {
				alert(localize('chat.todoList.focusUnavailable', "No agent todos to focus right now."));
			}
		}
	});

	registerAction2(class FocusQuestionCarouselAction extends Action2 {
		static readonly ID = 'workbench.action.chat.focusQuestionCarousel';

		constructor() {
			super({
				id: FocusQuestionCarouselAction.ID,
				title: localize2('interactiveSession.focusQuestionCarousel.label', "Chat: Toggle Focus Between Question and Input"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.inChatSession,
				keybinding: [{
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyA,
					when: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.Editing.hasQuestionCarousel),
				}]
			});
		}

		run(accessor: ServicesAccessor): void {
			const widgetService = accessor.get(IChatWidgetService);
			const widget = widgetService.lastFocusedWidget;

			if (!widget || !widget.toggleQuestionCarouselFocus()) {
				alert(localize('chat.questionCarousel.focusUnavailable', "No chat question to focus right now."));
			}
		}
	});

	registerAction2(class PreviousQuestionCarouselQuestionAction extends Action2 {
		static readonly ID = 'workbench.action.chat.previousQuestion';

		constructor() {
			super({
				id: PreviousQuestionCarouselQuestionAction.ID,
				title: localize2('interactiveSession.previousQuestion.label', "Chat: Previous Question"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.Editing.hasQuestionCarousel),
				keybinding: [{
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.Alt | KeyCode.KeyP,
					when: ContextKeyExpr.and(ChatContextKeys.inChatQuestionCarousel, ChatContextKeys.Editing.hasQuestionCarousel),
				}]
			});
		}

		run(accessor: ServicesAccessor): void {
			const widgetService = accessor.get(IChatWidgetService);
			widgetService.lastFocusedWidget?.navigateToPreviousQuestion();
		}
	});

	registerAction2(class NextQuestionCarouselQuestionAction extends Action2 {
		static readonly ID = 'workbench.action.chat.nextQuestion';

		constructor() {
			super({
				id: NextQuestionCarouselQuestionAction.ID,
				title: localize2('interactiveSession.nextQuestion.label', "Chat: Next Question"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.Editing.hasQuestionCarousel),
				keybinding: [{
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.Alt | KeyCode.KeyN,
					when: ContextKeyExpr.and(ChatContextKeys.inChatQuestionCarousel, ChatContextKeys.Editing.hasQuestionCarousel),
				}]
			});
		}

		run(accessor: ServicesAccessor): void {
			const widgetService = accessor.get(IChatWidgetService);
			widgetService.lastFocusedWidget?.navigateToNextQuestion();
		}
	});

	registerAction2(class FocusQuestionCarouselTerminalAction extends Action2 {
		static readonly ID = 'workbench.action.chat.focusQuestionCarouselTerminal';

		constructor() {
			super({
				id: FocusQuestionCarouselTerminalAction.ID,
				title: localize2('interactiveSession.focusQuestionCarouselTerminal.label', "Chat: Focus Terminal from Question Carousel"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ContextKeyExpr.and(ChatContextKeys.inChatSession, ChatContextKeys.Editing.hasQuestionCarousel, ChatContextKeys.chatQuestionCarouselHasTerminal),
				keybinding: [{
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.Alt | KeyCode.KeyT,
					when: ContextKeyExpr.and(ChatContextKeys.inChatQuestionCarousel, ChatContextKeys.Editing.hasQuestionCarousel, ChatContextKeys.chatQuestionCarouselHasTerminal),
				}]
			});
		}

		run(accessor: ServicesAccessor): void {
			const widgetService = accessor.get(IChatWidgetService);
			widgetService.lastFocusedWidget?.focusQuestionCarouselTerminal();
		}
	});

	registerAction2(class FocusNoticeAction extends Action2 {
		// Kept as `focusTip` so existing keybindings and user settings continue to work.
		static readonly ID = 'workbench.action.chat.focusTip';

		constructor() {
			super({
				id: FocusNoticeAction.ID,
				title: localize2('interactiveSession.focusNotice.label', "Chat: Toggle Focus Between Notice and Input"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.inChatSession,
				keybinding: [{
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Slash,
					when: ContextKeyExpr.or(
						ChatContextKeys.inChatSession,
						ChatContextKeys.inChatTip,
					),
				}]
			});
		}

		run(accessor: ServicesAccessor): void {
			// Resolved through the notice hub rather than the chat widget service, as
			// chat inputs in different surfaces do not share a widget registry.
			if (!accessor.get(IChatInputNoticeHubService).toggleNoticeFocus()) {
				alert(localize('chat.notice.focusUnavailable', "No chat notice."));
			}
		}
	});

	registerAction2(class ShowContextUsageAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.showContextUsage',
				title: localize2('interactiveSession.showContextUsage.label', "Show Context Window Usage"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.enabled,
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			const widgetService = accessor.get(IChatWidgetService);
			const widget = widgetService.lastFocusedWidget ?? (await widgetService.revealWidget());
			widget?.input.showContextUsageDetails();
		}
	});

	registerAction2(class CompactAgentHostConversationAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.compactAgentHostConversation',
				title: localize2('interactiveSession.compactAgentHostConversation.label', "Compact Conversation"),
				category: CHAT_CATEGORY,
				precondition: ChatContextKeys.enabled,
				menu: {
					id: MenuId.ChatContextUsageActions,
					group: 'navigation',
					when: ContextKeyExpr.and(
						ChatContextKeys.chatIsAgentHostSession,
						ChatContextKeys.chatAgentHostProviderId.isEqualTo(COPILOT_CLI_AGENT_HOST_PROVIDER_ID)
					),
				},
			});
		}

		async run(_accessor: ServicesAccessor, widget?: IChatWidget): Promise<void> {
			// Compaction is a maintenance command, so keep any draft the user typed (#314664).
			await widget?.acceptInput('/compact', { preserveInput: true });
		}
	});

	registerAction2(class ToggleShowContextUsageAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.toggleShowContextUsage',
				title: localize2('chat.showContextUsage', "Show Context Usage"),
				category: CHAT_CATEGORY,
				toggled: ContextKeyExpr.equals(`config.${ChatConfiguration.ChatContextUsageEnabled}`, true),
				menu: {
					id: MenuId.ChatWelcomeContext,
					group: '1_display',
					order: 1,
					when: ChatContextKeys.inChatEditor.negate()
				}
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			const configurationService = accessor.get(IConfigurationService);
			const currentValue = configurationService.getValue<boolean>(ChatConfiguration.ChatContextUsageEnabled);
			await configurationService.updateValue(ChatConfiguration.ChatContextUsageEnabled, !currentValue);
		}
	});

	const nonEnterpriseCopilotUsers = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.notEquals(`config.${defaultChat.completionsAdvancedSetting}.authProvider`, defaultChat.provider.enterprise.id));
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.manageSettings',
				title: localize2('manageChat', "Manage Copilot Settings"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ContextKeyExpr.and(
					ContextKeyExpr.or(
						ChatContextKeys.Entitlement.planFree,
						ChatContextKeys.Entitlement.planEdu,
						ChatContextKeys.Entitlement.planPro,
						ChatContextKeys.Entitlement.planProPlus,
						ChatContextKeys.Entitlement.planMax
					),
					nonEnterpriseCopilotUsers
				),
				menu: {
					id: MenuId.ChatTitleBarMenu,
					group: 'y_manage',
					order: 1,
					when: nonEnterpriseCopilotUsers
				}
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const openerService = accessor.get(IOpenerService);
			const defaultAccountService = accessor.get(IDefaultAccountService);
			const settingsUrl = defaultAccountService.resolveGitHubUrl(GitHubPaths.copilotSettings);
			if (!settingsUrl) {
				throw new Error(localize('githubUrlUnavailable', "The GitHub Enterprise URL is unavailable. Sign in and try again."));
			}
			openerService.open(URI.parse(settingsUrl));
		}
	});

	registerAction2(class ShowExtensionsUsingCopilot extends Action2 {

		constructor() {
			super({
				id: 'workbench.action.chat.showExtensionsUsingCopilot',
				title: localize2('showCopilotUsageExtensions', "Show Extensions using Copilot"),
				f1: true,
				category: EXTENSIONS_CATEGORY,
				precondition: ChatContextKeys.enabled
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const extensionsWorkbenchService = accessor.get(IExtensionsWorkbenchService);
			extensionsWorkbenchService.openSearch(`@contribute:${CopilotUsageExtensionFeatureId}`);
		}
	});

	registerAction2(class ConfigureCopilotCompletions extends Action2 {

		constructor() {
			super({
				id: 'workbench.action.chat.configureCodeCompletions',
				title: localize2('configureCompletions', "Configure Inline Suggestions..."),
				precondition: ContextKeyExpr.and(
					ChatContextKeys.Setup.installed,
					ChatContextKeys.Setup.disabled.negate(),
					ChatContextKeys.Setup.untrusted.negate()
				),
				menu: {
					id: MenuId.ChatTitleBarMenu,
					group: 'f_completions',
					order: 10,
				}
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const commandService = accessor.get(ICommandService);
			commandService.executeCommand(defaultChat.completionsMenuCommand);
		}
	});

	registerAction2(class ShowQuotaExceededDialogAction extends Action2 {

		constructor() {
			super({
				id: OPEN_CHAT_QUOTA_EXCEEDED_DIALOG,
				title: localize('upgradeChat', "Upgrade GitHub Copilot Plan")
			});
		}

		override async run(accessor: ServicesAccessor) {
			const chatEntitlementService = accessor.get(IChatEntitlementService);
			const commandService = accessor.get(ICommandService);
			const dialogService = accessor.get(IDialogService);
			const telemetryService = accessor.get(ITelemetryService);

			let message: string;
			const chatQuotaExceeded = chatEntitlementService.quotas.chat?.percentRemaining === 0;
			const completionsQuotaExceeded = chatEntitlementService.quotas.completions?.percentRemaining === 0;
			if (chatQuotaExceeded && !completionsQuotaExceeded) {
				message = localize('chatQuotaExceeded', "You've reached your monthly chat messages quota. You still have free inline suggestions available.");
			} else if (completionsQuotaExceeded && !chatQuotaExceeded) {
				message = localize('completionsQuotaExceeded', "You've reached your monthly inline suggestions quota. You still have free chat messages available.");
			} else {
				message = localize('chatAndCompletionsQuotaExceeded', "You've reached your monthly chat messages and inline suggestions quota.");
			}

			if (chatEntitlementService.quotas.resetDate) {
				const dateFormatter = chatEntitlementService.quotas.resetDateHasTime ? safeIntl.DateTimeFormat(language, { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: 'numeric' }) : safeIntl.DateTimeFormat(language, { year: 'numeric', month: 'long', day: 'numeric' });
				const quotaResetDate = new Date(chatEntitlementService.quotas.resetDate);
				message = [message, localize('quotaResetDate', "The allowance will reset on {0}.", dateFormatter.value.format(quotaResetDate))].join(' ');
			}

			const free = chatEntitlementService.entitlement === ChatEntitlement.Free;
			const upgradeToPro = free ? localize('upgradeToPro', "Upgrade to GitHub Copilot Pro for:\n- Unlimited inline suggestions\n- Unlimited chat messages\n- Access to premium models") : undefined;

			await dialogService.prompt({
				type: 'none',
				message: localize('copilotQuotaReached', "GitHub Copilot Quota Reached"),
				cancelButton: {
					label: localize('dismiss', "Dismiss"),
					run: () => { /* noop */ }
				},
				buttons: [
					{
						label: free ? localize('upgradePro', "Upgrade to GitHub Copilot Pro") : localize('upgradePlan', "Upgrade GitHub Copilot Plan"),
						run: () => {
							const commandId = 'workbench.action.chat.upgradePlan';
							telemetryService.publicLog2<WorkbenchActionExecutedEvent, WorkbenchActionExecutedClassification>('workbenchActionExecuted', { id: commandId, from: 'chat-dialog' });
							commandService.executeCommand(commandId);
						}
					},
				],
				custom: {
					icon: Codicon.copilotWarningLarge,
					markdownDetails: coalesce([
						{ markdown: new MarkdownString(message, true) },
						upgradeToPro ? { markdown: new MarkdownString(upgradeToPro, true) } : undefined
					])
				}
			});
		}
	});

	registerAction2(class ResetTrustedToolsAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.resetTrustedTools',
				title: localize2('resetTrustedTools', "Reset Tool Confirmations"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}
		override run(accessor: ServicesAccessor): void {
			accessor.get(ILanguageModelToolsConfirmationService).resetToolAutoConfirmation();
			accessor.get(INotificationService).info(localize('resetTrustedToolsSuccess', "Tool confirmation preferences have been reset."));
		}
	});

	registerAction2(class GenerateInstructionsAction extends Action2 {
		constructor() {
			super({
				id: GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID,
				title: localize2('generateInstructions', "Generate Agent Instructions"),
				category: CHAT_CATEGORY,
				icon: Codicon.sparkle,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			await openCustomizationChat(accessor, 'init');
		}
	});

	registerAction2(class GenerateInstructionAction extends Action2 {
		constructor() {
			super({
				id: GENERATE_ON_DEMAND_INSTRUCTIONS_COMMAND_ID,
				title: localize2('generateOnDemandInstructions', "Generate On-Demand Instructions"),
				category: CHAT_CATEGORY,
				icon: Codicon.sparkle,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor, workspaceFolder?: URI): Promise<void> {
			await openCustomizationChat(accessor, PromptsType.instructions, workspaceFolder);
		}
	});

	registerAction2(class GeneratePromptAction extends Action2 {
		constructor() {
			super({
				id: GENERATE_PROMPT_COMMAND_ID,
				title: localize2('generatePrompt', "Generate Prompt File"),
				shortTitle: localize2('generatePrompt.short', "Generate Prompt"),
				category: CHAT_CATEGORY,
				icon: Codicon.sparkle,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor, workspaceFolder?: URI): Promise<void> {
			await openCustomizationChat(accessor, PromptsType.prompt, workspaceFolder);
		}
	});

	registerAction2(class GenerateSkillAction extends Action2 {
		constructor() {
			super({
				id: GENERATE_SKILL_COMMAND_ID,
				title: localize2('generateSkill', "Generate Skill"),
				shortTitle: localize2('generateSkill.short', "Generate Skill"),
				category: CHAT_CATEGORY,
				icon: Codicon.sparkle,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor, workspaceFolder?: URI): Promise<void> {
			await openCustomizationChat(accessor, PromptsType.skill, workspaceFolder);
		}
	});

	registerAction2(class GenerateAgentAction extends Action2 {
		constructor() {
			super({
				id: GENERATE_AGENT_COMMAND_ID,
				title: localize2('generateAgent', "Generate Custom Agent"),
				shortTitle: localize2('generateAgent.short', "Generate Agent"),
				category: CHAT_CATEGORY,
				icon: Codicon.sparkle,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor, workspaceFolder?: URI): Promise<void> {
			await openCustomizationChat(accessor, PromptsType.agent, workspaceFolder);
		}
	});

	registerAction2(class GenerateHookAction extends Action2 {
		constructor() {
			super({
				id: GENERATE_HOOK_COMMAND_ID,
				title: localize2('generateHook', "Generate Hook"),
				shortTitle: localize2('generateHook.short', "Generate Hook"),
				category: CHAT_CATEGORY,
				icon: Codicon.sparkle,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor, workspaceFolder?: URI): Promise<void> {
			await openCustomizationChat(accessor, PromptsType.hook, workspaceFolder);
		}
	});

	registerAction2(class InsertForkConversationSlashCommandAction extends Action2 {
		constructor() {
			super({
				id: INSERT_FORK_CONVERSATION_COMMAND_ID,
				title: localize2('insertForkConversationSlashCommand', "Insert Fork Command"),
				shortTitle: localize2('insertForkConversationSlashCommand.short', "Insert /fork"),
				category: CHAT_CATEGORY,
				icon: Codicon.repoForked,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			const commandService = accessor.get(ICommandService);
			await commandService.executeCommand('workbench.action.chat.open', {
				query: '/fork ',
				isPartialQuery: true,
			});
		}
	});

	registerAction2(class InsertTroubleshootSlashCommandAction extends Action2 {
		constructor() {
			super({
				id: INSERT_TROUBLESHOOT_COMMAND_ID,
				title: localize2('insertTroubleshootSlashCommand', "Insert Troubleshoot Command"),
				shortTitle: localize2('insertTroubleshootSlashCommand.short', "Insert /troubleshoot"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.enabled
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			const commandService = accessor.get(ICommandService);
			await commandService.executeCommand('workbench.action.chat.open', {
				query: '/troubleshoot ',
				isPartialQuery: true,
			});
		}
	});

	registerChatViewModeActions();

	registerAction2(class OpenChatFeatureSettingsAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.openFeatureSettings',
				title: localize2('openChatFeatureSettings', "Chat Settings"),
				shortTitle: localize('openChatFeatureSettings.short', "Chat Settings"),
				category: CHAT_CATEGORY,
				f1: true,
				precondition: ChatContextKeys.enabled,
				menu: [{
					id: MenuId.ChatWelcomeContext,
					group: '2_settings',
					order: 1
				},
				{
					id: MenuId.ViewTitle,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.equals('view', ChatViewId)),
					order: 15,
					group: '3_configure'
				}]
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const preferencesService = accessor.get(IPreferencesService);
			preferencesService.openSettings({ query: '@feature:chat ' });
		}
	});
}

export function stringifyItem(item: IChatRequestViewModel | IChatResponseViewModel, includeName = true): string {
	const prefix = includeName ? `${item.username}: ` : '';
	if (!isRequestVM(item)) {
		return prefix + item.response.toString();
	}

	const feedbackItems = item.variables
		.filter(isAgentFeedbackVariableEntry)
		.flatMap(entry => entry.feedbackItems);

	return prefix + formatAgentFeedbackPrompt(item.messageText, feedbackItems);
}

export interface IToolFilteringOptions {
	allTools: IToolData[];
	allToolSets: IToolSet[];
	toolsInclude?: string[];
	toolsExclude?: string[];
}

export interface IToolFilteringResult {
	enablementMap: ToolAndToolSetEnablementMap;
	unknownIdentifiers: string[];
}

/**
 * Computes the tool enablement map based on include/exclude filters.
 *
 * Resolution algorithm:
 * 1. If `toolsInclude` is specified, start with only those tools/toolsets enabled
 * 2. If `toolsExclude` is specified, remove those tools/toolsets
 * 3. Explicit tool references in `toolsInclude` override toolset exclusions
 * 4. Explicit tool exclusions always win
 * 5. Toolset enablement is calculated based on whether all member tools are enabled
 *
 * @throws Error if filtering results in zero enabled tools
 */
export function computeToolEnablementMap(options: IToolFilteringOptions): IToolFilteringResult {
	const { allTools, allToolSets, toolsInclude, toolsExclude } = options;

	const enablementMap = new Map<IToolData | IToolSet, boolean>();
	const matchedIdentifiers = new Set<string>();

	// Helper to check if a tool matches any identifier (by id or toolReferenceName)
	const toolMatches = (tool: IToolData, identifiers: Set<string>): boolean => {
		if (identifiers.has(tool.id)) {
			matchedIdentifiers.add(tool.id);
			return true;
		}
		if (tool.toolReferenceName && identifiers.has(tool.toolReferenceName)) {
			matchedIdentifiers.add(tool.toolReferenceName);
			return true;
		}
		return false;
	};

	// Helper to check if a toolset matches any identifier (by id or referenceName)
	const toolSetMatches = (toolSet: IToolSet, identifiers: Set<string>): boolean => {
		if (identifiers.has(toolSet.id)) {
			matchedIdentifiers.add(toolSet.id);
			return true;
		}
		if (identifiers.has(toolSet.referenceName)) {
			matchedIdentifiers.add(toolSet.referenceName);
			return true;
		}
		return false;
	};

	// Track which tools are explicitly referenced in toolsInclude
	const explicitlyIncludedTools = new Set<IToolData>();

	// Step 1: Build initial set based on toolsInclude
	if (toolsInclude) {
		const includeSet = new Set(toolsInclude);

		// First, process toolsets - if a toolset matches, enable all its tools
		for (const toolSet of allToolSets) {
			if (toolSetMatches(toolSet, includeSet)) {
				for (const tool of toolSet.getTools()) {
					enablementMap.set(tool, true);
				}
			}
		}

		// Then process individual tools
		for (const tool of allTools) {
			if (toolMatches(tool, includeSet)) {
				enablementMap.set(tool, true);
				explicitlyIncludedTools.add(tool);
			} else if (!enablementMap.has(tool)) {
				enablementMap.set(tool, false);
			}
		}
		// Also process tools from toolsets that may not be in allTools
		for (const toolSet of allToolSets) {
			for (const tool of toolSet.getTools()) {
				if (toolMatches(tool, includeSet)) {
					enablementMap.set(tool, true);
					explicitlyIncludedTools.add(tool);
				} else if (!enablementMap.has(tool)) {
					enablementMap.set(tool, false);
				}
			}
		}
	} else {
		// No toolsInclude specified - start with all tools enabled
		for (const tool of allTools) {
			enablementMap.set(tool, true);
		}
		for (const toolSet of allToolSets) {
			for (const tool of toolSet.getTools()) {
				enablementMap.set(tool, true);
			}
		}
	}

	// Step 2: Remove tools matching toolsExclude
	if (toolsExclude) {
		const excludeSet = new Set(toolsExclude);

		// First, process toolsets - if a toolset matches, disable all its tools
		// (unless explicitly included as individual tools)
		for (const toolSet of allToolSets) {
			if (toolSetMatches(toolSet, excludeSet)) {
				for (const tool of toolSet.getTools()) {
					// Explicit tool reference overrides toolset exclusion
					if (!explicitlyIncludedTools.has(tool)) {
						enablementMap.set(tool, false);
					}
				}
			}
		}

		// Then process individual tools - explicit exclusion always wins
		for (const tool of allTools) {
			if (toolMatches(tool, excludeSet)) {
				enablementMap.set(tool, false);
			}
		}
		for (const toolSet of allToolSets) {
			for (const tool of toolSet.getTools()) {
				if (toolMatches(tool, excludeSet)) {
					enablementMap.set(tool, false);
				}
			}
		}
	}

	// Collect unknown identifiers
	const allIdentifiers = new Set([...(toolsInclude ?? []), ...(toolsExclude ?? [])]);
	const unknownIdentifiers: string[] = [];
	for (const identifier of allIdentifiers) {
		if (!matchedIdentifiers.has(identifier)) {
			unknownIdentifiers.push(identifier);
		}
	}

	// Validate at least one tool is enabled
	const enabledToolCount = Array.from(enablementMap.entries()).filter(([item, enabled]) => enabled && !isToolSet(item)).length;
	if (enabledToolCount === 0) {
		throw new Error('Tool filtering resulted in zero enabled tools. At least one tool must be enabled.');
	}

	// Calculate toolset enablement based on whether all member tools are enabled
	for (const toolSet of allToolSets) {
		const toolSetTools = Array.from(toolSet.getTools());
		const allToolsEnabled = toolSetTools.length > 0 && toolSetTools.every(t => enablementMap.get(t) === true);
		enablementMap.set(toolSet, allToolsEnabled);
	}

	return { enablementMap: ToolAndToolSetEnablementMap.fromMap(enablementMap), unknownIdentifiers };
}


/**
 * Returns whether we can continue clearing/switching chat sessions, false to cancel.
 */
export async function handleCurrentEditingSession(model: IChatModel, phrase: string | undefined, dialogService: IDialogService): Promise<boolean> {
	return showClearEditingSessionConfirmation(model, dialogService, { messageOverride: phrase });
}

/**
 * Returns whether we can switch the agent, based on whether the user had to agree to clear the session, false to cancel.
 */
export async function handleModeSwitch(
	accessor: ServicesAccessor,
	fromMode: ChatModeKind,
	toMode: ChatModeKind,
	requestCount: number,
	model: IChatModel | undefined,
): Promise<false | { needToClearSession: boolean }> {
	if (!model?.editingSession || fromMode === toMode) {
		return { needToClearSession: false };
	}

	const dialogService = accessor.get(IDialogService);
	const needToClearEdits = (fromMode === ChatModeKind.Edit || toMode === ChatModeKind.Edit) && requestCount > 0;
	if (needToClearEdits) {
		// Switching into or out of edit mode, ask to discard the session
		const phrase = localize('switchMode.confirmPhrase', "Switching agents will end your current edit session.");

		const currentEdits = model.editingSession.entries.get();
		const undecidedEdits = currentEdits.filter((edit) => edit.state.get() === ModifiedFileEntryState.Modified);
		if (undecidedEdits.length > 0) {
			if (!await handleCurrentEditingSession(model, phrase, dialogService)) {
				return false;
			}

			return { needToClearSession: true };
		} else {
			const confirmation = await dialogService.confirm({
				title: localize('agent.newSession', "Start new session?"),
				message: localize('agent.newSessionMessage', "Changing the agent will end your current edit session. Would you like to change the agent?"),
				primaryButton: localize('agent.newSession.confirm', "Yes"),
				type: 'info'
			});
			if (!confirmation.confirmed) {
				return false;
			}

			return { needToClearSession: true };
		}
	}

	return { needToClearSession: false };
}

export interface IClearEditingSessionConfirmationOptions {
	titleOverride?: string;
	messageOverride?: string;
	isArchiveAction?: boolean;
}

/**
 * Clears the current chat session and starts a new one using the shared
 * new-session harness resolver.
 */
export async function clearChatSessionPreservingType(accessor: ServicesAccessor, widget: IChatWidget, sessionType: string | undefined): Promise<void> {
	const viewsService = accessor.get(IViewsService);
	const currentResource = widget.viewModel?.model.sessionResource;
	const currentSessionType = currentResource ? getChatSessionType(currentResource) : undefined;
	const resolvedSessionType = getDefaultNewChatSessionTypeAndReason(accessor, { explicitOverride: sessionType, currentSessionType });
	const newSessionType = resolvedSessionType.sessionType;
	if (isIChatViewViewContext(widget.viewContext)) {
		const view = await viewsService.openView(ChatViewId) as ChatViewPane;
		if (newSessionType !== localChatSessionType) {
			// Load a session of the resolved type in the sidebar.
			await view.loadSession(URI.from({ scheme: newSessionType, path: `/untitled-${generateUuid()}` }), resolvedSessionType.selectionReason);
		} else {
			// The resolved type is local (an explicit request or session
			// preservation). A plain `widget.clear()` re-acquires the computed
			// default (a non-local harness when the agent host is enabled), so
			// start a local session explicitly to honor the resolved type.
			await view.startNewLocalSession(resolvedSessionType.selectionReason);
		}
	} else {
		// For the editor, thread the resolution through the clear path so
		// clearChatEditor does not recompute the type or its selection reason.
		await widget.clear(resolvedSessionType);
	}
}


// --- Chat Submenus in various Components

MenuRegistry.appendMenuItem(MenuId.EditorContext, {
	submenu: MenuId.ChatTextEditorMenu,
	group: '1_chat',
	order: 5,
	title: localize('generateCode', "Generate Code"),
	when: ContextKeyExpr.and(
		ChatContextKeys.Setup.hidden.negate(),
		ChatContextKeys.Setup.disabledInWorkspace.negate(),
	)
});

// --- Chat Default Visibility

registerAction2(class ToggleDefaultVisibilityAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.toggleDefaultVisibility',
			title: localize2('chat.toggleDefaultVisibility.label', "Show View by Default"),
			toggled: ContextKeyExpr.equals('config.workbench.secondarySideBar.defaultVisibility', 'hidden').negate(),
			f1: false,
			menu: {
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', ChatViewId),
					ChatContextKeys.panelLocation.isEqualTo(ViewContainerLocation.AuxiliaryBar),
				),
				order: 0,
				group: '5_configure'
			},
		});
	}

	async run(accessor: ServicesAccessor) {
		const configurationService = accessor.get(IConfigurationService);

		const currentValue = configurationService.getValue<'hidden' | unknown>('workbench.secondarySideBar.defaultVisibility');
		configurationService.updateValue('workbench.secondarySideBar.defaultVisibility', currentValue !== 'hidden' ? 'hidden' : 'visible');
	}
});

registerAction2(class EditToolApproval extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.editToolApproval',
			title: localize2('chat.editToolApproval.label', "Manage Tool Approval"),
			metadata: {
				description: localize2('chat.editToolApproval.description', "Edit/manage the tool approval and confirmation preferences for AI chat agents."),
			},
			precondition: ChatContextKeys.enabled,
			f1: true,
			category: CHAT_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor, scope?: 'workspace' | 'profile' | 'session'): Promise<void> {
		const confirmationService = accessor.get(ILanguageModelToolsConfirmationService);
		const toolsService = accessor.get(ILanguageModelToolsService);
		const commandService = accessor.get(ICommandService);
		const notificationService = accessor.get(INotificationService);
		if (scope === undefined) {
			const sessionResource = accessor.get(IChatWidgetService).lastFocusedWidget?.viewModel?.sessionResource;
			if (sessionResource && isAgentHostSessionResource(sessionResource)) {
				if (!CommandsRegistry.getCommand(MANAGE_AGENT_HOST_TOOL_APPROVALS_COMMAND_ID)
					|| !await commandService.executeCommand<boolean>(MANAGE_AGENT_HOST_TOOL_APPROVALS_COMMAND_ID, sessionResource)) {
					notificationService.info(localize('chat.agentHostToolApprovalsUnavailable', "Tool approvals for this agent host are not available yet. Try again once it has connected."));
				}
				return;
			}
		}
		confirmationService.manageConfirmationPreferences([...toolsService.getAllToolsIncludingDisabled()], scope ? { defaultScope: scope } : undefined);
	}
});