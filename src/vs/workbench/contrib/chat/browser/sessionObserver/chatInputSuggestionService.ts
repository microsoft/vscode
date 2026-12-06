/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { getOrSet, ResourceMap } from '../../../../../base/common/map.js';
import { autorun } from '../../../../../base/common/observable.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { InlineCompletion, InlineCompletionContext, InlineCompletionEndOfLifeReason, InlineCompletionEndOfLifeReasonKind, InlineCompletions, InlineCompletionsProvider } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { InlineCompletionsController } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { ChatRequestQueueKind, IChatService } from '../../common/chatService/chatService.js';
import { ActiveChatSessionHost, ChatInputSuggestionState, IChatDraftRequestService, IChatInputAnswerSurface, IChatInputSuggestion, IChatInputSuggestionEvent, IChatInputSuggestionService, IChatRequestSubmission, IChatSessionObserverService, suggestedAnswerForQuestion } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidget, IChatWidgetService } from '../chat.js';
import { CHAT_QUESTION_ANSWER_SCHEME, getChatQuestionAnswerQuestion, getChatQuestionAnswerSessionResource } from '../widget/chatContentParts/chatQuestionAnswerEditor.js';
import { chatInputInlineCompletionsSetting } from '../widget/input/editor/chatInputInlineSuggestions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { hideInlineCompletionId } from '../../../../../editor/contrib/inlineCompletions/browser/controller/commandIds.js';
import { InlineCompletionContextKeys } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionContextKeys.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

// Esc hides a suggestion in a chat input as it does in any editor. The editor's own rule needs
// `editorTextFocus`, which a chat input (a simple widget) never sets, so there Esc did nothing.
KeybindingsRegistry.registerKeybindingRule({
	id: hideInlineCompletionId,
	weight: KeybindingWeight.EditorContrib + 90,
	primary: KeyCode.Escape,
	when: ContextKeyExpr.and(ChatContextKeys.inChatInput, ContextKeyExpr.or(InlineCompletionContextKeys.inlineSuggestionVisible, InlineCompletionContextKeys.inlineEditVisible)),
});

/** An editor placeholder that renders nothing, set while a pushed suggestion shows. */
const HIDDEN_PLACEHOLDER = ' ';

interface IEntry {
	readonly owner: string;
	readonly suggestion: IChatInputSuggestion;
	shown: boolean;
	accepted?: { chars: number; text: string };
	/** Esc: gone for good; only a newer suggestion shows again. */
	dismissed?: boolean;
}

interface ISuggestionItem extends InlineCompletion {
	readonly entry: IEntry;
	readonly session: URI;
	/** The words this input offers: the whole suggestion in the chat input, a question's own in its answer box. */
	readonly text: string;
	readonly answerRequestId?: string;
	/** For an answer box: the index of its carousel's question. */
	readonly questionIndex?: number;
}

interface ISuggestionList extends InlineCompletions<ISuggestionItem> {
	readonly items: readonly ISuggestionItem[];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trimStart().toLowerCase();

/** The ghost text: the suggested message, or for an answer, the picked options and any added words, a line per question. */
function suggestionText(s: IChatInputSuggestion): string {
	if (s.text) {
		return s.text;
	}
	const a = s.answer;
	const line = (q: { readonly selectedOptions?: readonly string[]; readonly freeform?: string }) => [q.selectedOptions?.join(', '), q.freeform].filter(Boolean).join(' — ');
	return a ? (a.questions ? a.questions.map(line).filter(Boolean).join('\n') : line(a)) : '';
}

/** A suggested answer's own words, across its questions, in their order. */
function answerWords(a: IChatInputSuggestion['answer']): string {
	return a?.questions ? a.questions.map(q => q.freeform).filter(Boolean).join('\n') : a?.freeform ?? '';
}

function answerUsesSuggestion(e: IEntry, selected: readonly string[], words: string): boolean {
	const parts = [e.suggestion.answer, ...e.suggestion.answer?.questions ?? []];
	return !!e.accepted || parts.some(q => q?.selectedOptions?.some(p => selected.some(s => s === p || s.startsWith(`${p} - `))) || (!!q?.freeform?.trim() && words.includes(q.freeform.trim())));
}

type AnswerKind = 'answer' | 'planDecision';

/**
 * Pushed input suggestions (Next Action Prediction): ghost text in every chat
 * input bound to the session, rendered by the input's own inline-completions controller.
 * Tab puts it in the box; it is never sent on its own.
 */
export class ChatInputSuggestionService extends Disposable implements IChatInputSuggestionService {
	declare readonly _serviceBrand: undefined;

	private readonly entries = new ResourceMap<IEntry>();
	private readonly _onDidChangeSuggestions = this._register(new Emitter<URI>());
	readonly onDidChangeSuggestions = this._onDidChangeSuggestions.event;
	private readonly _onDidChangeSuggestionState = this._register(new Emitter<IChatInputSuggestionEvent>());
	readonly onDidChangeSuggestionState = this._onDidChangeSuggestionState.event;
	private readonly _onDidSubmitRequest = this._register(new Emitter<IChatRequestSubmission>());
	readonly onDidSubmitRequest = this._onDidSubmitRequest.event;

	constructor(
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatService chatService: IChatService,
		@IChatSessionObserverService private readonly observer: IChatSessionObserverService,
		@IChatDraftRequestService private readonly drafts: IChatDraftRequestService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		const provider: InlineCompletionsProvider<ISuggestionList> = {
			groupId: 'chatInputSuggestion',
			// A new or withdrawn suggestion refetches in every input showing one, so none keeps a stale one.
			onDidChangeInlineCompletions: Event.map(this._onDidChangeSuggestions.event, () => undefined),
			provideInlineCompletions: (model, position, context, token) => this.provide(model, position, context, token),
			handleItemDidShow: (_list, item) => this.onShown(item),
			// The editor counts the accepted length from the start of the item's range, the whole input.
			handlePartialAccept: (_list, item, _chars, info) => this.onAccepted(item, info.acceptedLength, true),
			handleEndOfLifetime: (_list, item, reason) => this.onEnd(item, reason),
			disposeInlineCompletions: () => { },
		};
		for (const scheme of [Schemas.vscodeChatInput, Schemas.sessionsChatInput]) {
			this._register(languageFeaturesService.inlineCompletionsProvider.register({ scheme }, provider));
		}
		// An answer box's model is a simple widget's, which a selector reaches only with access to all models.
		this._register(languageFeaturesService.inlineCompletionsProvider.register({ scheme: CHAT_QUESTION_ANSWER_SCHEME, hasAccessToAllModels: true }, provider));

		// Chat inputs keep inline suggestions off unless Copilot's chat completions are on; a
		// pushed suggestion turns them on for the inputs bound to its session, while it lasts.
		// It stays in place like a placeholder: shown before the input is focused and kept on blur,
		// so the input doesn't grow on focus and shrink on blur.
		const bindWidget = (w: IChatWidget) => {
			if (this.widgetListeners.has(w)) {
				return;
			}
			const store = new DisposableStore();
			store.add(w.inputEditor.onDidFocusEditorText(() => this.showIn(w)));
			store.add(w.onDidShow(() => this.showIn(w)));
			store.add(w.onDidChangeViewModel(() => this.syncWidget(w)));
			// Focus in any other editor stops every other editor's ghost text; bring it back here.
			const controller = InlineCompletionsController.get(w.inputEditor);
			if (controller) {
				const reshow = store.add(new MutableDisposable());
				store.add(autorun(reader => {
					const state = controller.model.read(reader)?.state.read(reader);
					if (!state && this.fits(w)) {
						reshow.value = disposableTimeout(() => this.showIn(w), 0);
					}
				}));
			}
			this.widgetListeners.set(w, store);
		};
		this.chatWidgetService.getAllWidgets().forEach(bindWidget);
		this._register(this.chatWidgetService.onDidAddWidget(bindWidget));
		this._register(this.chatWidgetService.onDidRemoveWidget(w => this.widgetListeners.deleteAndDispose(w)));

		// Every new submission: report it, and tie it to the suggestion or draft it came from.
		this._register(chatService.onDidAcceptRequest(e => {
			if (e.text === undefined) {
				return;
			}
			const session = e.chatSessionResource;
			// A draft sent from its row does not use (or consume) an unrelated composer suggestion.
			const entry = e.suggestedDraftId === undefined ? this.composerEntry(session) : undefined;
			const draft = e.suggestedDraftId === undefined ? undefined : this.drafts.dispatchingDraft(e.suggestedDraftId);
			const kind = e.queue === ChatRequestQueueKind.Steering ? 'steer' : e.queue === ChatRequestQueueKind.Queued ? 'queue' : 'send';
			// Sent from an input Tab or a word-accept took the suggestion into: its owner decides whether it counts.
			const fromSuggestion = entry?.accepted ? { id: entry.suggestion.id, owner: entry.owner, acceptedChars: entry.accepted.chars } : undefined;
			const requestId = generateUuid();
			this._onDidSubmitRequest.fire({
				session, requestId, text: e.text, kind, host: this.hostFor(session),
				...(fromSuggestion ? { fromSuggestion } : {}), ...(draft ? { fromDraft: { id: draft.id, owner: draft.owner } } : {}),
			});
			if (draft) {
				this.drafts.resolveDraft(draft.id, kind === 'steer' ? 'steered' : kind === 'queue' ? 'queued' : 'sent', { finalText: e.text, edited: norm(e.text) !== norm(draft.text), requestId });
			}
			if (entry && this.entries.get(session) === entry) {
				this.entries.delete(session);
				this.clearShown(session);
				this._onDidChangeSuggestions.fire(session);
				this.restore(session);
			}
		}));
	}

	private readonly widgetListeners = this._register(new DisposableMap<IChatWidget>());

	private composerEntry(session: URI): IEntry | undefined {
		const entry = this.entries.get(session);
		const answer = entry?.suggestion.answer;
		if (answer && (answer.questionId !== undefined || answer.reviewId !== undefined || this.answerSurfaces.has(session))) {
			return undefined;
		}
		return entry;
	}

	/** The live, undismissed suggestion for the session a widget shows. */
	private entryFor(w: IChatWidget): IEntry | undefined {
		const session = w.viewModel?.sessionResource;
		const entry = session ? this.composerEntry(session) : undefined;
		return entry && !entry.dismissed ? entry : undefined;
	}

	/** Whether a visible widget's input could show its session's suggestion over what it holds now. */
	private fits(w: IChatWidget): boolean {
		const entry = this.entryFor(w);
		if (!entry || !w.visible) {
			return false;
		}
		const current = w.inputEditor.getModel()?.getValue() ?? '';
		return !current.trim() || norm(suggestionText(entry.suggestion)).startsWith(norm(current));
	}

	/** Shows the session's suggestion in a visible widget's input, focused or not, and keeps it on blur. */
	private showIn(w: IChatWidget): void {
		if (!this.entryFor(w) || !w.visible) {
			return;
		}
		w.inputEditor.updateOptions({ inlineSuggest: { enabled: true, keepOnBlur: true } });
		InlineCompletionsController.get(w.inputEditor)?.model.get()?.trigger();
	}

	/** A widget switched sessions: show the new one's suggestion, or put the input back as configured. */
	private syncWidget(w: IChatWidget): void {
		// The input keeps an inline completion that is still valid (forward stability), so the last
		// session's suggestion would stay over this one's until the user typed.
		InlineCompletionsController.get(w.inputEditor)?.model.get()?.stop();
		if (this.entryFor(w)) {
			this.showIn(w);
		} else {
			this.restoreWidget(w);
		}
	}

	/**
	 * Drops what the session's inputs show now: an input keeps an inline completion that is still
	 * valid (forward stability), so a replaced suggestion would otherwise stay until the user types.
	 */
	private clearShown(session: URI): void {
		for (const w of this.chatWidgetService.getAllWidgets()) {
			if (w.viewModel?.sessionResource.toString() === session.toString()) {
				InlineCompletionsController.get(w.inputEditor)?.model.get()?.stop();
			}
		}
	}

	/** Restores the configured inline-suggestion setting and the placeholder on the inputs bound to a session. */
	private restore(session: URI): void {
		for (const w of this.chatWidgetService.getAllWidgets()) {
			if (w.viewModel?.sessionResource.toString() === session.toString()) {
				this.restoreWidget(w);
			}
		}
	}

	private restoreWidget(w: IChatWidget): void {
		const enabled = this.configurationService.getValue<boolean>(chatInputInlineCompletionsSetting) === true;
		w.inputEditor.updateOptions({ inlineSuggest: { enabled, keepOnBlur: false } });
		this.setPlaceholderHidden(w, false);
	}

	/** The placeholder each input had before a suggestion showed in it. */
	private readonly hiddenPlaceholders = new WeakMap<IChatWidget, string>();

	/**
	 * While a suggestion shows as ghost text in a session's inputs, their placeholder (it would trail
	 * the ghost text) gives way: an editor placeholder of one space renders nothing, and the chat
	 * input's own placeholder decoration yields to any editor placeholder, as it does to dictation's.
	 */
	private markShown(session: URI, shown: boolean): void {
		for (const w of this.chatWidgetService.getAllWidgets()) {
			if (w.viewModel?.sessionResource.toString() === session.toString()) {
				this.setPlaceholderHidden(w, shown);
			}
		}
	}

	private setPlaceholderHidden(w: IChatWidget, hidden: boolean): void {
		const editor = w.inputEditor;
		if (hidden && !this.hiddenPlaceholders.has(w)) {
			this.hiddenPlaceholders.set(w, editor.getOption(EditorOption.placeholder) ?? '');
			editor.updateOptions({ placeholder: HIDDEN_PLACEHOLDER });
		} else if (!hidden && this.hiddenPlaceholders.has(w)) {
			const previous = this.hiddenPlaceholders.get(w)!;
			this.hiddenPlaceholders.delete(w);
			if (editor.getOption(EditorOption.placeholder) === HIDDEN_PLACEHOLDER) {
				editor.updateOptions({ placeholder: previous });
			}
		}
	}

	private hostFor(session: URI): ActiveChatSessionHost {
		return this.observer.activeSessions.find(a => a.resource.toString() === session.toString())?.host ?? 'chatView';
	}

	private widgetFor(model: ITextModel): IChatWidget | undefined {
		return this.chatWidgetService.getAllWidgets().find(w => w.inputEditor.getModel() === model);
	}

	setSuggestion(owner: string, session: URI, suggestion: IChatInputSuggestion | undefined): void {
		const prev = this.entries.get(session);
		if (prev && (!suggestion || prev.suggestion.id !== suggestion.id)) {
			this.fire(session, prev, suggestion ? 'superseded' : 'invalidated');
		}
		if (suggestion) {
			this.entries.set(session, { owner, suggestion, shown: false });
		} else {
			this.entries.delete(session);
		}
		this.clearShown(session);
		this._onDidChangeSuggestions.fire(session);
		if (!this.composerEntry(session)) {
			this.restore(session);
			return;
		}
		// Show it at once in every visible input on the session, focused or not.
		for (const w of this.chatWidgetService.getAllWidgets()) {
			if (w.viewModel?.sessionResource.toString() === session.toString()) {
				this.showIn(w);
			}
		}
	}

	getSuggestion(session: URI): (IChatInputSuggestion & { readonly owner: string }) | undefined {
		const e = this.entries.get(session);
		return e ? { ...e.suggestion, owner: e.owner } : undefined;
	}

	private readonly answerSurfaces = new ResourceMap<Set<{ kind: AnswerKind; requestId: string | undefined }>>();

	private answerEntry(session: URI, kind: AnswerKind, requestId: string | undefined): IEntry | undefined {
		const entry = this.entries.get(session);
		const answer = entry?.suggestion.answer;
		if (!requestId || !answer || entry?.dismissed) {
			return undefined;
		}
		return (kind === 'answer'
			? answer.questionId === requestId && answer.reviewId === undefined
			: answer.reviewId === requestId && answer.questionId === undefined) ? entry : undefined;
	}

	claimAnswerSurface(session: URI, kind: AnswerKind, requestId: string | undefined): IChatInputAnswerSurface {
		const target = { kind, requestId };
		const wasInComposer = this.composerEntry(session)?.suggestion.answer;
		const active = getOrSet(this.answerSurfaces, session, new Set<typeof target>());
		active.add(target);
		if (wasInComposer) {
			this.clearShown(session);
			this.restore(session);
		}
		const entryForSurface = () => active.has(target) ? this.answerEntry(session, kind, requestId) : undefined;
		let previous = entryForSurface();
		const store = new DisposableStore();
		const onDidChangeAnswer = Event.signal(Event.filter(this.onDidChangeSuggestions, uri => {
			if (!active.has(target) || !isEqual(uri, session)) {
				return false;
			}
			const entry = entryForSurface();
			if (previous === entry) {
				return false;
			}
			previous = entry;
			return true;
		}, store));
		const dispose = () => {
			store.dispose();
			if (active.delete(target) && !active.size) {
				this.answerSurfaces.delete(session);
				if (this.composerEntry(session)?.suggestion.answer) {
					for (const w of this.chatWidgetService.getAllWidgets()) {
						if (w.viewModel?.sessionResource.toString() === session.toString()) {
							this.showIn(w);
						}
					}
				}
			}
		};
		return {
			get answer() { return entryForSurface()?.suggestion.answer; },
			onDidChangeAnswer,
			reportInteraction: (state, acceptedChars, questionIndex) => {
				const entry = entryForSurface();
				if (entry) {
					this.reportAnswerInteraction(session, entry, state, acceptedChars, questionIndex);
				}
			},
			submit: (selected, words) => {
				if (!active.has(target)) {
					return;
				}
				const entry = entryForSurface();
				const used = entry && answerUsesSuggestion(entry, selected, words) ? entry : undefined;
				dispose();
				this._onDidSubmitRequest.fire({
					session, requestId: requestId ?? generateUuid(), text: [selected.join(', '), words].filter(Boolean).join(' — '), kind, host: this.hostFor(session),
					...(used ? { fromSuggestion: { id: used.suggestion.id, owner: used.owner, acceptedChars: used.accepted?.chars ?? 0 } } : {}),
				});
				if (entry && this.entries.get(session) === entry) {
					this.entries.delete(session);
					this._onDidChangeSuggestions.fire(session);
				}
			},
			dispose,
		};
	}

	private reportAnswerInteraction(session: URI, e: IEntry, state: 'shown' | 'accepted', acceptedChars?: number, questionIndex?: number): void {
		const page = questionIndex !== undefined ? { questionIndex } : {};
		if (state === 'shown') {
			if (!e.shown) {
				e.shown = true;
				this.fire(session, e, 'shown', page);
			}
			return;
		}
		const words = answerWords(e.suggestion.answer);
		const chars = acceptedChars ?? words.length;
		e.accepted = { chars, text: words.slice(0, chars) };
		this.fire(session, e, 'accepted', { acceptedChars: chars, ...page });
	}

	reportState(session: URI, id: string, state: ChatInputSuggestionState, host: ActiveChatSessionHost, details?: { acceptedChars?: number; reason?: string }): void {
		const e = this.composerEntry(session);
		if (e && e.suggestion.id === id) {
			this._onDidChangeSuggestionState.fire({ id, session, owner: e.owner, state, host, ...details });
		}
	}

	private fire(session: URI, e: IEntry, state: ChatInputSuggestionState, details?: { acceptedChars?: number; reason?: string; selectedOptions?: readonly string[]; questionIndex?: number }): void {
		this._onDidChangeSuggestionState.fire({ id: e.suggestion.id, session, owner: e.owner, state, host: this.hostFor(session), ...details });
	}

	private provide(model: ITextModel, position: Position, _context: InlineCompletionContext, _token: CancellationToken): ISuggestionList | undefined {
		const answerSession = getChatQuestionAnswerSessionResource(model.uri);
		const question = getChatQuestionAnswerQuestion(model.uri);
		let session: URI | undefined;
		let text: string | undefined;
		let entry: IEntry | undefined;
		if (answerSession) {
			session = answerSession;
			if (!question?.requestId) {
				return undefined;
			}
			entry = this.answerBoxEntry(session, question.requestId);
			text = suggestedAnswerForQuestion(entry?.suggestion.answer, question.index, question.count)?.freeform;
		} else {
			const widget = this.widgetFor(model);
			session = widget?.viewModel?.sessionResource;
			// A session with no turn yet (a new-session composer) has nothing to reply to.
			if (!session || !widget?.viewModel?.model.hasRequests) {
				return undefined;
			}
			entry = this.composerEntry(session);
			text = entry && suggestionText(entry.suggestion);
		}
		if (!entry || entry.dismissed || !text) {
			return undefined;
		}
		const current = model.getValue();
		const end = model.getFullModelRange().getEndPosition();
		if (!position.equals(end)) {
			return undefined;
		}
		// Shown only on an empty input, or one holding a prefix of the suggestion; never over other text.
		if (current.trim() && !norm(text).startsWith(norm(current))) {
			if (!entry.shown) {
				this.fire(session, entry, 'hidden', { reason: 'userTypedFirst' });
			}
			return undefined;
		}
		const insertText = current && text.toLowerCase().startsWith(current.toLowerCase()) ? current + text.slice(current.length) : text;
		const item: ISuggestionItem = {
			insertText,
			range: new Range(1, 1, end.lineNumber, end.column),
			entry,
			session,
			text,
			...(question ? { answerRequestId: question.requestId, questionIndex: question.index } : {}),
		};
		return { items: [item], enableForwardStability: true };
	}

	private answerBoxEntry(session: URI, requestId: string): IEntry | undefined {
		const surfaces = this.answerSurfaces.get(session);
		return surfaces && [...surfaces].some(s => s.kind === 'answer' && s.requestId === requestId)
			? this.answerEntry(session, 'answer', requestId) : undefined;
	}

	private currentEntry(item: ISuggestionItem): IEntry | undefined {
		const entry = item.answerRequestId ? this.answerBoxEntry(item.session, item.answerRequestId) : this.composerEntry(item.session);
		return entry === item.entry && !entry.dismissed ? entry : undefined;
	}

	private onShown(item: ISuggestionItem): void {
		const e = this.currentEntry(item);
		if (!e) {
			return;
		}
		// Only ghost text in the chat input hides its placeholder: an answer box's leaves the chat input as it was.
		if (!item.answerRequestId) {
			this.markShown(item.session, true);
		}
		if (!e.shown) {
			e.shown = true;
			this.fire(item.session, e, 'shown', item.questionIndex !== undefined ? { questionIndex: item.questionIndex } : undefined);
		}
	}

	/** `chars`: how many of the suggestion's first characters the input holds after the accept, what it held before included. */
	private onAccepted(item: ISuggestionItem, chars: number, partial: boolean): void {
		const e = this.currentEntry(item);
		if (e) {
			const accepted = Math.min(item.text.length, Math.max(0, chars));
			e.accepted = { chars: accepted, text: item.text.slice(0, accepted) };
			this.fire(item.session, e, partial ? 'partiallyAccepted' : 'accepted', { acceptedChars: accepted, ...(item.questionIndex !== undefined ? { questionIndex: item.questionIndex } : {}) });
		}
	}

	private onEnd(item: ISuggestionItem, reason: InlineCompletionEndOfLifeReason<ISuggestionItem>): void {
		const e = this.currentEntry(item);
		if (!e) {
			return;
		}
		if (reason.kind !== InlineCompletionEndOfLifeReasonKind.Ignored && !item.answerRequestId) {
			this.markShown(item.session, false);
		}
		if (reason.kind === InlineCompletionEndOfLifeReasonKind.Accepted) {
			this.onAccepted(item, item.text.length, false);
		} else if (reason.kind === InlineCompletionEndOfLifeReasonKind.Rejected) {
			e.dismissed = true;
			this.fire(item.session, e, 'rejected');
			if (item.answerRequestId) {
				this._onDidChangeSuggestions.fire(item.session);
			}
			this.restore(item.session);
		} else if (reason.userTypingDisagreed && e.shown) {
			this.fire(item.session, e, 'hidden', { reason: 'userTypingDisagreed' });
		}
	}
}
