/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import './media/chatSubagentOpenChat.css';
import { $, addDisposableListener, EventHelper, EventLike, EventType, getWindow, isHTMLElement, WindowIntervalTimer } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { BaseActionViewItem, IActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { createPixelSpinner } from '../../../../../../base/browser/ui/pixelSpinner/pixelSpinner.js';
import { Action, IAction } from '../../../../../../base/common/actions.js';
import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun, IObservable, observableSignalFromEvent } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { HiddenItemStrategy, IWorkbenchToolBarOptions, WorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { Action2, IMenuService, MenuId, MenuItemAction, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { getAgentHostChatId, isAhpChatChannel } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IAgentRuntimeModelConfiguration } from '../../../../../../platform/agentHost/common/meta/agentModelConfigurationMeta.js';
import { getReasoningEffortLabel } from '../../../../../../platform/agentHost/common/reasoningEffort.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { Link } from '../../../../../../platform/opener/browser/link.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { ACTIVE_GROUP, SIDE_GROUP } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { formatElapsedTime } from '../../../common/chatProgressFormatting.js';
import { formatCopilotCreditsLabel } from '../../../common/chatService/chatService.js';
import { CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, CHAT_SUBAGENT_RESOURCE_QUERY_PARAM, ChatConfiguration } from '../../../common/constants.js';
import { AUTO_RAW_MODEL_ID, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../../common/languageModels.js';
import { isRequestVM } from '../../../common/model/chatViewModel.js';
import { IChatWidget, IChatWidgetService, isIChatViewViewContext } from '../../chat.js';
import { getChatMarkdownRenderOptions } from '../chatContentMarkdownRenderer.js';
import { getModelConfigDisplayValues, getModelConfigProperty, getModelConfigValueLabel, MODEL_CONFIG_GROUP_CONTEXT, MODEL_CONFIG_GROUP_EFFORT } from '../input/modelPicker/modelPickerModelConfig.js';
import { getModelProviderLogo } from '../input/modelPicker/modelProviderIcons.js';
import { createModelProviderLogo, observeModelLogosEnabled, setModelProviderLogo } from './chatModelProviderLogo.js';
import { renderFileWidgets } from './chatInlineAnchorWidget.js';
import { IChatMarkdownAnchorService } from './chatMarkdownAnchorService.js';
import { getCompactCodicon } from '../../chatIcons.js';
import { ChatActivityLabelTransition } from './chatActivityLabelTransition.js';

export interface IOpenSubagentChatContext {
	readonly chatResource: string;
	readonly isChatAvailable?: boolean;
	readonly parentSessionResource?: string;
	readonly title?: string;
	/** The chat keeps the title it has, where `title` only labels the pill. */
	readonly keepChatTitle?: boolean;
	/** The request of the chat to show, when the pill is about one of them and not the chat as a whole. */
	readonly revealRequestId?: string;
	readonly agentType?: string;
	/** The pill's icon, when what opens the chat has one of its own. */
	readonly icon?: ThemeIcon;
	/** Open the subagent chat to the side (in a new group) rather than in place. */
	readonly toSide?: boolean;
	readonly confirmationCount?: number;
	readonly confirmationActive?: boolean;
	readonly startedAt?: number;
	readonly duration?: number;
	readonly modelId?: string;
	readonly modelName?: string;
	readonly modelConfiguration?: Record<string, unknown>;
	readonly runtimeModelConfiguration?: IAgentRuntimeModelConfiguration;
	/** Copilot credits (AIC) this subagent has consumed so far. */
	readonly credits?: number;
	readonly parentModelId?: string;
	readonly parentModelName?: string;
	readonly parentResolvedModelId?: string;
	readonly isActive?: boolean;
	readonly isError?: boolean;
	readonly activeToolCallId?: string;
	readonly activeToolLabel?: string;
	readonly activeToolIcon?: ThemeIcon;
	readonly activeToolSubagent?: ISubagentActivity;
}

export interface ISubagentActivity {
	readonly title: string;
	readonly chatResource?: string;
	readonly isChatAvailable?: boolean;
}

export type SubagentPillContext = Omit<IOpenSubagentChatContext, 'chatResource' | 'isChatAvailable'>;

export class SubagentChatToolbar extends Disposable {
	private readonly toolbar: WorkbenchToolBar;
	private context: SubagentPillContext | undefined;

	constructor(
		container: HTMLElement,
		actionViewItemProvider: IWorkbenchToolBarOptions['actionViewItemProvider'],
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICommandService commandService: ICommandService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		container.classList.add('chat-subagent-open-chat-toolbar');
		const menuAction = menuService.getMenuActions(MenuId.ChatSubagentContent, contextKeyService, { shouldForwardArgs: true })
			.flatMap(([, actions]) => actions)
			.find(action => action.id === CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID && action instanceof MenuItemAction);
		const action = menuAction ?? this._register(new Action(
			CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID,
			localize('chat.subagent.openChat', "Open Subagent"),
			undefined,
			false,
			context => commandService.executeCommand(CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, context),
		));
		this.toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, container, {
			hiddenItemStrategy: HiddenItemStrategy.Ignore,
			actionViewItemProvider: actionViewItemProvider ?? ((item, options) => actionViewItemService.lookUp(MenuId.ChatSubagentContent, CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID)?.(item, options, instantiationService, getWindow(container).vscodeWindowId)
				?? instantiationService.createInstance(OpenSubagentChatActionViewItem, undefined, item, options, !environmentService.isSessionsWindow && !ChatContextKeys.inSessionsChat.getValue(contextKeyService))),
		}));
		this.toolbar.setActions([action]);
		if (!actionViewItemProvider && !actionViewItemService.lookUp(MenuId.ChatSubagentContent, CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID)) {
			this._register(Event.once(Event.filter(actionViewItemService.onDidChange, menuId => menuId === MenuId.ChatSubagentContent))(() => {
				this.toolbar.setActions([action]);
				this.toolbar.context = this.context;
			}));
		}
	}

	setContext<T extends SubagentPillContext>(context: T): void {
		this.context = context;
		this.toolbar.context = context;
	}

	focus(): void {
		this.toolbar.focus();
	}
}

export function renderSubagentChatLinks(element: HTMLElement, parentSessionResource: string, instantiationService: IInstantiationService): IDisposable {
	const store = new DisposableStore();
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	for (const anchor of element.querySelectorAll('a')) {
		const chatResource = anchor.getAttribute('data-href');
		if (!chatResource || !isAhpChatChannel(chatResource)) {
			continue;
		}
		const container = $('span.chat-subagent-open-chat-inline');
		const toolbar = store.add(instantiationService.createInstance(SubagentChatToolbar, container, undefined));
		toolbar.setContext({ chatResource, parentSessionResource, title: anchor.textContent ?? '' });
		anchor.replaceWith(container);
	}
	return store;
}

export interface IInlineSubagentDetailsContext extends SubagentPillContext {
	readonly presentation: 'inline';
	readonly expanded: boolean;
	readonly contentId: string;
	readonly toggleDetails: () => void;
}

export type SubagentChatStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';

export interface ISubagentChatOpener {
	open(context: IOpenSubagentChatContext): Promise<boolean>;
}

class SubagentChatOpenerRegistry {
	private readonly openers = new Set<ISubagentChatOpener>();

	register(opener: ISubagentChatOpener): IDisposable {
		this.openers.add(opener);
		return toDisposable(() => this.openers.delete(opener));
	}

	async open(context: IOpenSubagentChatContext): Promise<boolean> {
		for (const opener of this.openers) {
			if (await opener.open(context)) {
				return true;
			}
		}
		return false;
	}
}

export const subagentChatOpenerRegistry = new SubagentChatOpenerRegistry();

function asOpenSubagentChatContext(context: unknown): IOpenSubagentChatContext | undefined {
	if (typeof context === 'string') {
		return { chatResource: context };
	}
	if (context && typeof context === 'object' && typeof (context as IOpenSubagentChatContext).chatResource === 'string') {
		return context as IOpenSubagentChatContext;
	}
	return undefined;
}

function asInlineSubagentDetailsContext(context: unknown): IInlineSubagentDetailsContext | undefined {
	if (context && typeof context === 'object') {
		const candidate: Partial<IInlineSubagentDetailsContext> = context;
		if (candidate.presentation === 'inline' && typeof candidate.expanded === 'boolean' && typeof candidate.contentId === 'string' && typeof candidate.toggleDetails === 'function') {
			return candidate as IInlineSubagentDetailsContext;
		}
	}
	return undefined;
}

export function getSubagentEditorResource(context: IOpenSubagentChatContext): URI | undefined {
	if (!context.parentSessionResource) {
		return undefined;
	}
	try {
		URI.parse(context.chatResource, true);
		const parentSessionResource = URI.parse(context.parentSessionResource, true);
		const query = new URLSearchParams(parentSessionResource.query);
		query.set(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM, context.chatResource);
		// Preserve legacy editor identities without requiring hosts to use the local chat URI format.
		return parentSessionResource.with({ fragment: getAgentHostChatId(context.chatResource), query: query.toString() });
	} catch {
		return undefined;
	}
}

/** Compares known model identities, falling back to labels for legacy invocations. A concrete model always shows under an Auto parent. */
export function shouldShowSubagentModel(subagentModelName: string | undefined, parentModelId: string | undefined, parentModelName: string | undefined, parentModelMetadataId: string | undefined, subagentModelId?: string): boolean {
	const normalize = (value: string | undefined) => value?.trim().toLowerCase();
	const subagent = normalize(subagentModelName);
	if (!subagent || subagent === AUTO_RAW_MODEL_ID) {
		return false;
	}
	const parentIdSuffix = parentModelId?.slice(parentModelId.lastIndexOf(':') + 1);
	const parents = [parentModelId, parentIdSuffix, parentModelName, parentModelMetadataId].map(normalize);
	// The picker can move to Auto after the request starts, so decide Auto from the
	// request's own model id and consult the live selection only when it is absent.
	const autoCandidates = parentModelId ? [parentModelId, parentIdSuffix].map(normalize) : parents;
	if (autoCandidates.includes(AUTO_RAW_MODEL_ID)) {
		return true;
	}
	if (subagentModelId && parentModelId) {
		return subagentModelId !== parentModelId;
	}
	return !parents.includes(subagent);
}

export function formatCompactSubagentDuration(startedAt: number, duration: number | undefined, now: number = Date.now()): string {
	const end = duration === undefined ? now : startedAt + Math.max(0, duration);
	return formatElapsedTime(Math.max(0, end - startedAt));
}

export function shouldAnimateSubagentToolTransition(displayedToolCallId: string | undefined, displayedIsTool: boolean, targetToolCallId: string | undefined, targetIsTool: boolean): boolean {
	if (!displayedIsTool && !targetIsTool) {
		return false;
	}
	return displayedIsTool !== targetIsTool || displayedToolCallId !== targetToolCallId;
}

function createOpenSubagentAction(action: IAction, run: (context: unknown) => Promise<void> = async context => { await action.run(context); }): Action {
	const proxy = new Action(action.id, action.label, action.class, false, async context => {
		const inlineContext = asInlineSubagentDetailsContext(context);
		if (inlineContext) {
			inlineContext.toggleDetails();
		} else {
			await run(context);
		}
	});
	proxy.tooltip = action.tooltip;
	return proxy;
}

function createEditorOpenSubagentAction(action: IAction, chatWidgetService: IChatWidgetService, notificationService: INotificationService): Action {
	return createOpenSubagentAction(action, async rawContext => {
		const context = asOpenSubagentChatContext(rawContext);
		const resource = context && getSubagentEditorResource(context);
		if (!resource) {
			notificationService.error(localize('chat.subagent.openChat.invalidResource', "The subagent chat could not be opened."));
			return;
		}
		await openSubagentChatEditor(chatWidgetService, context, resource);
	});
}

/**
 * Opens a subagent chat as an editor. A chat that is itself in an editor gets it beside it, so both stay in
 * view. A chat in a view gets it in the active group, as a view opens any editor: beside the active group
 * would add a group for every chat, next to an empty one when no editor was open.
 */
async function openSubagentChatEditor(chatWidgetService: IChatWidgetService, context: IOpenSubagentChatContext, resource: URI): Promise<void> {
	const parent = context.parentSessionResource ? chatWidgetService.getWidgetBySessionResource(URI.parse(context.parentSessionResource)) : undefined;
	const widget = await chatWidgetService.openSession(resource, parent && isIChatViewViewContext(parent.viewContext) ? ACTIVE_GROUP : SIDE_GROUP, {
		pinned: true,
		revealIfOpened: true,
		title: context.title && !context.keepChatTitle ? { preferred: context.title } : undefined,
	});
	if (widget && context.revealRequestId) {
		revealChatRequest(widget, context.revealRequestId);
	}
}

/** How long a chat that just opened is given to load the request to show. */
const REVEAL_REQUEST_TIMEOUT = 10_000;

/** Shows a request of a chat at the top of its list, once the chat has it: a chat that just opened loads its turns first. */
export function revealChatRequest(widget: IChatWidget, requestId: string): void {
	const store = new DisposableStore();
	const reveal = () => {
		const request = widget.viewModel?.getItems().find(item => isRequestVM(item) && item.id === requestId);
		if (request) {
			widget.reveal(request, 0);
			store.dispose();
		}
		return !!request;
	};
	if (reveal()) {
		return;
	}
	const viewModelListener = store.add(new MutableDisposable());
	const listen = () => { viewModelListener.value = widget.viewModel?.onDidChange(() => reveal()); };
	listen();
	store.add(widget.onDidChangeViewModel(() => {
		listen();
		reveal();
	}));
	store.add(disposableTimeout(() => store.dispose(), REVEAL_REQUEST_TIMEOUT));
}

class OpenSubagentChatAction extends Action2 {
	constructor() {
		super({
			id: CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID,
			title: localize2('chat.subagent.openChat', "Open Subagent"),
			icon: Codicon.commentDiscussion,
			f1: false,
			menu: { id: MenuId.ChatSubagentContent, group: 'navigation' },
		});
	}

	override async run(accessor: ServicesAccessor, rawContext?: unknown): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		const chatWidgetService = accessor.get(IChatWidgetService);
		const context = asOpenSubagentChatContext(rawContext);
		if (!context) {
			throw new Error('Cannot open a subagent chat without a chat resource');
		}
		if (await subagentChatOpenerRegistry.open(context)) {
			return;
		}
		const resource = getSubagentEditorResource(context);
		if (!resource) {
			notificationService.error(localize('chat.subagent.openChat.invalidResource', "The subagent chat could not be opened."));
			return;
		}
		await openSubagentChatEditor(chatWidgetService, context, resource);
	}
}
registerAction2(OpenSubagentChatAction);

export class OpenSubagentChatActionViewItem extends BaseActionViewItem {
	private static readonly creditUsageSettings = new WeakMap<IConfigurationService, IObservable<boolean>>();
	private static readonly modelChanges = new WeakMap<ILanguageModelsService, IObservable<void>>();

	private readonly _sourceAction: IAction;
	private readonly _showElapsedOnly: boolean;
	private _resolvedTitle: string | undefined;
	private _trackedEnabled: boolean | undefined;
	private _reportedAgentType: string | undefined;
	private _reportedModelName: string | undefined;
	private _modelConfigurationDescription: string | undefined;
	private _reportedCredits: number | undefined;
	private _renderedStatus: SubagentChatStatus | undefined;
	private _confirmationCount = 0;
	private readonly _spinner = this._register(new MutableDisposable<DisposableStore>());
	private readonly _durationTimer = this._register(new WindowIntervalTimer());
	private readonly _toolTransition: ChatActivityLabelTransition;
	private readonly _activeToolRendered = this._register(new MutableDisposable());
	private readonly _activeToolDisposables = this._register(new DisposableStore());
	private readonly _pillHover = this._register(new MutableDisposable());
	private readonly _enabledTracker = this._register(new MutableDisposable());
	private _enabledTrackerFactory: ((context: IOpenSubagentChatContext, update: (enabled: boolean) => void) => IDisposable) | undefined;
	private _dragDataProvider: ((context: IOpenSubagentChatContext, event: DragEvent) => boolean) | undefined;
	private _labelElement: HTMLElement | undefined;
	private _container: HTMLElement | undefined;
	private _agentTypeElement: HTMLElement | undefined;
	private _pillContentElement: HTMLElement | undefined;
	private _modelElement: HTMLElement | undefined;
	private _modelIconElement: HTMLElement | undefined;
	private _modelNameElement: HTMLElement | undefined;
	private _renderedModelLogo: ThemeIcon | undefined;
	private readonly _modelLogosEnabled: IObservable<boolean>;
	private _creditsElement: HTMLElement | undefined;
	private _durationElement: HTMLElement | undefined;
	private _activeToolElement: HTMLElement | undefined;
	private _activeToolIconElement: HTMLElement | undefined;
	private _activeToolLabelElement: HTMLElement | undefined;
	private _confirmationCountElement: HTMLElement | undefined;
	private _iconElement: HTMLElement | undefined;
	private _statusIconElement: HTMLElement | undefined;
	private _failureLabelElement: HTMLElement | undefined;
	private _displayedToolLabel: string | undefined;
	private _displayedToolIcon: ThemeIcon | undefined;
	private _displayedToolCallId: string | undefined;
	private _displayedToolSubagent: ISubagentActivity | undefined;
	private _displayedToolAccessibleLabel: string | undefined;
	private _targetToolLabel: string | undefined;
	private _targetToolIcon: ThemeIcon | undefined;
	private _targetToolCallId: string | undefined;
	private _targetToolSubagent: ISubagentActivity | undefined;
	private _targetActivityIsTool: boolean = false;
	private _displayedActivityIsTool: boolean = false;

	constructor(
		context: unknown,
		action: IAction,
		options: IActionViewItemOptions & { readonly showElapsedOnly?: boolean },
		openInEditor: boolean = false,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatMarkdownAnchorService private readonly chatMarkdownAnchorService: IChatMarkdownAnchorService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@INotificationService notificationService: INotificationService,
		@ILanguageModelsService protected readonly languageModelsService: ILanguageModelsService,
		@IHoverService private readonly hoverService: IHoverService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super(context, openInEditor ? createEditorOpenSubagentAction(action, chatWidgetService, notificationService) : createOpenSubagentAction(action), options);
		this._sourceAction = action;
		this._showElapsedOnly = options.showElapsedOnly ?? openInEditor;
		if (this._action instanceof Action) {
			this._register(this._action);
		}
		this._toolTransition = this._register(this.instantiationService.createInstance(ChatActivityLabelTransition, {
			getElement: () => this._activeToolLabelElement,
			shouldAnimate: () => shouldAnimateSubagentToolTransition(this._displayedToolCallId, this._displayedActivityIsTool, this._targetToolCallId, this._targetActivityIsTool),
			showTarget: () => {
				if (this._targetToolLabel) {
					this._setDisplayedTool(this._targetToolLabel, this._targetToolIcon, this._targetToolCallId, this._targetActivityIsTool, this._targetToolSubagent);
				}
			},
		}));
		const showCredits = OpenSubagentChatActionViewItem.creditUsageSettings.get(configurationService)
			?? observableConfigValue(ChatConfiguration.SubagentsShowCreditUsage, false, configurationService);
		OpenSubagentChatActionViewItem.creditUsageSettings.set(configurationService, showCredits);
		this._register(autorun(reader => {
			showCredits.read(reader);
			this._updateCredits();
			this.updateTooltip();
		}));
		const modelsChanged = OpenSubagentChatActionViewItem.modelChanges.get(languageModelsService)
			?? observableSignalFromEvent('subagentModelsChanged', languageModelsService.onDidChangeLanguageModels);
		OpenSubagentChatActionViewItem.modelChanges.set(languageModelsService, modelsChanged);
		this._modelLogosEnabled = observeModelLogosEnabled(configurationService);
		this._register(autorun(reader => {
			modelsChanged.read(reader);
			this._modelLogosEnabled.read(reader);
			this._updateModelConfiguration();
			this._updateModelLogo();
			this.updateTooltip();
		}));
	}

	override render(container: HTMLElement): void {
		this._container = container;
		container.classList.add('chat-subagent-pill-widget');
		container.setAttribute('role', 'presentation');

		this._iconElement = $('span.chat-subagent-pill-icon');
		this._statusIconElement = $(`span.chat-subagent-pill-open-icon${ThemeIcon.asCSSSelector(Codicon.commentDiscussion)}`);
		this._iconElement.appendChild(this._statusIconElement);
		this._agentTypeElement = $('span.chat-subagent-pill-agent-type.hidden');
		this._labelElement = $('span.chat-subagent-pill-label');
		this._modelElement = $('span.chat-subagent-pill-model.hidden');
		this._modelIconElement = createModelProviderLogo();
		this._modelNameElement = $('span.chat-subagent-pill-model-name');
		this._modelElement.append(this._modelIconElement, this._modelNameElement);
		this._failureLabelElement = $('span.chat-subagent-pill-failure.hidden');
		this._failureLabelElement.textContent = localize('chat.subagent.failed', "Failed");
		this._failureLabelElement.setAttribute('aria-hidden', 'true');
		this._confirmationCountElement = $('span.chat-subagent-pill-confirmation-count');
		const pillContent = $('span.chat-subagent-pill-content');
		this._pillContentElement = pillContent;
		super.render(pillContent);
		const pillHeader = $('span.chat-subagent-pill-header');
		this._durationElement = $('span.chat-subagent-pill-duration.hidden');
		this._creditsElement = $('span.chat-subagent-pill-credits.hidden');
		this._activeToolElement = $('span.chat-subagent-pill-active-tool.hidden');
		for (const eventType of [EventType.KEY_DOWN, EventType.KEY_UP]) {
			this._register(addDisposableListener(this._activeToolElement, eventType, event => event.stopPropagation()));
		}
		const connector = $('span.chat-subagent-pill-active-tool-connector');
		connector.setAttribute('aria-hidden', 'true');
		this._activeToolIconElement = $('span.chat-subagent-pill-active-tool-icon');
		this._activeToolIconElement.setAttribute('aria-hidden', 'true');
		this._activeToolLabelElement = $('.chat-subagent-pill-active-tool-label');
		this._activeToolElement.append(connector, this._activeToolIconElement, this._activeToolLabelElement);
		pillContent.append(this._iconElement, this._agentTypeElement, this._labelElement, this._modelElement, this._failureLabelElement, this._confirmationCountElement);
		pillHeader.append(pillContent, this._durationElement, this._creditsElement);
		container.append(pillHeader, this._activeToolElement);
		this._pillHover.value = this.hoverService.setupDelayedHover(pillContent, () => ({ content: this.getTooltip() ?? '' }));
		if (this.options.draggable) {
			this._register(addDisposableListener(pillContent, EventType.DRAG_START, (event: DragEvent) => {
				const context = this.navigationContext;
				if (!this.action.enabled || !context || !this._dragDataProvider?.(context, event)) {
					event.preventDefault();
				}
			}));
			this._register(addDisposableListener(pillContent, EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				if (keyboardEvent.altKey && keyboardEvent.keyCode === KeyCode.Enter) {
					EventHelper.stop(event, true);
					this._openToSide();
				}
			}));
		}
		this._update();
	}

	override onClick(event: EventLike, preserveFocus: boolean = false): void {
		const target = (event as MouseEvent).target;
		if (!this._pillContentElement || !isHTMLElement(target) || !this._pillContentElement.contains(target)) {
			EventHelper.stop(event, true);
			return;
		}
		// Alt-click opens the subagent chat to the side (in a new group) rather
		// than in place. Thread the intent through the action context.
		if ((event as MouseEvent).altKey) {
			if (this._openToSide()) {
				EventHelper.stop(event, true);
				return;
			}
		}
		super.onClick(event, preserveFocus);
	}

	private _openToSide(): boolean {
		const context = this.navigationContext;
		if (!this.action.enabled || !context) {
			return false;
		}
		this.actionRunner.run(this.action, { ...context, toSide: true });
		return true;
	}

	override setActionContext(newContext: unknown): void {
		const previousResource = this.navigationContext?.chatResource;
		super.setActionContext(newContext);
		const resource = this.navigationContext?.chatResource;
		if (resource !== previousResource) {
			this._trackedEnabled = undefined;
			this._resolvedTitle = undefined;
			this._reportedModelName = undefined;
			this._restartEnabledTracker();
		}
		this._update();
	}

	protected get navigationContext(): IOpenSubagentChatContext | undefined {
		return asOpenSubagentChatContext(this._context);
	}

	protected get pillContext(): SubagentPillContext | undefined {
		return this.navigationContext ?? asInlineSubagentDetailsContext(this._context);
	}

	protected get modelName(): string | undefined {
		return this.pillContext?.modelName;
	}

	/** The registered model the pill names, when its model is registered. */
	protected get model(): ILanguageModelChatMetadataAndIdentifier | undefined {
		const identifier = this.pillContext?.modelId;
		const metadata = identifier ? this.languageModelsService.lookupLanguageModel(identifier) : undefined;
		return identifier && metadata ? { identifier, metadata } : undefined;
	}

	protected get showModel(): boolean {
		const context = this.pillContext;
		const parentModel = context?.parentModelId ? this.languageModelsService.lookupLanguageModel(context.parentModelId) : undefined;
		return shouldShowSubagentModel(this.modelName, context?.parentModelId, context?.parentModelName ?? parentModel?.name, context?.parentResolvedModelId ?? parentModel?.id, context?.modelId);
	}

	protected get isActive(): boolean {
		return this.pillContext?.isActive === true;
	}

	protected get activityLabel(): string {
		return localize('chat.subagent.working', "Working on it...");
	}

	protected get activityAriaLabel(): string | undefined {
		return this._displayedToolAccessibleLabel;
	}

	protected _update(): void {
		if (!this.element) {
			return;
		}
		const context = this.pillContext;
		const navigationContext = this.navigationContext;
		const enabled = this._trackedEnabled ?? (!!navigationContext && !!getSubagentEditorResource(navigationContext));
		this._setEnabled(enabled);
		this._setResolvedTitle(context?.title || this._resolvedTitle);
		this._setAgentType(context?.agentType);
		this._reportedModelName = this.modelName;
		this._setModelName(this.showModel ? this._reportedModelName : undefined);
		this._updateModelConfiguration();
		this._setCredits(context?.credits);
		this._updateConfirmationCount(context);
		this._updateStatus();
		this._updateDuration(context);
		const showActivity = this.isActive;
		const activeToolLabel = showActivity ? context?.activeToolLabel : undefined;
		this._setActiveTool(
			showActivity ? activeToolLabel ?? ((context?.confirmationCount ?? 0) > 0 ? localize('chat.subagent.waitingForInput', "Waiting for input") : this.activityLabel) : undefined,
			showActivity ? context?.activeToolIcon ?? (activeToolLabel ? undefined : Codicon.comment) : undefined,
			showActivity ? context?.activeToolCallId : undefined,
			!!activeToolLabel,
			showActivity ? context?.activeToolSubagent : undefined,
		);
		this.updateTooltip();
		this.updateEnabled();
		this.updateAriaLabel();
	}

	trackEnabled(tracker: (context: IOpenSubagentChatContext, update: (enabled: boolean) => void) => IDisposable): void {
		this._enabledTrackerFactory = tracker;
		this._restartEnabledTracker();
	}

	setDragDataProvider(provider: (context: IOpenSubagentChatContext, event: DragEvent) => boolean): void {
		this._dragDataProvider = provider;
	}

	private _restartEnabledTracker(): void {
		const context = this.navigationContext;
		if (!context || !this._enabledTrackerFactory) {
			this._enabledTracker.clear();
			return;
		}
		this._enabledTracker.value = this._enabledTrackerFactory(context, enabled => {
			this._trackedEnabled = enabled;
			this._setEnabled(enabled);
		});
	}

	private _setEnabled(enabled: boolean): void {
		const context = this.navigationContext;
		const canOpen = !!asInlineSubagentDetailsContext(this._context) || (enabled && !!context && context.isChatAvailable !== false);
		this._action.enabled = canOpen;
		this._sourceAction.enabled = canOpen;
		this.updateEnabled();
		this.updateAriaLabel();
	}

	private _setModelName(modelName: string | undefined): void {
		if (this._modelElement && this._modelNameElement) {
			this._modelNameElement.textContent = modelName ?? '';
			this._modelElement.classList.toggle('hidden', !modelName);
		}
		this._updateModelLogo();
	}

	/** Shows the logo of the model's provider beside the model's name, when the provider has one and chat shows model logos. */
	private _updateModelLogo(): void {
		if (!this._modelIconElement) {
			return;
		}
		const modelName = this._reportedModelName;
		const model = this.model;
		const logo = modelName && this._modelLogosEnabled.get()
			? getModelProviderLogo(modelName, model?.identifier ?? this.pillContext?.modelId, model?.metadata)
			: undefined;
		if (logo?.id === this._renderedModelLogo?.id) {
			return;
		}
		this._renderedModelLogo = logo;
		setModelProviderLogo(this._modelIconElement, logo);
	}

	private _updateModelConfiguration(): void {
		const context = this.pillContext;
		const metadata = context?.modelId ? this.languageModelsService.lookupLanguageModel(context.modelId) : undefined;
		const model = context?.modelId && metadata ? { identifier: context.modelId, metadata } : undefined;
		const configurationAccess = { getModelConfiguration: () => context?.modelConfiguration };
		const values = getModelConfigDisplayValues(model, configurationAccess);
		let effort = values.find(value => value.group === MODEL_CONFIG_GROUP_EFFORT)?.description;
		let contextWindow = values.find(value => value.group === MODEL_CONFIG_GROUP_CONTEXT)?.description;
		const runtime = context?.runtimeModelConfiguration;
		if (runtime?.reasoningEffort) {
			effort = localize('chat.subagent.reasoningEffort', "Reasoning effort: {0}", getReasoningEffortLabel(runtime.reasoningEffort));
		}
		if (runtime?.contextTier) {
			const property = getModelConfigProperty(model, configurationAccess, MODEL_CONFIG_GROUP_CONTEXT);
			const value = runtime.contextTier === 'long_context' ? property?.schema.enum?.at(-1)
				: runtime.contextTier === 'default' ? property?.schema.default : undefined;
			const label = property && value !== undefined ? getModelConfigValueLabel(property.schema, value)
				: runtime.contextTier === 'long_context' ? localize('chat.subagent.longContext', "Long context")
					: runtime.contextTier === 'default' ? localize('chat.subagent.defaultContext', "Default") : runtime.contextTier;
			contextWindow = localize('chat.subagent.contextWindow', "Context window: {0}", label);
		}
		this._modelConfigurationDescription = [effort, contextWindow].filter(Boolean).join(', ') || undefined;
	}

	private _setCredits(credits: number | undefined): void {
		// Zero-cost subagents report 0 rather than nothing, so normalize both to hidden.
		this._reportedCredits = typeof credits === 'number' && credits > 0 ? credits : undefined;
		this._updateCredits();
	}

	private _updateCredits(): void {
		const credits = this._reportedCredits;
		const show = credits !== undefined && this._showCreditUsage;
		if (this._creditsElement) {
			this._creditsElement.textContent = show ? formatCopilotCreditsLabel(credits) : '';
			this._creditsElement.classList.toggle('hidden', !show);
		}
	}

	private get _showCreditUsage(): boolean {
		return this.configurationService.getValue<boolean>(ChatConfiguration.SubagentsShowCreditUsage) === true;
	}

	private _setAgentType(agentType: string | undefined): void {
		this._reportedAgentType = agentType;
		if (this._agentTypeElement) {
			this._agentTypeElement.textContent = agentType ?? '';
			this._agentTypeElement.classList.toggle('hidden', !agentType);
		}
	}

	protected get status(): SubagentChatStatus | undefined {
		const context = this.pillContext;
		return (context?.confirmationCount ?? 0) > 0
			? 'waiting'
			: this.isActive
				? 'running'
				: context?.isError
					? 'failed'
					: context?.isActive === false
						? 'completed'
						: undefined;
	}

	protected get statusIcon(): ThemeIcon {
		return this.status === 'failed' ? Codicon.error : this.pillContext?.icon ?? Codicon.commentDiscussion;
	}

	private _updateStatus(): void {
		const status = this.status;
		if (this._statusIconElement) {
			this._statusIconElement.className = `chat-subagent-pill-open-icon ${ThemeIcon.asClassName(this.statusIcon)}`;
		}
		if (status === this._renderedStatus) {
			return;
		}
		this._renderedStatus = status;
		const waiting = status === 'waiting';
		const running = status === 'running';
		this._container?.classList.toggle('chat-subagent-running', running);
		this._container?.classList.toggle('chat-subagent-waiting', waiting);
		this._container?.classList.toggle('chat-subagent-failed', status === 'failed');
		this._failureLabelElement?.classList.toggle('hidden', status !== 'failed');
		this._spinner.clear();
		if ((running || waiting) && this._iconElement) {
			const store = new DisposableStore();
			const spinner = store.add(createPixelSpinner(this._iconElement, { variant: waiting ? 'ring' : 'grid' }));
			store.add(toDisposable(() => spinner.element.remove()));
			this._spinner.value = store;
		}
	}

	private _updateConfirmationCount(context: SubagentPillContext | undefined): void {
		const count = context?.confirmationCount ?? 0;
		const confirmationActive = !!context?.confirmationActive;
		this._confirmationCount = count;
		this._container?.classList.toggle('chat-subagent-needs-confirmation', count > 0);
		this._container?.classList.toggle('chat-subagent-has-multiple-confirmations', count > 1);
		this._container?.classList.toggle('chat-subagent-confirmation-active', count > 0 && confirmationActive);
		this._container?.classList.toggle('chat-subagent-confirmation-pending', count > 0 && !confirmationActive);
		if (this._confirmationCountElement) {
			this._confirmationCountElement.textContent = String(count);
		}
	}

	protected get duration(): number | undefined {
		return this.pillContext?.duration;
	}

	protected get showDuration(): boolean {
		return true;
	}

	protected get durationLabel(): string | undefined {
		return this._durationElement?.textContent ?? undefined;
	}

	private _updateDuration(context: SubagentPillContext | undefined): void {
		this._durationTimer.cancel();
		const startedAt = context?.startedAt;
		const durationValue = this.duration;
		if (!this._durationElement || startedAt === undefined || !this.showDuration) {
			this._durationElement?.classList.add('hidden');
			if (this._durationElement) {
				this._durationElement.textContent = '';
			}
			return;
		}
		const update = () => {
			const duration = formatCompactSubagentDuration(startedAt, durationValue);
			this._durationElement!.textContent = this._showElapsedOnly
				? duration
				: durationValue === undefined
					? localize('chat.subagent.workingDuration', "Working for {0}", duration)
					: localize('chat.subagent.workedDuration', "Worked for {0}", duration);
			this.updateAriaLabel();
		};
		update();
		this._durationElement.classList.remove('hidden');
		if (durationValue === undefined) {
			this._durationTimer.cancelAndSet(update, 1000);
		}
	}

	private _setActiveTool(label: string | undefined, icon: ThemeIcon | undefined, toolCallId: string | undefined, isTool: boolean, subagent: ISubagentActivity | undefined): void {
		this._targetToolLabel = label;
		this._targetToolIcon = icon;
		this._targetToolCallId = toolCallId;
		this._targetToolSubagent = subagent;
		this._targetActivityIsTool = isTool;
		if (!this._activeToolElement || !this._activeToolLabelElement || !this._activeToolIconElement) {
			return;
		}
		this._activeToolElement.classList.toggle('hidden', !label);
		if (!label) {
			this._toolTransition.stop();
			this._activeToolRendered.clear();
			this._activeToolDisposables.clear();
			this._activeToolLabelElement.textContent = '';
			this._displayedToolLabel = undefined;
			this._displayedToolIcon = undefined;
			this._displayedToolCallId = undefined;
			this._displayedToolSubagent = undefined;
			this._displayedToolAccessibleLabel = undefined;
			this._displayedActivityIsTool = false;
			this._renderActiveToolIcon(undefined);
			return;
		}
		if (!this._displayedToolLabel) {
			this._toolTransition.finish();
			return;
		}
		this._toolTransition.update();
	}

	private _setDisplayedTool(label: string, icon: ThemeIcon | undefined, toolCallId: string | undefined, isTool: boolean, subagent: ISubagentActivity | undefined): void {
		if (!this._activeToolLabelElement) {
			return;
		}
		const sameIcon = icon === this._displayedToolIcon
			|| (icon !== undefined && this._displayedToolIcon !== undefined && ThemeIcon.isEqual(icon, this._displayedToolIcon));
		if (this._activeToolLabelElement.hasChildNodes() && label === this._displayedToolLabel && sameIcon
			&& toolCallId === this._displayedToolCallId && isTool === this._displayedActivityIsTool && equals(subagent, this._displayedToolSubagent)) {
			return;
		}
		this._activeToolRendered.clear();
		this._activeToolDisposables.clear();
		this._activeToolLabelElement.textContent = '';
		if (subagent) {
			this._activeToolLabelElement.classList.remove('rendered-markdown');
			const context: IOpenSubagentChatContext | undefined = subagent.chatResource ? {
				chatResource: subagent.chatResource,
				parentSessionResource: this.pillContext?.parentSessionResource,
				title: subagent.title,
			} : undefined;
			const action = this._activeToolDisposables.add(createOpenSubagentAction(this._action));
			const descriptor = { label, href: '#' };
			const link = this._activeToolDisposables.add(this.instantiationService.createInstance(Link, this._activeToolLabelElement, descriptor, {
				opener: () => { this.actionRunner.run(action, context); },
			}));
			const updateEnabled = (enabled: boolean) => {
				action.enabled = link.enabled = enabled && subagent.isChatAvailable !== false;
				link.link = {
					...descriptor,
					title: link.enabled
						? localize('chat.subagent.openNestedChat', "Open subagent chat to the side: {0}", subagent.title)
						: localize('chat.subagent.openChat.unavailable', "Subagent chat is not available yet."),
				};
			};
			updateEnabled(!!context && !!getSubagentEditorResource(context));
			if (context && this._enabledTrackerFactory) {
				this._activeToolDisposables.add(this._enabledTrackerFactory(context, updateEnabled));
			}
		} else {
			const rendered = this.markdownRendererService.render(new MarkdownString(label), getChatMarkdownRenderOptions(), this._activeToolLabelElement);
			this._activeToolRendered.value = rendered;
			renderFileWidgets(rendered.element, this.instantiationService, this.chatMarkdownAnchorService, this._activeToolDisposables);
		}
		this._displayedToolLabel = label;
		this._displayedToolIcon = icon;
		this._displayedToolCallId = toolCallId;
		this._displayedToolSubagent = subagent;
		this._displayedToolAccessibleLabel = this._activeToolLabelElement.textContent?.replace(/\s+/g, ' ').trim() || label;
		this._displayedActivityIsTool = isTool;
		this._renderActiveToolIcon(icon);
		this.updateTooltip();
		this.updateAriaLabel();
	}

	private _renderActiveToolIcon(icon: ThemeIcon | undefined): void {
		if (!this._activeToolIconElement) {
			return;
		}
		this._activeToolIconElement.className = 'chat-subagent-pill-active-tool-icon';
		if (icon) {
			this._activeToolIconElement.classList.add(...ThemeIcon.asClassNameArray(getCompactCodicon(icon)));
		}
	}

	private _setResolvedTitle(title: string | undefined): void {
		this._resolvedTitle = title;
		if (this._labelElement) {
			this._labelElement.textContent = title || this._action.label;
		}
	}

	protected override getTooltip(): string | undefined {
		const details: string[] = [];
		if (!this._action.enabled) {
			details.push(localize('chat.subagent.openChat.unavailable', "Subagent chat is not available yet."));
		} else if (this._confirmationCount > 0 && !asInlineSubagentDetailsContext(this._context)) {
			details.push(this._confirmationCount === 1
				? localize('chat.subagent.openChat.confirmationTooltip', "Open subagent chat (1 confirmation needed)")
				: localize('chat.subagent.openChat.confirmationsTooltip', "Open subagent chat ({0} confirmations needed)", this._confirmationCount));
		} else {
			details.push(this.getActionLabel());
		}
		if (this._reportedAgentType) {
			details.push(localize('chat.subagent.agentTypeTooltip', "Subagent type: {0}", this._reportedAgentType));
		}
		if (this._reportedModelName) {
			details.push(localize('chat.subagent.modelTooltip', "Model: {0}", this._reportedModelName));
		}
		if (this._modelConfigurationDescription) {
			details.push(this._modelConfigurationDescription);
		}
		if (this._reportedCredits !== undefined && this._showCreditUsage) {
			details.push(formatCopilotCreditsLabel(this._reportedCredits));
		}
		if (this._displayedToolSubagent) {
			details.push(localize('chat.subagent.nestedActivity', "Subagent: {0}", this._displayedToolSubagent.title));
		} else if (this._displayedToolAccessibleLabel && this._displayedActivityIsTool) {
			details.push(localize('chat.subagent.activeToolTooltip', "Active tool: {0}", this._displayedToolAccessibleLabel));
		}
		return details.join('\n');
	}

	protected override updateTooltip(): void {
		this.updateAriaLabel();
	}

	protected override updateEnabled(): void {
		if (!this.element) {
			return;
		}
		const enabled = this._action.enabled;
		const hidden = !this.pillContext;
		this._container?.classList.toggle('disabled', !enabled);
		this._container?.classList.toggle('hidden', hidden);
		this.element.setAttribute('role', 'button');
		this.element.draggable = !!this.options.draggable;
		this.element.setAttribute('aria-disabled', String(!enabled));
		this.element.setAttribute('aria-hidden', String(hidden));
		const inlineContext = asInlineSubagentDetailsContext(this._context);
		if (inlineContext) {
			this.element.setAttribute('aria-expanded', String(inlineContext.expanded));
			this.element.setAttribute('aria-controls', inlineContext.contentId);
		} else {
			this.element.removeAttribute('aria-expanded');
			this.element.removeAttribute('aria-controls');
		}
	}

	private getActionLabel(): string {
		const inlineContext = asInlineSubagentDetailsContext(this._context);
		if (inlineContext) {
			return inlineContext.expanded
				? localize('chat.subagent.hideDetails', "Hide subagent details: {0}", this._resolvedTitle ?? this._action.label)
				: localize('chat.subagent.showDetails', "Show subagent details: {0}", this._resolvedTitle ?? this._action.label);
		}
		return this._resolvedTitle
			? this._action.enabled
				? localize('chat.subagent.openChat.aria', "Open subagent chat: {0}", this._resolvedTitle)
				: localize('chat.subagent.pendingChat.aria', "Subagent: {0}", this._resolvedTitle)
			: this._action.label;
	}

	protected override updateAriaLabel(): void {
		if (!this.element) {
			return;
		}
		const label = this.getActionLabel();
		const status = this._renderedStatus === 'running'
			? localize('chat.subagent.status.working', "Subagent is working")
			: this._renderedStatus === 'waiting'
				? localize('chat.subagent.status.waiting', "Subagent is waiting for input")
				: this._renderedStatus === 'completed'
					? localize('chat.subagent.status.completed', "Subagent completed")
					: this._renderedStatus === 'failed'
						? localize('chat.subagent.status.failed', "Subagent failed")
						: undefined;
		const agentType = this._reportedAgentType ? localize('chat.subagent.agentTypeAria', "Subagent type {0}", this._reportedAgentType) : undefined;
		const model = this._reportedModelName ? localize('chat.subagent.modelAria', "Model {0}", this._reportedModelName) : undefined;
		const activeTool = this._displayedToolSubagent
			? localize('chat.subagent.nestedActivity', "Subagent: {0}", this._displayedToolSubagent.title)
			: this._displayedToolAccessibleLabel && this._displayedActivityIsTool
				? localize('chat.subagent.activeToolAria', "Active tool {0}", this._displayedToolAccessibleLabel)
				: undefined;
		const duration = this._durationElement?.textContent;
		const credits = this._creditsElement?.textContent;
		this.element.setAttribute('aria-label', [label, agentType, status, model, this._modelConfigurationDescription, activeTool, duration, credits].filter(Boolean).join('. '));
	}
}

/** Reads the session chat flag of the widget whose scoped instantiation service creates it. */
class SessionsChatScope {
	readonly isSessionsChat: boolean;

	constructor(@IContextKeyService contextKeyService: IContextKeyService) {
		this.isSessionsChat = !!ChatContextKeys.inSessionsChat.getValue(contextKeyService);
	}
}

class EditorOpenSubagentChatActionViewItemContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.editorOpenSubagentChatActionViewItem';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		if (environmentService.isSessionsWindow) {
			return;
		}
		const onDidRegister = this._register(new Emitter<void>());
		this._register(actionViewItemService.register(MenuId.ChatSubagentContent, CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, (action, options, instantiationService) => {
			// A session chat opens its subagents' chats as the Agents window does, whatever window shows it
			if (!(action instanceof MenuItemAction) || instantiationService.createInstance(SessionsChatScope).isSessionsChat) {
				return undefined;
			}
			return instantiationService.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
		}, onDidRegister.event));
		onDidRegister.fire();
	}
}
registerWorkbenchContribution2(EditorOpenSubagentChatActionViewItemContribution.ID, EditorOpenSubagentChatActionViewItemContribution, WorkbenchPhase.BlockStartup);
