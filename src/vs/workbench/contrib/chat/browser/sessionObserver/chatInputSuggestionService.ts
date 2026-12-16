/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { getOrSet, ResourceMap, ResourceSet } from '../../../../../base/common/map.js';
import { autorun } from '../../../../../base/common/observable.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { InlineCompletion, InlineCompletionContext, InlineCompletionEndOfLifeReason, InlineCompletionEndOfLifeReasonKind, InlineCompletions, InlineCompletionsProvider } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { InlineCompletionsController } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { ChatRequestQueueKind, IChatService } from '../../common/chatService/chatService.js';
import { ChatInputSuggestionState, IChatInputAnswerSurface, IChatInputSuggestion, IChatInputSuggestionEvent, IChatInputSuggestionQuestionAnswer, IChatInputSuggestionService, IChatRequestSubmission, IChatSuggestedOption, IChatSuggestedRequestService, NextActionPredictionEnabledSettingId, suggestedAnswerForQuestion, suggestedOptionLabels } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidget, IChatWidgetService } from '../chat.js';
import { CHAT_QUESTION_ANSWER_SCHEME } from '../widget/chatContentParts/chatQuestionAnswerEditor.js';
import { chatInputInlineCompletionsSetting } from '../widget/input/editor/chatInputInlineSuggestions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { InlineCompletionContextKeys } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionContextKeys.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

/** Whether Esc is hiding a chat input's suggestion. Another editor showing its own suggestion rejects it too, but only Esc is the user dismissing it. */
let escaping = false;

// Esc hides a suggestion in a chat input as it does in any editor. The editor's own rule needs
// `editorTextFocus`, which a chat input (a simple widget) never sets, so there Esc did nothing.
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: 'workbench.action.chat.hideInputSuggestion',
	weight: KeybindingWeight.EditorContrib + 90,
	primary: KeyCode.Escape,
	when: ContextKeyExpr.and(ChatContextKeys.inChatInput, ContextKeyExpr.or(InlineCompletionContextKeys.inlineSuggestionVisible, InlineCompletionContextKeys.inlineEditVisible)),
	handler: accessor => {
		escaping = true;
		try {
			InlineCompletionsController.getInFocusedEditorOrParent(accessor)?.model.get()?.stop('explicitCancel');
		} finally {
			escaping = false;
		}
	},
});

/** Words of a suggestion the user took into an answer, and the question of the carousel they answer. */
interface ITakenWords {
	readonly words: string;
	readonly question?: number;
}

interface IEntry {
	readonly suggestion: IChatInputSuggestion;
	shown: boolean;
	accepted?: true;
	/** By question of the carousel, or `undefined` for a single answer, the suggestion's words the user took into it: `undefined` once forgotten. */
	readonly takes: Map<number | undefined, { readonly words: string; held?: boolean } | undefined>;
	dismissed?: boolean;
}

interface ISuggestionItem extends InlineCompletion {
	readonly entry: IEntry;
	readonly session: URI;
	readonly answerRequestId?: string;
	readonly answerWords?: ITakenWords;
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

/** The suggestion completing what the user typed: their words, then the suggestion's from where those words end in it. */
function completion(current: string, text: string): string {
	// An input on Windows breaks its lines with \r\n where the suggestion has \n.
	const lines = current.replace(/\r\n/g, '\n');
	// Typed exactly as the suggestion goes on, spaces and indents included, it goes on where the typing ends.
	if (current.trim() && text.startsWith(lines)) {
		return current + text.slice(lines.length);
	}
	if (current.trim()) {
		const typed = norm(current);
		for (let end = 0; end <= text.length; end++) {
			if (norm(text.slice(0, end)) === typed) {
				// Spaces and line breaks the typing ends in, matching the suggestion's there, are not repeated.
				const start = text.slice(0, end).trimEnd().length;
				const run = lines.slice(lines.trimEnd().length);
				return current + text.slice(text.startsWith(run, start) ? start + run.length : end);
			}
		}
	}
	return text;
}

/** Whether the composer still starts from the suggestion the user took: a prefix of it, or its first word. */
function startsFrom(text: string, suggestion: string): boolean {
	const [typed, suggested] = [norm(text), norm(suggestion)];
	return !!typed.trim() && (suggested.startsWith(typed) || typed.split(' ')[0] === suggested.split(' ')[0]);
}

/** Whether a sent text is exactly a suggestion's, as the runtime compares them: case and all, with whitespace collapsed. */
function sameText(text: string, suggestion: string): boolean {
	const collapse = (s: string) => s.trim().replace(/\s+/g, ' ');
	return collapse(text) === collapse(suggestion);
}

/** How an answer uses the suggestion: through what the user took or picked, or as exactly its words, untaken. */
function answerUsesSuggestion(e: IEntry, selected: readonly string[], words: string, questions?: readonly { readonly selected: readonly string[]; readonly words: string; readonly options?: readonly IChatSuggestedOption[] }[]): 'accepted' | 'identical' | undefined {
	type Uses = (q: IChatInputSuggestionQuestionAnswer | undefined, picked: readonly string[], typed: string, options?: readonly IChatSuggestedOption[]) => boolean;
	const picks: Uses = (q, picked, _typed, options = picked.map(label => ({ label }))) => suggestedOptionLabels(q?.selectedOptions, options).some(l => picked.includes(l));
	const sameWords: Uses = (q, _picked, typed) => !!q?.freeform?.trim() && sameText(typed, q.freeform);
	const suggested = e.suggestion.answer;
	// Taken words count only while an answer starts from them, as a send does from a reply taken in the composer, and a
	// rejection with words taken as suggested only without feedback of the user's own.
	const answered = (question: number | undefined) => question !== undefined && questions ? questions[question]?.words ?? '' : words;
	const kept = !!e.accepted && (e.takes.size ? [...e.takes].some(([question, taken]) => !!taken && startsFrom(answered(question), taken.words)) : !(suggested?.decision === 'reject' && suggested.freeform?.trim() && words.trim()));
	// Several questions are compared one by one: a pick or words one suggestion gives another question aren't its.
	const any = (uses: Uses) => suggested?.questions && questions
		? suggested.questions.some((q, i) => !!questions[i] && uses(q, questions[i].selected, questions[i].words, questions[i].options))
		: [suggested, ...suggested?.questions ?? []].some(q => uses(q, selected, words, questions?.length === 1 ? questions[0].options : undefined));
	return (kept || any(picks)) ? 'accepted' : any(sameWords) ? 'identical' : undefined;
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
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatSuggestedRequestService suggestedRequests: IChatSuggestedRequestService,
	) {
		super();
		const provider: InlineCompletionsProvider<InlineCompletions<ISuggestionItem>> = {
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
				const text = w.inputEditor.getModel()?.getValue() ?? '';
				const taken = session && this.taken.get(session);
				if (session && taken && !startsFrom(text, taken.text)) {
					this.taken.delete(session);
				}
				// A steer taken to edit, too, stops counting as sent once the input no longer starts from its words: no dismissal.
				const steer = session && suggestedRequests.editingSuggestedRequest(session, w.input.inputUri);
				if (steer && !startsFrom(text, steer.text)) {
					suggestedRequests.resolveSuggestedRequest(steer.id, 'expired', { reason: 'cleared' });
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
			// Only what the user sends from a composer uses (and consumes) its suggestion: not a suggested request sent from its row.
			if (e.text === undefined || !e.fromInput) {
				return;
			}
			const session = e.chatSessionResource;
			const text = e.text;
			const entry = this.composerEntry(session);
			const kind = e.queue === ChatRequestQueueKind.Steering ? 'steer' : e.queue === ChatRequestQueueKind.Queued ? 'queue' : 'send';
			const taken = this.taken.get(session);
			// A reply the user didn't take goes with the message only when the message is exactly its words.
			const identical = this.getIdenticalSuggestion(session, text);
			const fromSuggestion: IChatRequestSubmission['fromSuggestion'] = taken && this.taken.delete(session) ? { id: taken.id }
				: identical !== undefined ? { id: identical, identical: true } : undefined;
			this._onDidSubmitRequest.fire({ session, text, kind, ...(fromSuggestion ? { fromSuggestion } : {}) });
			if (entry && this.entries.get(session) === entry) {
				this.entries.delete(session);
				this.clearShown(session);
				this._onDidChangeSuggestions.fire(session);
				this.restore(session);
			}
		}));

		// Turned off, Next Action Prediction offers nothing more, not even what an open question or review showed.
		this._register(configurationService.onDidChangeConfiguration(e => {
			if ((e.affectsConfiguration(NextActionPredictionEnabledSettingId) || e.affectsConfiguration(ChatAIDisabledSettingId))
				&& (configurationService.getValue(NextActionPredictionEnabledSettingId) !== true || configurationService.getValue(ChatAIDisabledSettingId) === true)) {
				for (const session of new ResourceSet([...this.entries.keys(), ...this.answerSurfaces.keys()])) {
					this.answerSurfaces.get(session)?.forEach(surface => surface.shown = undefined);
					this.setSuggestion(session, undefined);
				}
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
	}

	setSuggestion(session: URI, suggestion: IChatInputSuggestion | undefined): void {
		if (suggestion) {
			this.entries.set(session, { suggestion, shown: false, takes: new Map(), ...(suggestion.taken ? { accepted: true } : {}) });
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

	getIdenticalSuggestion(session: URI, text: string): string | undefined {
		const entry = this.composerEntry(session);
		return entry && !entry.dismissed && sameText(text, suggestionText(entry.suggestion)) ? entry.suggestion.id : undefined;
	}

	showRequested(session: URI, id: string): boolean {
		const entry = this.composerEntry(session);
		if (entry?.suggestion.id !== id || entry.dismissed) {
			return false;
		}
		if (entry.accepted) {
			delete entry.accepted;
			this.clearShown(session);
			this._onDidChangeSuggestions.fire(session);
			this.widgetsOf(session).forEach(w => this.showIn(w));
		}
		return this.widgetsOf(session).some(w => this.fits(w));
	}

	private readonly answerSurfaces = new ResourceMap<Set<IAnswerSurface>>();
	/** The carousel question each answer box answers, as its carousel bound it to its surface. */
	private readonly answerBoxes = new WeakMap<ITextModel, { readonly session: URI; readonly requestId: string; readonly index: number; readonly count: number }>();
	private readonly focusedAnswers = new ResourceMap<{ readonly requestId: string; readonly question: number }>();
	private readonly _onDidChangeFocusedAnswer = this._register(new Emitter<URI>());
	readonly onDidChangeFocusedAnswer = this._onDidChangeFocusedAnswer.event;

	getFocusedAnswer(session: URI): { readonly requestId: string; readonly question: number } | undefined {
		return this.focusedAnswers.get(session);
	}

	private setFocusedAnswer(session: URI, requestId: string | undefined, question: number | undefined): void {
		const current = this.focusedAnswers.get(session);
		if (requestId === undefined || question === undefined) {
			if (!current || (requestId !== undefined && current.requestId !== requestId)) {
				return;
			}
			this.focusedAnswers.delete(session);
		} else if (current?.requestId === requestId && current.question === question) {
			return;
		} else {
			this.focusedAnswers.set(session, { requestId, question });
		}
		this._onDidChangeFocusedAnswer.fire(session);
	}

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

	hasAnswerSurface(session: URI): boolean {
		return this.answerSurfaces.has(session);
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
			this.setFocusedAnswer(session, requestId ?? '', undefined);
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
			reportInteraction: (state, words) => {
				const entry = entryForSurface();
				if (entry) {
					target.shown = entry;
					if (words !== undefined) {
						entry.takes.set(undefined, { words });
					}
					this.reportInteraction(session, entry, state);
				}
			},
			submit: (selected, words, questions, asSuggested) => {
				if (!active.has(target)) {
					return;
				}
				const entry = entryForSurface();
				const used = entry && (answerUsesSuggestion(entry, selected, words, questions) ?? (asSuggested ? 'identical' : undefined));
				dispose();
				this._onDidSubmitRequest.fire({
					session, requestId, text: [selected.join(', '), words].filter(Boolean).join(' — '), kind,
					...(entry && used ? { fromSuggestion: { id: entry.suggestion.id, ...(used === 'identical' ? { identical: true } : {}) } } : {}),
				});
				if (entry && this.entries.get(session) === entry) {
					this.entries.delete(session);
					this._onDidChangeSuggestions.fire(session);
				}
			},
			bindAnswerBox: (model, index, count) => {
				if (kind !== 'answer' || requestId === undefined) {
					return Disposable.None;
				}
				const box = { session, requestId, index, count };
				this.answerBoxes.set(model, box);
				const listener = model.onDidChangeContent(() => this.holdTake(entryForSurface(), index, model.getValue()));
				return toDisposable(() => {
					listener.dispose();
					if (this.answerBoxes.get(model) === box) {
						this.answerBoxes.delete(model);
					}
				});
			},
			noteWords: (words, index) => this.holdTake(entryForSurface(), index, words),
			focusAnswer: (index, focused = true) => {
				if (requestId !== undefined && active.has(target) && (focused || this.focusedAnswers.get(session)?.question === index)) {
					this.setFocusedAnswer(session, requestId, focused ? index : undefined);
				}
			},
			dispose,
		};
	}

	/** Keeps a take while its answer starts from its words, as the composer keeps a taken reply, and forgets it for good once it doesn't. */
	private holdTake(entry: IEntry | undefined, question: number | undefined, text: string): void {
		const take = entry?.takes.get(question);
		if (take && startsFrom(text, take.words)) {
			take.held = true;
		} else if (take?.held) {
			entry?.takes.set(question, undefined);
		}
	}

	/** A suggestion is reported shown once, and accepted each time the user takes it. */
	private reportInteraction(session: URI, e: IEntry, state: 'shown' | 'accepted'): void {
		if (state === 'accepted' || !e.shown) {
			e[state] = true;
			this.fire(session, e, state);
		}
	}

	private fire(session: URI, e: IEntry, state: ChatInputSuggestionState): void {
		this._onDidChangeSuggestionState.fire({ id: e.suggestion.id, session, state });
	}

	private provide(model: ITextModel, position: Position, _context: InlineCompletionContext, _token: CancellationToken): InlineCompletions<ISuggestionItem> | undefined {
		const question = model.uri.scheme === CHAT_QUESTION_ANSWER_SCHEME ? this.answerBoxes.get(model) : undefined;
		let session: URI | undefined;
		let text: string | undefined;
		let entry: IEntry | undefined;
		if (model.uri.scheme === CHAT_QUESTION_ANSWER_SCHEME) {
			if (!question) {
				return undefined;
			}
			session = question.session;
			entry = this.answerBoxEntry(session, question.requestId);
			text = suggestedAnswerForQuestion(entry?.suggestion.answer, question.index, question.count)?.freeform;
		} else {
			const widget = this.chatWidgetService.getAllWidgets().find(w => w.inputEditor.getModel() === model);
			session = widget?.viewModel?.sessionResource;
			// A session with no turn yet (a new-session composer) has nothing to reply to.
			if (!session || !widget?.viewModel?.model.hasRequests) {
				return undefined;
			}
			entry = this.composerEntry(session);
			text = entry && suggestionText(entry.suggestion);
		}
		const current = model.getValue();
		// A reply the user took and then cleared isn't offered again, as one they dismissed isn't.
		if (!entry || entry.dismissed || !text || (!question && entry.accepted && !current.trim())) {
			return undefined;
		}
		const end = model.getFullModelRange().getEndPosition();
		if (!position.equals(end)) {
			return undefined;
		}
		if (current.trim() && !norm(text).startsWith(norm(current))) {
			return undefined;
		}
		const item: ISuggestionItem = {
			insertText: completion(current, text),
			range: new Range(1, 1, end.lineNumber, end.column),
			entry,
			session,
			...(question ? { answerRequestId: question.requestId, answerWords: { words: text, question: question.index } } : {}),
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
		}
		this.reportInteraction(item.session, e, 'shown');
	}

	private onAccepted(item: ISuggestionItem): void {
		const e = this.currentEntry(item);
		if (e) {
			if (!item.answerRequestId) {
				this.taken.set(item.session, { id: e.suggestion.id, text: suggestionText(e.suggestion) });
			} else if (item.answerWords) {
				e.takes.set(item.answerWords.question, { words: item.answerWords.words });
			}
			this.reportInteraction(item.session, e, 'accepted');
		}
	}

	private onEnd(item: ISuggestionItem, reason: InlineCompletionEndOfLifeReason<ISuggestionItem>): void {
		const e = this.currentEntry(item);
		if (!e) {
			return;
		}
		if (reason.kind === InlineCompletionEndOfLifeReasonKind.Accepted) {
			this.onAccepted(item);
		} else if (reason.kind === InlineCompletionEndOfLifeReasonKind.Rejected && escaping) {
			e.dismissed = true;
			this.fire(item.session, e, 'rejected');
			if (item.answerRequestId) {
				this._onDidChangeSuggestions.fire(item.session);
			}
			this.restore(item.session);
		}
	}
}
