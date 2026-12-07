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
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { InlineCompletion, InlineCompletionContext, InlineCompletionEndOfLifeReason, InlineCompletionEndOfLifeReasonKind, InlineCompletions, InlineCompletionsProvider } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { InlineCompletionsController } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { ChatRequestQueueKind, IChatService } from '../../common/chatService/chatService.js';
import { ChatInputSuggestionState, IChatDraftRequestService, IChatInputAnswerSurface, IChatInputSuggestion, IChatInputSuggestionEvent, IChatInputSuggestionQuestionAnswer, IChatInputSuggestionService, IChatRequestSubmission, suggestedAnswerForQuestion } from '../../common/sessionObserver/chatSessionObserver.js';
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

const HIDDEN_PLACEHOLDER = ' ';

interface IEntry {
	readonly suggestion: IChatInputSuggestion;
	shown: boolean;
	accepted?: true;
	dismissed?: boolean;
}

interface ISuggestionItem extends InlineCompletion {
	readonly entry: IEntry;
	readonly session: URI;
	readonly answerRequestId?: string;
}

interface ISuggestionList extends InlineCompletions<ISuggestionItem> {
	readonly items: readonly ISuggestionItem[];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trimStart().toLowerCase();

function suggestionText(s: IChatInputSuggestion): string {
	if (s.text) {
		return s.text;
	}
	const a = s.answer;
	const line = (q: { readonly selectedOptions?: readonly string[]; readonly freeform?: string }) => [q.selectedOptions?.join(', '), q.freeform].filter(Boolean).join(' — ');
	return a ? (a.questions ? a.questions.map(line).filter(Boolean).join('\n') : line(a)) : '';
}

/** Whether the composer still starts from the suggestion the user took: a prefix of it, or its first word. */
function startsFrom(text: string, suggestion: string): boolean {
	const [typed, suggested] = [norm(text), norm(suggestion)];
	return !!typed.trim() && (suggested.startsWith(typed) || typed.split(' ')[0] === suggested.split(' ')[0]);
}

function answerUsesSuggestion(e: IEntry, selected: readonly string[], words: string, questions?: readonly { readonly selected: readonly string[]; readonly words: string }[]): boolean {
	const uses = (q: IChatInputSuggestionQuestionAnswer | undefined, picked: readonly string[], typed: string) =>
		!!q?.selectedOptions?.some(p => picked.some(s => s === p || s.startsWith(`${p} - `))) || (!!q?.freeform?.trim() && typed.includes(q.freeform.trim()));
	const suggested = e.suggestion.answer;
	// Several questions are compared one by one: a pick or words one suggestion gives another question aren't its.
	return !!e.accepted || (suggested?.questions && questions
		? suggested.questions.some((q, i) => !!questions[i] && uses(q, questions[i].selected, questions[i].words))
		: [suggested, ...suggested?.questions ?? []].some(q => uses(q, selected, words)));
}

type AnswerKind = 'answer' | 'planDecision';

interface IAnswerSurface {
	readonly kind: AnswerKind;
	readonly requestId: string | undefined;
	shown?: IEntry;
}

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
		@IChatDraftRequestService private readonly drafts: IChatDraftRequestService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		const provider: InlineCompletionsProvider<ISuggestionList> = {
			groupId: 'chatInputSuggestion',
			onDidChangeInlineCompletions: Event.map(this._onDidChangeSuggestions.event, () => undefined),
			provideInlineCompletions: (model, position, context, token) => this.provide(model, position, context, token),
			handleItemDidShow: (_list, item) => this.onShown(item),
			handlePartialAccept: (_list, item) => this.onAccepted(item),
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
			store.add(w.inputEditor.onDidChangeModelContent(() => {
				const session = w.input.boundSessionResource;
				const taken = session && this.taken.get(session);
				if (session && taken && !startsFrom(w.inputEditor.getModel()?.getValue() ?? '', taken.text)) {
					this.taken.delete(session);
				}
			}));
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

		this._register(chatService.onDidAcceptRequest(e => {
			if (e.text === undefined) {
				return;
			}
			const session = e.chatSessionResource;
			// A draft sent from its row does not use (or consume) an unrelated composer suggestion.
			const entry = e.suggestedDraftId === undefined ? this.composerEntry(session) : undefined;
			const draft = e.suggestedDraftId === undefined ? undefined : this.drafts.dispatchingDraft(e.suggestedDraftId);
			const kind = e.queue === ChatRequestQueueKind.Steering ? 'steer' : e.queue === ChatRequestQueueKind.Queued ? 'queue' : 'send';
			const taken = e.suggestedDraftId === undefined ? this.taken.get(session) : undefined;
			const fromSuggestion = taken && this.taken.delete(session) ? { id: taken.id } : undefined;
			this._onDidSubmitRequest.fire({
				session, text: e.text, kind,
				...(fromSuggestion ? { fromSuggestion } : {}), ...(draft ? { fromDraft: { id: draft.id } } : {}),
			});
			if (draft) {
				this.drafts.resolveDraft(draft.id, kind === 'steer' ? 'steered' : kind === 'queue' ? 'queued' : 'sent');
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
	/** The composer reply each session's user took with Tab: a send from the composer is credited to it, also after it is withdrawn. */
	private readonly taken = new ResourceMap<{ readonly id: string; readonly text: string }>();

	private composerEntry(session: URI): IEntry | undefined {
		const entry = this.entries.get(session);
		const answer = entry?.suggestion.answer;
		if (answer && (answer.questionId !== undefined || answer.reviewId !== undefined || this.answerSurfaces.has(session))) {
			return undefined;
		}
		return entry;
	}

	private entryFor(w: IChatWidget): IEntry | undefined {
		const session = w.viewModel?.sessionResource;
		const entry = session ? this.composerEntry(session) : undefined;
		return entry && !entry.dismissed ? entry : undefined;
	}

	private fits(w: IChatWidget): boolean {
		const entry = this.entryFor(w);
		if (!entry || !w.visible) {
			return false;
		}
		const current = w.inputEditor.getModel()?.getValue() ?? '';
		return !current.trim() || norm(suggestionText(entry.suggestion)).startsWith(norm(current));
	}

	private showIn(w: IChatWidget): void {
		if (!this.entryFor(w) || !w.visible) {
			return;
		}
		w.inputEditor.updateOptions({ inlineSuggest: { enabled: true, keepOnBlur: true } });
		InlineCompletionsController.get(w.inputEditor)?.model.get()?.trigger();
	}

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

	private widgetsOf(session: URI): IChatWidget[] {
		return this.chatWidgetService.getAllWidgets().filter(w => isEqual(w.viewModel?.sessionResource, session));
	}

	private clearShown(session: URI): void {
		this.widgetsOf(session).forEach(w => InlineCompletionsController.get(w.inputEditor)?.model.get()?.stop());
	}

	private restore(session: URI): void {
		this.widgetsOf(session).forEach(w => this.restoreWidget(w));
	}

	private restoreWidget(w: IChatWidget): void {
		const enabled = this.configurationService.getValue<boolean>(chatInputInlineCompletionsSetting) === true;
		w.inputEditor.updateOptions({ inlineSuggest: { enabled, keepOnBlur: false } });
		this.setPlaceholderHidden(w, false);
	}

	private readonly hiddenPlaceholders = new WeakMap<IChatWidget, string>();

	/**
	 * While a suggestion shows as ghost text in a session's inputs, their placeholder (it would trail
	 * the ghost text) gives way: an editor placeholder of one space renders nothing, and the chat
	 * input's own placeholder decoration yields to any editor placeholder, as it does to dictation's.
	 */
	private markShown(session: URI, shown: boolean): void {
		this.widgetsOf(session).forEach(w => this.setPlaceholderHidden(w, shown));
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

	private widgetFor(model: ITextModel): IChatWidget | undefined {
		return this.chatWidgetService.getAllWidgets().find(w => w.inputEditor.getModel() === model);
	}

	setSuggestion(session: URI, suggestion: IChatInputSuggestion | undefined): void {
		if (suggestion) {
			this.entries.set(session, { suggestion, shown: false });
		} else {
			this.entries.delete(session);
		}
		this.clearShown(session);
		this._onDidChangeSuggestions.fire(session);
		if (!this.composerEntry(session)) {
			this.restore(session);
			return;
		}
		this.widgetsOf(session).forEach(w => this.showIn(w));
	}

	getSuggestion(session: URI): IChatInputSuggestion | undefined {
		return this.entries.get(session)?.suggestion;
	}

	getTakenSuggestion(session: URI): string | undefined {
		return this.taken.get(session)?.id;
	}

	private readonly answerSurfaces = new ResourceMap<Set<IAnswerSurface>>();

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

	/** The surface's suggestion: the one on offer, or else the last it showed, which stays until it is submitted. */
	private surfaceEntry(session: URI, surface: IAnswerSurface): IEntry | undefined {
		return this.answerEntry(session, surface.kind, surface.requestId) ?? (surface.shown?.dismissed ? undefined : surface.shown);
	}

	claimAnswerSurface(session: URI, kind: AnswerKind, requestId: string | undefined): IChatInputAnswerSurface {
		const target: IAnswerSurface = { kind, requestId };
		const wasInComposer = this.composerEntry(session)?.suggestion.answer;
		const active = getOrSet(this.answerSurfaces, session, new Set<typeof target>());
		active.add(target);
		if (wasInComposer) {
			this.clearShown(session);
			this.restore(session);
		}
		const entryForSurface = () => active.has(target) ? this.surfaceEntry(session, target) : undefined;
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
					this.widgetsOf(session).forEach(w => this.showIn(w));
				}
			}
		};
		return {
			get answer() { return entryForSurface()?.suggestion.answer; },
			onDidChangeAnswer,
			reportInteraction: state => {
				const entry = entryForSurface();
				if (entry) {
					target.shown = entry;
					this.reportAnswerInteraction(session, entry, state);
				}
			},
			submit: (selected, words, questions) => {
				if (!active.has(target)) {
					return;
				}
				const entry = entryForSurface();
				const used = entry && answerUsesSuggestion(entry, selected, words, questions) ? entry : undefined;
				dispose();
				this._onDidSubmitRequest.fire({
					session, requestId, text: [selected.join(', '), words].filter(Boolean).join(' — '), kind,
					...(used ? { fromSuggestion: { id: used.suggestion.id } } : {}),
				});
				if (entry && this.entries.get(session) === entry) {
					this.entries.delete(session);
					this._onDidChangeSuggestions.fire(session);
				}
			},
			dispose,
		};
	}

	private reportAnswerInteraction(session: URI, e: IEntry, state: 'shown' | 'accepted'): void {
		if (state === 'shown') {
			if (!e.shown) {
				e.shown = true;
				this.fire(session, e, 'shown');
			}
			return;
		}
		e.accepted = true;
		this.fire(session, e, 'accepted');
	}

	private fire(session: URI, e: IEntry, state: ChatInputSuggestionState): void {
		this._onDidChangeSuggestionState.fire({ id: e.suggestion.id, session, state });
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
		if (current.trim() && !norm(text).startsWith(norm(current))) {
			return undefined;
		}
		const insertText = current && text.toLowerCase().startsWith(current.toLowerCase()) ? current + text.slice(current.length) : text;
		const item: ISuggestionItem = {
			insertText,
			range: new Range(1, 1, end.lineNumber, end.column),
			entry,
			session,
			...(question ? { answerRequestId: question.requestId } : {}),
		};
		return { items: [item], enableForwardStability: true };
	}

	private answerBox(session: URI, requestId: string): IAnswerSurface | undefined {
		return [...this.answerSurfaces.get(session) ?? []].find(s => s.kind === 'answer' && s.requestId === requestId);
	}

	private answerBoxEntry(session: URI, requestId: string): IEntry | undefined {
		const surface = this.answerBox(session, requestId);
		return surface && this.surfaceEntry(session, surface);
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
		const surface = item.answerRequestId ? this.answerBox(item.session, item.answerRequestId) : undefined;
		if (surface) {
			surface.shown = e;
		} else if (!item.answerRequestId) {
			this.markShown(item.session, true);
		}
		if (!e.shown) {
			e.shown = true;
			this.fire(item.session, e, 'shown');
		}
	}

	private onAccepted(item: ISuggestionItem): void {
		const e = this.currentEntry(item);
		if (e) {
			e.accepted = true;
			if (!item.answerRequestId) {
				this.taken.set(item.session, { id: e.suggestion.id, text: suggestionText(e.suggestion) });
			}
			this.fire(item.session, e, 'accepted');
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
			this.onAccepted(item);
		} else if (reason.kind === InlineCompletionEndOfLifeReasonKind.Rejected) {
			e.dismissed = true;
			this.fire(item.session, e, 'rejected');
			if (item.answerRequestId) {
				this._onDidChangeSuggestions.fire(item.session);
			}
			this.restore(item.session);
		}
	}
}
