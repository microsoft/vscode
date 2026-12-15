/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { revive } from '../../../../../base/common/marshalling.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatService, ResponseModelState } from '../../common/chatService/chatService.js';
import type { ISerializableChatData } from '../../common/model/chatModel.js';
import { isChatTreeItem, isRequestVM, isResponseVM } from '../../common/model/chatViewModel.js';
import { ChatSessionForkError, IChatSessionForkOptions, IChatSessionRequestHistoryItem, IChatSessionsService, isAgentHostTarget } from '../../common/chatSessionsService.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { ChatRequestSlashCommandPart } from '../../common/requestParser/chatParserTypes.js';
import { CHAT_CATEGORY } from './chatActions.js';
import { ChatTreeItem, ChatViewPaneTarget, IChatWidget, IChatWidgetService } from '../chat.js';
import { ChatDynamicVariableModel } from '../attachments/chatDynamicVariables.js';
import { getDynamicVariablesForWidget } from '../attachments/chatVariables.js';

export const ForkConversationActionId = 'workbench.action.chat.forkConversation';

export interface IForkConversationOptions extends IChatSessionForkOptions {
	readonly toSide?: boolean;
}

/**
 * Parses the argument after `/fork` in agent-host chats, where
 * `/fork <prompt>` forks and sends `<prompt>`.
 *
 * @returns `undefined` for a blank argument; otherwise the prompt and its offset
 * within the argument.
 */
export function parseForkPromptArgument(argument: string): { readonly text: string; readonly offset: number } | undefined {
	// Drop the whitespace separating the prompt from `/fork`. The remainder,
	// including internal newlines and whitespace, is user-authored prompt text.
	const offset = argument.length - argument.trimStart().length;
	if (offset === argument.length) {
		return undefined;
	}
	return { text: argument.slice(offset), offset };
}

/**
 * Owns the source chat's draft of a submitted `/fork <prompt>` until the
 * fork's outcome is known. Disposing releases the source chat without clearing
 * the draft, so a fork that was not created leaves the prompt to retry.
 */
export interface IForkPromptSourceInput extends IDisposable {
	/** The chat the prompt was submitted in. */
	readonly sessionResource: URI;
	/** Settles the fork as created: clears the source draft if it is unchanged since submission, then releases the source chat. */
	readonly clear: () => void;
	/**
	 * Clears the unchanged source draft before the fork's outcome is known. {@link clear} then only
	 * releases the source chat, while disposing without it gives the draft back to an empty composer,
	 * unless a later fork of the same chat was acknowledged since, so a failed fork keeps its prompt.
	 */
	readonly acknowledge: () => void;
}

/** The most recently acknowledged fork prompt of each source input model, the only one that may restore its draft. */
const latestAcknowledgedForkPrompts = new WeakMap<object, object>();

/**
 * Captures the draft of a widget submitting `/fork <prompt>` in an
 * agent-host chat, or returns `undefined` for any other submission.
 *
 * The fork opens before the `/fork` command settles, which releases the source
 * chat. Releasing it persists its draft, including to the agent host's chat
 * draft, so the source chat is kept alive until its draft is cleared or retained.
 */
export function captureForkPromptSourceInput(widget: IChatWidget, chatService: IChatService): IForkPromptSourceInput | undefined {
	const sourceSessionResource = widget.viewModel?.sessionResource;
	if (!sourceSessionResource || !isAgentHostTarget(getChatSessionType(sourceSessionResource))) {
		return undefined;
	}
	const ownedInput = widget.getInput();
	const forkPart = widget.parsedInput.parts.find((part): part is ChatRequestSlashCommandPart =>
		part instanceof ChatRequestSlashCommandPart && part.slashCommand.command === 'fork');
	if (!forkPart || !parseForkPromptArgument(ownedInput.slice(forkPart.range.endExclusive))?.text) {
		return undefined;
	}
	const sourceInputModel = widget.viewModel?.model.inputModel;
	const sourceInput = widget.input;
	const ownedAttachments = [...sourceInput.attachmentModel.attachments];
	let sourceModelRef = chatService.acquireExistingSession(sourceSessionResource, 'ChatForkActions#forkPromptSourceInput');
	const release = () => {
		sourceModelRef?.dispose();
		sourceModelRef = undefined;
	};
	// Only the main composer holds the source input model's draft: an inline request edit has its own.
	const fromComposer = sourceInput === widget.inputPart;
	// The editor's references, such as a `#file` just completed, can be newer than the input model's.
	const ownedReferences = fromComposer ? getDynamicVariablesForWidget(widget) : [];
	// The composer of a closed widget, or one now showing another chat, no longer holds the source draft.
	const showsSource = () => fromComposer && !!sourceInputModel && widget.input === sourceInput && widget.viewModel?.model.inputModel === sourceInputModel;
	/** The source draft as its input model holds it, then as the editor shows it, which runs ahead while the widget shows the source. */
	const readDrafts = () => {
		const state = sourceInputModel?.state.get();
		const drafts: { readonly text: string; readonly attachments: readonly unknown[] }[] = [{ text: state?.inputText ?? '', attachments: state?.attachments ?? [] }];
		if (showsSource()) {
			drafts.push({ text: widget.getInput(), attachments: sourceInput.attachmentModel.attachments });
		}
		return drafts;
	};
	const isOwned = (draft: { readonly text: string; readonly attachments: readonly unknown[] }) => draft.text === ownedInput && structuralEquals(draft.attachments, ownedAttachments);
	// Settling changes the draft only where every view of it agrees.
	const isOwnedDraft = () => readDrafts().every(isOwned);
	const acknowledgment = {};
	let acknowledged = false;
	let cleared = false;
	return {
		sessionResource: sourceSessionResource,
		acknowledge: () => {
			// Right after submission, the most current view decides.
			if (acknowledged || !fromComposer || !sourceInputModel || !isOwned(readDrafts().at(-1)!)) {
				return;
			}
			acknowledged = true;
			latestAcknowledgedForkPrompts.set(sourceInputModel, acknowledgment);
			sourceInputModel.setState({ inputText: '', attachments: [], contrib: { [ChatDynamicVariableModel.ID]: [] } });
			// The input model can already be empty while the editor still shows the draft.
			if (showsSource()) {
				if (widget.getInput()) {
					widget.setInput('');
				}
				if (sourceInput.attachmentModel.attachments.length) {
					sourceInput.attachmentModel.clear();
				}
			}
		},
		clear: () => {
			cleared = true;
			try {
				// An acknowledged draft is already gone: what the composer holds now is newer, even when it reads the same.
				if (!acknowledged && isOwnedDraft()) {
					sourceInputModel?.setState({ inputText: '', attachments: [] });
				}
			} finally {
				release();
			}
		},
		dispose: () => {
			try {
				// Only into an empty composer, so a draft typed after the acknowledgment is kept.
				if (acknowledged && !cleared && sourceInputModel && latestAcknowledgedForkPrompts.get(sourceInputModel) === acknowledgment
					&& readDrafts().every(draft => !draft.text && !draft.attachments.length)) {
					sourceInputModel.setState({ inputText: ownedInput, attachments: ownedAttachments, contrib: { [ChatDynamicVariableModel.ID]: ownedReferences } });
				}
			} finally {
				release();
			}
		},
	};
}

export class ForkConversationAction extends Action2 {
	constructor() {
		super({
			id: ForkConversationActionId,
			title: localize2('chat.forkConversation.label', "Fork Conversation"),
			tooltip: localize2('chat.forkConversation.tooltip', "Fork conversation from this point"),
			f1: false,
			category: CHAT_CATEGORY,
			icon: Codicon.repoForked,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.readOnly.negate()),
			menu: [
				{
					id: MenuId.ChatMessageCheckpoint,
					group: 'navigation',
					order: 3,
					when: ContextKeyExpr.and(
						ChatContextKeys.isRequest,
						ChatContextKeys.isFirstRequest.negate(),
						ContextKeyExpr.or(
							ContextKeyExpr.or(ChatContextKeys.lockedToCodingAgent.negate(), ChatContextKeyExprs.isAgentHostSession),
							ChatContextKeys.chatSessionSupportsFork
						),
						ChatContextKeys.readOnly.negate()
					)
				}
			]
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const instantiationService = accessor.get(IInstantiationService);
		const chatService = accessor.get(IChatService);
		const chatSessionsService = accessor.get(IChatSessionsService);
		const forkedTitlePrefix = localize('chat.forked.titlePrefix', "Forked: ");
		const canOpenFork = this._captureForkNavigation(accessor);

		// When invoked via /fork slash command, args[0] is a URI (sessionResource).
		// Fork at the last request in that session.
		if (URI.isUri(args[0])) {
			const sourceSessionResource = args[0];
			const options = typeof args[1] === 'object' && args[1] !== null ? args[1] as IForkConversationOptions : undefined;

			// Check if this is a contributed session that supports forking
			const contentProviderSchemes = chatSessionsService.getContentProviderSchemes();
			if (contentProviderSchemes.includes(getChatSessionType(sourceSessionResource))) {
				try {
					if (await this._tryForkAsChat(instantiationService, sourceSessionResource, undefined, options, canOpenFork)) {
						return;
					}
					return await this.forkContributedChatSession(sourceSessionResource, undefined, false, chatSessionsService, instantiationService, options, canOpenFork);
				} catch (error) {
					await this._handleForkPromptError(error, sourceSessionResource, instantiationService, options);
					throw error;
				}
			}

			const chatModel = chatService.getSession(sourceSessionResource);
			if (!chatModel) {
				return;
			}

			const serializedData = chatModel.toJSON();
			if (serializedData.requests.length === 0) {
				return;
			}

			const cleanData = revive(JSON.parse(JSON.stringify(serializedData))) as ISerializableChatData;
			cleanData.sessionId = generateUuid();
			const forkTimestamp = Date.now();
			cleanData.creationDate = forkTimestamp;
			cleanData.customTitle = chatModel.title.startsWith(forkedTitlePrefix)
				? chatModel.title
				: localize('chat.forked.title', "Forked: {0}", chatModel.title);
			for (const [index, req] of cleanData.requests.entries()) {
				req.shouldBeRemovedOnSend = undefined;
				req.isHidden = undefined;
				// Generate fresh IDs so the tree doesn't reuse stale DOM from the source session
				req.requestId = generateUuid();
				req.responseId = req.responseId ? generateUuid() : undefined;
				req.timestamp = forkTimestamp + index;
				if (req.response) {
					req.modelState = { value: ResponseModelState.Complete, completedAt: forkTimestamp + index };
				}
			}

			const modelRef = chatService.loadSessionFromData(cleanData, 'ChatForkActions#forkCleanSession', 'currentSession');

			// Defer navigation until after the slash command flow completes.
			const newSessionResource = modelRef.object.sessionResource;
			setTimeout(async () => {
				try {
					await this._openForkedSession(instantiationService, chatModel.sessionResource, newSessionResource, undefined, canOpenFork);
				} finally {
					modelRef.dispose();
				}
			}, 0);
			return;
		}

		// When invoked from the checkpoint menu, args[0] is a ChatTreeItem.
		const arg = args[0] as (IForkConversationOptions & { element?: unknown; context?: unknown; item?: unknown }) | undefined;
		const options: IForkConversationOptions | undefined = arg?.toSide === true ? { toSide: true } : undefined;
		let item: ChatTreeItem | undefined = isChatTreeItem(arg)
			? arg
			: isChatTreeItem(arg?.element)
				? arg.element
				: isChatTreeItem(arg?.context)
					? arg.context
					: isChatTreeItem(arg?.item)
						? arg.item
						: undefined;
		const widget = item ? chatWidgetService.getWidgetBySessionResource(item.sessionResource) : chatWidgetService.lastFocusedWidget;
		if (!isResponseVM(item) && !isRequestVM(item)) {
			item = widget?.getFocus();
		}

		if (!item) {
			return;
		}

		const sessionResource = widget?.viewModel?.sessionResource ?? (isChatTreeItem(item) ? item.sessionResource : undefined);
		if (!sessionResource) {
			return;
		}

		// Get all requests and find the target request index
		const targetRequestId = isRequestVM(item) ? item.id : isResponseVM(item) ? item.requestId : undefined;
		if (!targetRequestId) {
			return;
		}

		// Check if this is a contributed session that supports forking
		const contentProviderSchemes = chatSessionsService.getContentProviderSchemes();
		if (contentProviderSchemes.includes(getChatSessionType(sessionResource))) {
			const contributedSession = await chatSessionsService.getOrCreateChatSession(sessionResource, CancellationToken.None);
			let request = contributedSession.history.find((entry): entry is IChatSessionRequestHistoryItem => entry.type === 'request' && entry.id === targetRequestId);
			if (!request) {
				const chatModel = chatService.getSession(sessionResource);
				const serializedData = chatModel?.toJSON();
				for (const [, entry] of serializedData?.requests.entries() ?? []) {
					if (entry.requestId === targetRequestId) {
						request = {
							id: entry.requestId,
							type: 'request',
							prompt: typeof entry.message === 'string' ? entry.message : entry.message.text,
							participant: entry.agent?.id ?? '',
							variableData: entry.variableData,
							modelId: entry.modelId,
						};
						break;
					}
				}
			}
			try {
				if (await this._tryForkAsChat(instantiationService, sessionResource, request, options, canOpenFork)) {
					return;
				}
				return await this.forkContributedChatSession(sessionResource, request, true, chatSessionsService, instantiationService, options, canOpenFork);
			} catch (error) {
				await this._handleForkPromptError(error, sessionResource, instantiationService, options);
				throw error;
			}
		}

		const chatModel = chatService.getSession(sessionResource);
		if (!chatModel) {
			return;
		}

		// Export the full session data and truncate to include only requests up to and including the target
		const serializedData = chatModel.toJSON();
		const isRequestItem = isRequestVM(item);
		let targetIndex = -1;
		if (widget?.viewModel) {
			let requestIndex = -1;
			for (const entry of widget.viewModel.getItems()) {
				if (isRequestVM(entry)) {
					requestIndex += 1;
				}
				if (entry.id === item?.id) {
					targetIndex = isRequestVM(entry) ? Math.max(0, requestIndex - 1) : requestIndex;
					break;
				}
			}
		}
		if (targetIndex < 0) {
			const requestIndex = chatModel.getRequests().findIndex(r => r.id === targetRequestId);
			targetIndex = isRequestItem ? Math.max(0, requestIndex - 1) : requestIndex;
		}
		if (targetIndex < 0) {
			return;
		}

		const forkedData = revive(JSON.parse(JSON.stringify({
			...serializedData,
			requests: serializedData.requests.slice(0, targetIndex + 1),
		}))) as ISerializableChatData;
		forkedData.sessionId = generateUuid();
		const forkedTimestamp = Date.now();
		forkedData.creationDate = forkedTimestamp;
		forkedData.customTitle = chatModel.title.startsWith(forkedTitlePrefix)
			? chatModel.title
			: localize('chat.forked.title', "Forked: {0}", chatModel.title);
		for (const [index, req] of forkedData.requests.entries()) {
			req.shouldBeRemovedOnSend = undefined;
			req.isHidden = undefined;
			// Generate fresh IDs so the tree doesn't reuse stale DOM from the source session
			req.requestId = generateUuid();
			req.responseId = req.responseId ? generateUuid() : undefined;
			req.timestamp = forkedTimestamp + index;
			if (req.response) {
				req.modelState = { value: ResponseModelState.Complete, completedAt: forkedTimestamp + index };
			}
		}

		const modelRef = chatService.loadSessionFromData(forkedData, 'ChatForkActions#forkSession', 'currentSession');

		if (!modelRef) {
			return;
		}

		// Navigate to the new session in the chat view pane
		try {
			const newSessionResource = modelRef.object.sessionResource;
			await this._openForkedSession(instantiationService, chatModel.sessionResource, newSessionResource, options, canOpenFork);
		} finally {
			modelRef.dispose();
		}
	}

	/** Captures whether the invoking surface still permits navigation after the fork completes. */
	protected _captureForkNavigation(_accessor: ServicesAccessor): () => boolean {
		return () => true;
	}

	protected async _openForkedSession(instantiationService: IInstantiationService, parentSessionResource: URI, forkedSessionResource: URI, _options?: IForkConversationOptions, canOpenFork: () => boolean = () => true): Promise<void> {
		if (!canOpenFork()) {
			return;
		}
		await instantiationService.invokeFunction(async accessor => {
			const chatWidgetService = accessor.get(IChatWidgetService);
			await chatWidgetService.openSession(forkedSessionResource, ChatViewPaneTarget, { sessionTypeSelectionReason: 'currentSession' });
		});
	}

	/**
	 * Hook for surfaces (the Agents window) that prefer to fork a multi-chat
	 * session into a new peer chat in the same session rather than a brand-new
	 * session. Returns `true` when it fully handled the fork; the default
	 * implementation does nothing and returns `false`, so the standard
	 * session-creating fork path runs.
	 */
	protected async _tryForkAsChat(_instantiationService: IInstantiationService, _sourceSessionResource: URI, _request: IChatSessionRequestHistoryItem | undefined, _options?: IForkConversationOptions, _canOpenFork?: () => boolean): Promise<boolean> {
		return false;
	}

	private readonly pendingForks = new Set<{ readonly key: string; readonly context: object | undefined; readonly promise: Promise<void> }>();

	private async forkContributedChatSession(sourceSessionResource: URI, request: IChatSessionRequestHistoryItem | undefined, openForkedSessionImmediately: boolean, chatSessionsService: IChatSessionsService, instantiationService: IInstantiationService, options: IForkConversationOptions | undefined, canOpenFork: () => boolean) {
		const title = options?.title?.trim() || undefined;
		const forkOptions: IChatSessionForkOptions | undefined = title || options?.initialMessage
			? { ...(title ? { title } : {}), ...(options?.initialMessage ? { initialMessage: options.initialMessage } : {}), ...(options?.sourceRequestId ? { sourceRequestId: options.sourceRequestId } : {}) }
			: undefined;
		const initialMessage = options?.initialMessage;
		const pendingKey = JSON.stringify([sourceSessionResource.toString(), request?.id, options?.sourceRequestId, title, initialMessage?.text, initialMessage?.textOffset]);
		const context = initialMessage?.requestOptions ?? initialMessage;
		for (const pending of this.pendingForks) {
			if (pending.key === pendingKey && pending.context === context) {
				return pending.promise;
			}
		}

		const forkPromise = (async () => {
			const cts = new CancellationTokenSource();
			try {
				const forkedItem = await chatSessionsService.forkChatSession(sourceSessionResource, request, cts.token, forkOptions);
				const open = () => this._openForkedSession(instantiationService, sourceSessionResource, forkedItem.resource, options, canOpenFork);
				if (openForkedSessionImmediately || options?.initialMessage) {
					try {
						await open();
					} catch (error) {
						if (options?.initialMessage) {
							throw new ChatSessionForkError(forkedItem.resource, error);
						}
						throw error;
					}
				} else {
					setTimeout(open, 0);
				}
			} finally {
				cts.dispose();
			}
		})();

		const pending = { key: pendingKey, context, promise: forkPromise };
		this.pendingForks.add(pending);
		try {
			await forkPromise;
		} finally {
			this.pendingForks.delete(pending);
		}
	}

	private async _handleForkPromptError(error: unknown, sourceSessionResource: URI, instantiationService: IInstantiationService, options: IForkConversationOptions | undefined): Promise<void> {
		if (!options?.initialMessage || isCancellationError(error)) {
			return;
		}
		if (error instanceof ChatSessionForkError) {
			await instantiationService.invokeFunction(accessor => {
				const notificationService = accessor.get(INotificationService);
				notificationService.prompt(
					Severity.Warning,
					localize('chat.forkInitialMessageUnknown', "The fork request outcome is unknown: {0}. Inspect the target before sending the prompt again.", toErrorMessage(error.cause)),
					[{
						label: localize('chat.fork.inspectTarget', "Inspect Target"),
						run: async () => {
							try {
								await this._openForkedSession(instantiationService, sourceSessionResource, error.target, options);
							} catch (openError) {
								notificationService.error(localize('chat.fork.inspectTargetFailed', "The forked chat could not be opened: {0}.", toErrorMessage(openError)));
							}
						}
					}]
				);
			});
			return;
		}
		await instantiationService.invokeFunction(accessor => {
			accessor.get(INotificationService).error(localize('chat.forkInitialMessageFailed', "The fork could not be created: {0}.", toErrorMessage(error)));
		});
	}
}
