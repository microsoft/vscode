/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { IAction } from '../../../../../base/common/actions.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { BugIndicatingError } from '../../../../../base/common/errors.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { autorun, IObservable } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IChatRequestVariableEntry } from '../attachments/chatVariableEntries.js';
import { IChatDraft } from '../attachments/chatDraft.js';
import { ChatAgentVoteDirection, ChatRequestQueueKind, IChatCodeCitation, IChatContentReference, IChatDisabledClaudeHooksPart, IChatFollowup, IChatMcpAuthenticationRequired, IChatMcpServersStarting, IChatMcpServersStartingSlow, IChatPlanReview, IChatProgressMessage, IChatQuestionCarousel, IChatResponseErrorDetails, IChatUsage, IChatUsedContext } from '../chatService/chatService.js';
import { getFullyQualifiedId, IChatAgentCommand, IChatAgentData, IChatAgentNameService, IChatAgentResult } from '../participants/chatAgents.js';
import { ChatRequestTextPart, IParsedChatRequest } from '../requestParser/chatParserTypes.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ChatModel, ChatRequestModel, IChatModel, IChatProgressRenderableResponseContent, IChatRequestDisablement, IChatRequestModel, IChatResponseModel, IChatTextEditGroup, IResponse } from './chatModel.js';
import { ChatStreamStatsTracker, IChatStreamStats } from './chatStreamStats.js';
import { countWords } from './chatWordCounter.js';

export function isRequestVM(item: unknown): item is IChatRequestViewModel {
	return !!item && typeof item === 'object' && 'message' in item;
}

export function isResponseVM(item: unknown): item is IChatResponseViewModel {
	return !!item && typeof (item as IChatResponseViewModel).setVote !== 'undefined';
}

export function isPendingDividerVM(item: unknown): item is IChatPendingDividerViewModel {
	return !!item && typeof item === 'object' && (item as IChatPendingDividerViewModel).kind === 'pendingDivider';
}

export function isScheduledRequestVM(item: unknown): item is IChatScheduledRequestViewModel {
	return !!item && typeof item === 'object' && 'kind' in item && item.kind === 'scheduledRequest';
}

interface IChatViewModelItemWithPendingState {
	readonly id: string;
	readonly kind?: string;
	readonly pendingKind?: ChatRequestQueueKind;
}

function isPendingChatViewModelItem(item: IChatViewModelItemWithPendingState): boolean {
	return item.kind === 'pendingDivider' || item.kind === 'scheduledRequest' || item.pendingKind !== undefined;
}

/**
 * The active response that content streams into: the last non-pending item, ignoring
 * trailing queued/steering rows (and their dividers). Falls back to the last item when
 * everything is pending.
 */
export function getStickyScrollTargetItem<T extends IChatViewModelItemWithPendingState>(items: readonly T[]): T | undefined {
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i];
		if (!isPendingChatViewModelItem(item)) {
			return item;
		}
	}
	return items.at(-1);
}

export function isChatTreeItem(item: unknown): item is IChatRequestViewModel | IChatResponseViewModel {
	return isRequestVM(item) || isResponseVM(item);
}

export function assertIsResponseVM(item: unknown): asserts item is IChatResponseViewModel {
	if (!isResponseVM(item)) {
		throw new Error('Expected item to be IChatResponseViewModel');
	}
}

export type IChatViewModelChangeEvent = IChatAddRequestEvent | IChangePlaceholderEvent | IChatSessionInitEvent | IChatSetHiddenEvent | IChatChangeResponseEvent | null;

export interface IChatAddRequestEvent {
	kind: 'addRequest';
}

/** The content or state of an existing response changed. */
export interface IChatChangeResponseEvent {
	kind: 'changeResponse';
	response: IChatResponseViewModel;
}

export interface IChangePlaceholderEvent {
	kind: 'changePlaceholder';
}

export interface IChatSessionInitEvent {
	kind: 'initialize';
}

export interface IChatSetHiddenEvent {
	kind: 'setHidden';
}

export interface IChatViewModel {
	readonly model: IChatModel;
	readonly sessionResource: URI;
	readonly onDidDisposeModel: Event<void>;
	readonly onDidChange: Event<IChatViewModelChangeEvent>;
	readonly onDidChangeEditing: Event<void>;
	readonly inputPlaceholder?: string;
	getItems(): readonly ChatViewModelItem[];
	setScheduledRequests(requests: readonly IChatScheduledRequest[]): void;
	setInputPlaceholder(text: string): void;
	resetInputPlaceholder(): void;
	editing?: IChatRequestViewModel;
	setEditing(editing: IChatRequestViewModel | undefined): void;
}

export interface IChatRequestViewModel {
	readonly id: string;
	readonly session: IChatViewModel;
	readonly sessionResource: URI;
	/** This ID updates every time the underlying data changes */
	readonly dataId: string;
	readonly username: string;
	readonly avatarIcon?: URI | ThemeIcon;
	readonly message: IParsedChatRequest | IChatFollowup;
	readonly messageText: string;
	readonly attempt: number;
	readonly variables: readonly IChatRequestVariableEntry[];
	currentRenderedHeight: number | undefined;
	readonly contentReferences?: ReadonlyArray<IChatContentReference>;
	readonly confirmation?: string;
	readonly shouldBeRemovedOnSend: IChatRequestDisablement | undefined;
	readonly isHiddenFromTranscript: boolean;
	readonly isRequestHiddenFromTranscript: boolean;
	readonly isComplete: boolean;
	readonly isCompleteAddedRequest: boolean;
	readonly isTerminalCommand: boolean;
	readonly slashCommand: IChatAgentCommand | undefined;
	readonly agentOrSlashCommandDetected: boolean;
	readonly shouldBeBlocked: IObservable<boolean>;
	readonly attachedContext?: readonly IChatRequestVariableEntry[];
	readonly modelId?: string;
	readonly modelConfiguration?: IChatRequestModel['modelConfiguration'];
	readonly resolvedModelId?: string;
	readonly timestamp: number;
	readonly requestTimestamp: number | undefined;
	/** The kind of pending request, or undefined if not pending */
	readonly pendingKind?: ChatRequestQueueKind;
	/** A display-only bridge to a host turn, with no pending-message actions. */
	readonly isPendingRequestHandoff?: boolean;
	readonly isSystemInitiated?: boolean;
	readonly requestSource?: IChatRequestModel['requestSource'];
	readonly artifactRequest?: IChatRequestModel['artifactRequest'];
	readonly systemInitiatedLabel?: string;
	readonly origin?: IChatRequestModel['origin'];
	/** The agent host's metadata of the message that started the request. */
	readonly agentHostMetadata?: IChatRequestModel['agentHostMetadata'];
}

export interface IChatResponseRenderData {
	renderedParts: IChatRendererContent[];

	renderedWordCount: number;
	lastRenderTime: number;
}

/**
 * Content type for references used during rendering, not in the model
 */
export interface IChatReferences {
	references: ReadonlyArray<IChatContentReference>;
	kind: 'references';
}

/**
 * Content type for the "Working" progress message
 */
export interface IChatWorkingProgress {
	kind: 'working';
	content?: IMarkdownString;
	isActive?: boolean;
	/** Announces changed content immediately for blocking states, or politely for background activity. */
	announce?: boolean | 'polite';
	/** Changes when new response activity should be reflected in the generic working phrase. */
	progressStep?: number;
	/** Whether prolonged response inactivity should replace the current phrase with the delayed-progress message. */
	showDelayedProgressMessage?: boolean;
	/** Rotates painting-themed phrases while an image tool is running. */
	imageGeneration?: boolean;
	/** Separate labels for opening each kind of background activity from the status. */
	backgroundActivity?: {
		readonly subagents?: string;
		readonly backgroundShells?: string;
	};
}


/**
 * Content type for citations used during rendering, not in the model
 */
export interface IChatCodeCitations {
	citations: ReadonlyArray<IChatCodeCitation>;
	kind: 'codeCitations';
}

export interface IChatErrorDetailsPart {
	kind: 'errorDetails';
	errorDetails: IChatResponseErrorDetails;
	isLast: boolean;
}

export interface IChatChangesSummaryPart {
	readonly kind: 'changesSummary';
	readonly requestId: string;
	readonly sessionResource: URI;
}

export interface IChatTurnPillsPart {
	readonly kind: 'turnPills';
	readonly requestId: string;
	readonly sessionResource: URI;
	readonly isLastTurn: boolean;
}

/**
 * Type for content parts rendered by IChatListRenderer (not necessarily in the model)
 */
export type IChatRendererContent = IChatProgressRenderableResponseContent | IChatReferences | IChatCodeCitations | IChatErrorDetailsPart | IChatChangesSummaryPart | IChatWorkingProgress | IChatMcpServersStarting | IChatMcpAuthenticationRequired | IChatMcpServersStartingSlow | IChatQuestionCarousel | IChatPlanReview | IChatDisabledClaudeHooksPart | IChatTurnPillsPart;

export interface IChatResponseViewModel {
	readonly model: IChatResponseModel;
	readonly id: string;
	readonly session: IChatViewModel;
	readonly sessionResource: URI;
	/** This ID updates every time the underlying data changes */
	readonly dataId: string;
	/** The ID of the associated IChatRequestViewModel */
	readonly requestId: string;
	readonly username: string;
	readonly agent?: IChatAgentData;
	readonly slashCommand?: IChatAgentCommand;
	readonly agentOrSlashCommandDetected: boolean;
	readonly response: IResponse;
	readonly usedContext: IChatUsedContext | undefined;
	readonly contentReferences: ReadonlyArray<IChatContentReference>;
	readonly codeCitations: ReadonlyArray<IChatCodeCitation>;
	readonly progressMessages: ReadonlyArray<IChatProgressMessage>;
	readonly isComplete: boolean;
	readonly isCanceled: boolean;
	readonly isStale: boolean;
	/** Whether this is the last row in the transcript. */
	readonly isLast: boolean;
	readonly vote: ChatAgentVoteDirection | undefined;
	readonly replyFollowups?: IChatFollowup[];
	readonly errorDetails?: IChatResponseErrorDetails;
	readonly result?: IChatAgentResult;
	readonly contentUpdateTimings?: IChatStreamStats;
	readonly confirmationAdjustedTimestamp: IObservable<number>;
	readonly usageObs: IObservable<IChatUsage | undefined>;
	readonly completionTokenCountObs: IObservable<number | undefined>;
	readonly shouldBeRemovedOnSend: IChatRequestDisablement | undefined;
	readonly isHiddenFromTranscript: boolean;
	readonly isCompleteAddedRequest: boolean;
	readonly isTerminalCommand: boolean;
	renderData?: IChatResponseRenderData;
	currentRenderedHeight: number | undefined;
	setVote(vote: ChatAgentVoteDirection): void;
	usedReferencesExpanded?: boolean;
	vulnerabilitiesListExpanded: boolean;
	setEditApplied(edit: IChatTextEditGroup, editCount: number): void;
	readonly shouldBeBlocked: IObservable<boolean>;
}

export interface IChatScheduledRequestEditing {
	text: string;
	input?: IChatDraft;
	readonly retainedAttachments?: readonly string[];
	readonly isSaving?: IObservable<boolean>;
	runAt: string;
	description: string;
	readonly selectTime: IAction;
	save(): Promise<void>;
	cancel(): void;
}

/** Requests owned by a scheduler, never entries in the immediate-send queue. */
export interface IChatScheduledRequest {
	readonly id: string;
	readonly text: string;
	readonly description: string;
	readonly runAt?: string;
	readonly attachments: readonly string[];
	readonly actions: readonly IAction[];
	readonly editAction?: IAction;
	readonly editing?: IChatScheduledRequestEditing;
}

export interface IChatScheduledRequestViewModel extends IChatScheduledRequest {
	readonly kind: 'scheduledRequest';
	readonly sessionResource: URI;
	readonly dataId: string;
	readonly isComplete: true;
	currentRenderedHeight: number | undefined;
}

export type ChatViewModelItem = IChatRequestViewModel | IChatResponseViewModel | IChatPendingDividerViewModel | IChatScheduledRequestViewModel;

export interface IChatPendingDividerViewModel {
	readonly kind: 'pendingDivider';
	readonly id: string; // e.g., 'pending-divider-steering' or 'pending-divider-queued'
	readonly sessionResource: URI;
	readonly isComplete: true;
	readonly dividerKind: ChatRequestQueueKind | 'scheduled';
	readonly isSystemInitiated?: boolean;
	/** For a draft: its label, the reason line, and a warning. */
	readonly draft?: { readonly id: string; readonly label: string; readonly detail?: string; readonly warning?: string };
	currentRenderedHeight: number | undefined;
}

/** Suggested drafts for a session (Next Action Prediction), supplied by the widget. */
export interface IChatViewModelDraftSource {
	getDrafts(session: URI): readonly { readonly id: string; readonly text: string; readonly label: string; readonly detail?: string; readonly warning?: string; readonly createdAt: number }[];
	readonly onDidChangeDrafts: Event<URI>;
}

export interface IChatViewModelOptions {
	/**
	 * Only return the latest visible request and its response, excluding queued requests and handoffs.
	 */
	latestRequestOnly?: boolean;
	/**
	 * Maximum number of items to return from getItems().
	 * When set, only the last N items are returned (most recent request/response pairs).
	 */
	readonly maxVisibleItems?: number;
}

export class ChatViewModel extends Disposable implements IChatViewModel {

	private readonly _onDidDisposeModel = this._register(new Emitter<void>());
	readonly onDidDisposeModel = this._onDidDisposeModel.event;

	private readonly _onDidChange = this._register(new Emitter<IChatViewModelChangeEvent>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _onDidChangeEditing = this._register(new Emitter<void>());
	readonly onDidChangeEditing = this._onDidChangeEditing.event;

	private readonly _items: (ChatRequestViewModel | ChatResponseViewModel)[] = [];

	/** Result of {@link getItems}, rebuilt lazily after any model or view-model change. */
	private _visibleItemsCache: readonly ChatViewModelItem[] | undefined;
	private _scheduledRequests: readonly IChatScheduledRequestViewModel[] = [];
	private _scheduledRequestsVersion = 0;
	private readonly _responseDisposables = this._register(new DisposableMap<string, DisposableStore>());

	private _inputPlaceholder: string | undefined = undefined;
	get inputPlaceholder(): string | undefined {
		return this._inputPlaceholder;
	}

	get model(): IChatModel {
		return this._model;
	}

	setInputPlaceholder(text: string): void {
		this._inputPlaceholder = text;
		this._onDidChange.fire({ kind: 'changePlaceholder' });
	}

	resetInputPlaceholder(): void {
		this._inputPlaceholder = undefined;
		this._onDidChange.fire({ kind: 'changePlaceholder' });
	}

	get sessionResource(): URI {
		return this._model.sessionResource;
	}

	constructor(
		private readonly _model: IChatModel,
		private readonly _options: IChatViewModelOptions | undefined,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();

		// Registered first so the cache is dropped before any other change listener reads items.
		this._register(this._onDidChange.event(() => this._visibleItemsCache = undefined));

		_model.getRequests().forEach((request, i) => {
			const requestModel = this.instantiationService.createInstance(ChatRequestViewModel, request, this);
			this._items.push(requestModel);

			if (request.response) {
				this.onAddResponse(request.response);
			}
		});

		let modelDisposed = false;
		this._register(_model.onDidDispose(() => {
			modelDisposed = true;
			this._onDidDisposeModel.fire();
		}));
		this._register(_model.onDidChangePendingRequests(() => this._onDidChange.fire(null)));
		this._register(this._draftListener);
		this._register(autorun(reader => {
			_model.pendingRequestHandoffs.read(reader);
			if (!modelDisposed) {
				this._onDidChange.fire(null);
			}
		}));
		this._register(_model.onDidChange(e => {
			if (e.kind === 'addRequest') {
				if (e.replacedRequest) {
					this.removeRequest(e.replacedRequest.id, e.replacedRequest.response?.id);
				}
				const nextRequest = e.index === undefined ? undefined : _model.getRequests()[e.index + 1];
				const index = nextRequest ? this._items.findIndex(item => isRequestVM(item) && item.id === nextRequest.id) : this._items.length;
				if (index < 0) {
					throw new BugIndicatingError('Chat request insertion anchor is missing from the view');
				}
				const requestModel = this.instantiationService.createInstance(ChatRequestViewModel, e.request, this);
				this._visibleItemsCache = undefined;
				this._items.splice(index, 0, requestModel);

				if (e.request.response) {
					this.onAddResponse(e.request.response, index + 1);
				}
			} else if (e.kind === 'addResponse') {
				this.onAddResponse(e.response);
			} else if (e.kind === 'removeRequest') {
				this.removeRequest(e.requestId, e.responseId);
			}

			const modelEventToVmEvent: IChatViewModelChangeEvent =
				e.kind === 'addRequest' && e.index === undefined ? { kind: 'addRequest' }
					: e.kind === 'initialize' ? { kind: 'initialize' }
						: e.kind === 'setHidden' ? { kind: 'setHidden' }
							: null;
			this._onDidChange.fire(modelEventToVmEvent);
		}));
	}

	private removeRequest(requestId: string, responseId: string | undefined): void {
		this._visibleItemsCache = undefined;
		const requestIndex = this._items.findIndex(item => isRequestVM(item) && item.id === requestId);
		if (requestIndex >= 0) {
			this._items.splice(requestIndex, 1);
		}
		if (responseId !== undefined) {
			const responseIndex = this._items.findIndex(item => isResponseVM(item) && item.id === responseId);
			if (responseIndex >= 0) {
				this._items.splice(responseIndex, 1);
				this._responseDisposables.deleteAndDispose(responseId);
			}
		}
	}

	private onAddResponse(responseModel: IChatResponseModel, index = this._items.length) {
		const store = new DisposableStore();
		this._responseDisposables.set(responseModel.id, store);
		const response = store.add(this.instantiationService.createInstance(ChatResponseViewModel, responseModel, this));
		store.add(response.onDidChange(() => {
			return this._onDidChange.fire({ kind: 'changeResponse', response });
		}));
		this._visibleItemsCache = undefined;
		this._items.splice(index, 0, response);
	}

	setScheduledRequests(requests: readonly IChatScheduledRequest[]): void {
		const version = ++this._scheduledRequestsVersion;
		this._scheduledRequests = requests.map(request => ({
			...request,
			id: `scheduled:${request.id}`,
			dataId: `scheduled:${request.id}:${version}`,
			kind: 'scheduledRequest',
			sessionResource: this.sessionResource,
			isComplete: true,
			currentRenderedHeight: undefined,
		}));
		this._onDidChange.fire(null);
	}

	private _draftSource: IChatViewModelDraftSource | undefined;
	private readonly _draftListener = new MutableDisposable();
	private readonly _draftRequests = new Map<string, ChatRequestModel>();

	setDraftSource(source: IChatViewModelDraftSource | undefined): void {
		this._draftSource = source;
		this._draftListener.value = source?.onDidChangeDrafts(uri => {
			if (uri.toString() === this._model.sessionResource.toString()) {
				this._onDidChange.fire(null);
			}
		});
		this._onDidChange.fire(null);
	}

	private draftRequest(d: { id: string; text: string; createdAt: number }): ChatRequestModel {
		let r = this._draftRequests.get(d.id);
		if (!r || r.message.text !== d.text) {
			r = new ChatRequestModel({
				session: this._model as ChatModel, restoredId: d.id, timestamp: d.createdAt, variableData: { variables: [] },
				version: r ? r.version + 1 : undefined,
				message: { text: d.text, parts: [new ChatRequestTextPart(new OffsetRange(0, d.text.length), new Range(1, 1, 1, d.text.length + 1), d.text)] },
			});
			this._draftRequests.set(d.id, r);
		}
		return r;
	}

	getItems(): readonly ChatViewModelItem[] {
		return this._visibleItemsCache ??= this.computeItems();
	}

	private computeItems(): ChatViewModelItem[] {
		let items: ChatViewModelItem[] = this._items.filter((item, index) => {
			if (item.isHiddenFromTranscript || (isRequestVM(item) && item.isRequestHiddenFromTranscript) || (item.shouldBeRemovedOnSend && !item.shouldBeRemovedOnSend.afterUndoStop)) {
				return false;
			}
			if (isResponseVM(item) && index < this._items.length - 1
				&& item.isComplete && !item.isCanceled && !item.errorDetails
				&& item.response.value.length === 0 && item.contentReferences.length === 0 && item.codeCitations.length === 0
				&& !item.replyFollowups?.length && !item.result?.details) {
				return false;
			}
			return true;
		});
		if (this._options?.latestRequestOnly) {
			const latestItem = items.at(-1);
			const requestId = latestItem && (isResponseVM(latestItem) ? latestItem.requestId : latestItem.id);
			items = items.filter(item => (isResponseVM(item) ? item.requestId : item.id) === requestId);
		}
		if (this._options?.maxVisibleItems !== undefined && items.length > this._options.maxVisibleItems) {
			items = items.slice(-this._options.maxVisibleItems);
		}

		const pendingRequests = this._model.getPendingRequests().filter(pending => !pending.request.isRequestHiddenFromTranscript);
		const handoffs = this._model.pendingRequestHandoffs.get().filter(request =>
			!request.isHiddenFromTranscript && !request.isRequestHiddenFromTranscript
			&& !pendingRequests.some(pending => pending.request.id === request.id));
		if (pendingRequests.length > 0 || handoffs.length > 0) {
			// Separate steering and queued requests
			const steeringRequests = pendingRequests.filter(p => p.kind === ChatRequestQueueKind.Steering);
			const queuedRequests = pendingRequests.filter(p => p.kind === ChatRequestQueueKind.Queued);

			// Add steering requests with their divider first
			if (steeringRequests.length > 0 || handoffs.length > 0) {
				const isSystemInitiated = steeringRequests.every(p => p.request.isSystemInitiated) && handoffs.every(request => request.isSystemInitiated);
				items.push({ kind: 'pendingDivider', id: 'pending-divider-steering', sessionResource: this._model.sessionResource, isComplete: true, dividerKind: ChatRequestQueueKind.Steering, isSystemInitiated, currentRenderedHeight: undefined });
				for (const request of handoffs) {
					items.push(this.instantiationService.createInstance(ChatRequestViewModel, request, this, ChatRequestQueueKind.Steering, true));
				}
				for (const pending of steeringRequests) {
					const requestVM = this.instantiationService.createInstance(ChatRequestViewModel, pending.request, this, pending.kind);
					items.push(requestVM);
				}
			}

			// Add queued requests with their divider
			if (queuedRequests.length > 0) {
				items.push({ kind: 'pendingDivider', id: 'pending-divider-queued', sessionResource: this._model.sessionResource, isComplete: true, dividerKind: ChatRequestQueueKind.Queued, currentRenderedHeight: undefined });
				for (const pending of queuedRequests) {
					const requestVM = this.instantiationService.createInstance(ChatRequestViewModel, pending.request, this, pending.kind);
					items.push(requestVM);
				}
			}
		}

		if (this._scheduledRequests.length > 0) {
			items.push({ kind: 'pendingDivider', id: 'pending-divider-scheduled', sessionResource: this._model.sessionResource, isComplete: true, dividerKind: 'scheduled', currentRenderedHeight: undefined });
			items.push(...this._scheduledRequests);
		}

		// Drafts last, each under its own labeled divider; never part of the model's queue.
		const drafts = this._options?.latestRequestOnly ? [] : this._draftSource?.getDrafts(this._model.sessionResource) ?? [];
		const draftIds = new Set(drafts.map(d => d.id));
		for (const id of this._draftRequests.keys()) {
			if (!draftIds.has(id)) {
				this._draftRequests.delete(id);
			}
		}
		for (const d of drafts) {
			items.push({ kind: 'pendingDivider', id: `pending-divider-draft-${d.id}`, sessionResource: this._model.sessionResource, isComplete: true, dividerKind: ChatRequestQueueKind.Draft, draft: { id: d.id, label: d.label, ...(d.detail ? { detail: d.detail } : {}), ...(d.warning ? { warning: d.warning } : {}) }, currentRenderedHeight: undefined });
			items.push(this.instantiationService.createInstance(ChatRequestViewModel, this.draftRequest(d), this, ChatRequestQueueKind.Draft));
		}

		return items;
	}


	private _editing: IChatRequestViewModel | undefined = undefined;
	get editing(): IChatRequestViewModel | undefined {
		return this._editing;
	}

	setEditing(editing: IChatRequestViewModel | undefined): void {
		if (editing?.isPendingRequestHandoff || this._editing?.id === editing?.id) {
			return;
		}

		this._editing = editing;
		this._onDidChangeEditing.fire();
	}

	override dispose() {
		super.dispose();
		this._visibleItemsCache = undefined;
		this._items.length = 0;
	}
}

class ChatRequestViewModel implements IChatRequestViewModel {
	get id() {
		return this._model.id;
	}

	/**
	 * An ID that changes when the request should be re-rendered.
	 */
	get dataId() {
		return `${this.id}_${this._model.response?.id}_${this._model.version + (this._model.response?.isComplete ? 1 : 0)}${this.isPendingRequestHandoff ? '_handoff' : ''}`;
	}

	get sessionResource() {
		return this._model.session.sessionResource;
	}

	get username() {
		return 'User';
	}

	get avatarIcon(): ThemeIcon {
		return Codicon.account;
	}

	get message() {
		return this._model.message;
	}

	get messageText() {
		return this.message.text;
	}

	get attempt() {
		return this._model.attempt;
	}

	get variables() {
		return this._model.variableData.variables;
	}

	get contentReferences() {
		return this._model.response?.contentReferences;
	}

	get confirmation() {
		return this._model.confirmation;
	}

	get isComplete() {
		return this._model.response?.isComplete ?? false;
	}

	get isCompleteAddedRequest() {
		return this._model.isCompleteAddedRequest;
	}

	get isTerminalCommand() {
		return this._model.isTerminalCommand;
	}

	get shouldBeRemovedOnSend() {
		return this._model.shouldBeRemovedOnSend;
	}

	get isHiddenFromTranscript() {
		return this._model.isHiddenFromTranscript;
	}

	get isRequestHiddenFromTranscript() {
		return this._model.isRequestHiddenFromTranscript;
	}

	get shouldBeBlocked() {
		return this._model.shouldBeBlocked;
	}

	get slashCommand(): IChatAgentCommand | undefined {
		return this._model.response?.slashCommand;
	}

	get agentOrSlashCommandDetected(): boolean {
		return this._model.response?.agentOrSlashCommandDetected ?? false;
	}

	currentRenderedHeight: number | undefined;

	get attachedContext() {
		return this._model.attachedContext;
	}

	get modelId() {
		return this._model.modelId;
	}

	get modelConfiguration() {
		return this._model.modelConfiguration;
	}

	get resolvedModelId() {
		const resolvedModel = this._model.response?.result?.metadata?.resolvedModel;
		return typeof resolvedModel === 'string' ? resolvedModel : undefined;
	}

	get timestamp() {
		return this._model.timestamp;
	}

	get requestTimestamp() {
		return this._model.requestTimestamp;
	}

	get origin() {
		return this._model.origin;
	}

	get pendingKind() {
		return this._pendingKind;
	}

	get isSystemInitiated() {
		return this._model.isSystemInitiated;
	}

	get requestSource() {
		return this._model.requestSource;
	}

	get artifactRequest() {
		return this._model.artifactRequest;
	}

	get systemInitiatedLabel() {
		return this._model.systemInitiatedLabel;
	}

	get agentHostMetadata() {
		return this._model.agentHostMetadata;
	}

	constructor(
		private readonly _model: IChatRequestModel,
		readonly session: IChatViewModel,
		private readonly _pendingKind?: ChatRequestQueueKind,
		readonly isPendingRequestHandoff = false,
	) { }
}

export class ChatResponseViewModel extends Disposable implements IChatResponseViewModel {
	private _modelChangeCount = 0;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	get model() {
		return this._model;
	}

	get id() {
		return this._model.id;
	}

	get dataId() {
		return this._model.id +
			`_${this._modelChangeCount}`;
	}

	get sessionResource(): URI {
		return this._model.session.sessionResource;
	}

	get username() {
		if (this.agent) {
			const isAllowed = this.chatAgentNameService.getAgentNameRestriction(this.agent);
			if (isAllowed) {
				return this.agent.fullName || this.agent.name;
			} else {
				return getFullyQualifiedId(this.agent);
			}
		}

		return this._model.username;
	}

	get agent() {
		return this._model.agent;
	}

	get slashCommand() {
		return this._model.slashCommand;
	}

	get agentOrSlashCommandDetected() {
		return this._model.agentOrSlashCommandDetected;
	}

	get response(): IResponse {
		return this._model.response;
	}

	get usedContext(): IChatUsedContext | undefined {
		return this._model.usedContext;
	}

	get contentReferences(): ReadonlyArray<IChatContentReference> {
		return this._model.contentReferences;
	}

	get codeCitations(): ReadonlyArray<IChatCodeCitation> {
		return this._model.codeCitations;
	}

	get progressMessages(): ReadonlyArray<IChatProgressMessage> {
		return this._model.progressMessages;
	}

	get isComplete() {
		return this._model.isComplete;
	}

	get isCanceled() {
		return this._model.isCanceled;
	}

	get shouldBeBlocked() {
		return this._model.shouldBeBlocked;
	}

	get shouldBeRemovedOnSend() {
		return this._model.shouldBeRemovedOnSend;
	}

	get isHiddenFromTranscript() {
		return this._model.isHiddenFromTranscript;
	}

	get isCompleteAddedRequest() {
		return this._model.isCompleteAddedRequest;
	}

	get isTerminalCommand() {
		return this._model.request?.isTerminalCommand ?? false;
	}

	get replyFollowups() {
		return this._model.followups?.filter((f): f is IChatFollowup => f.kind === 'reply');
	}

	get result() {
		return this._model.result;
	}

	get errorDetails(): IChatResponseErrorDetails | undefined {
		return this.result?.errorDetails;
	}

	get vote() {
		return this._model.vote;
	}

	get requestId() {
		return this._model.requestId;
	}

	get isStale() {
		return this._model.isStale;
	}

	get isLast(): boolean {
		// NOTE: this scans the whole transcript, so it must not be part of `dataId`. The list widget
		// re-renders the old and new tail rows through its own last-item identity suffix.
		return this.session.getItems().at(-1) === this;
	}

	renderData: IChatResponseRenderData | undefined = undefined;
	currentRenderedHeight: number | undefined;

	private _usedReferencesExpanded: boolean | undefined;
	get usedReferencesExpanded(): boolean | undefined {
		if (typeof this._usedReferencesExpanded === 'boolean') {
			return this._usedReferencesExpanded;
		}

		return undefined;
	}

	set usedReferencesExpanded(v: boolean) {
		this._usedReferencesExpanded = v;
	}

	private _vulnerabilitiesListExpanded: boolean = false;
	get vulnerabilitiesListExpanded(): boolean {
		return this._vulnerabilitiesListExpanded;
	}

	set vulnerabilitiesListExpanded(v: boolean) {
		this._vulnerabilitiesListExpanded = v;
	}

	private readonly liveUpdateTracker: ChatStreamStatsTracker | undefined;

	get contentUpdateTimings(): IChatStreamStats | undefined {
		return this.liveUpdateTracker?.data;
	}

	get confirmationAdjustedTimestamp(): IObservable<number> {
		return this._model.confirmationAdjustedTimestamp;
	}

	get usageObs(): IObservable<IChatUsage | undefined> {
		return this._model.usageObs;
	}

	get completionTokenCountObs(): IObservable<number | undefined> {
		return this._model.completionTokenCountObs;
	}

	constructor(
		private readonly _model: IChatResponseModel,
		public readonly session: IChatViewModel,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatAgentNameService private readonly chatAgentNameService: IChatAgentNameService,
	) {
		super();

		if (!_model.isComplete) {
			this.liveUpdateTracker = this.instantiationService.createInstance(ChatStreamStatsTracker);
		}

		const wordCountScheduler = this.liveUpdateTracker ? this._register(new RunOnceScheduler(() => {
			const wordCount = countWords(_model.entireResponse.getMarkdown());
			this.liveUpdateTracker!.update({ totalWordCount: wordCount });
		}, 0)) : undefined;

		this._register(_model.onDidChange(() => {
			wordCountScheduler?.schedule();

			// new data -> new id, new content to render
			this._modelChangeCount++;

			this._onDidChange.fire();
		}));
	}

	setVote(vote: ChatAgentVoteDirection): void {
		this._modelChangeCount++;
		this._model.setVote(vote);
	}

	setEditApplied(edit: IChatTextEditGroup, editCount: number) {
		this._modelChangeCount++;
		this._model.setEditApplied(edit, editCount);
	}
}
