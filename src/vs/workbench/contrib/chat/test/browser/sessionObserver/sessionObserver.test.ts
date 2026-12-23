/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ChatSuggestedRequestService } from '../../../browser/sessionObserver/chatSuggestedRequestService.js';
import { IChatSuggestedRequestResolution, IChatInputAnswerSurface, IChatSuggestedOption, IChatInputSuggestionEvent, IChatInputSuggestionService, IChatRequestSubmission, NextActionPredictionEnabledSettingId, NextActionPredictionSuggestCommandId, NextActionPredictionSuggestOnRequestSettingId } from '../../../common/sessionObserver/chatSessionObserver.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { CoreNavigationCommands } from '../../../../../../editor/browser/coreCommands.js';
import { InlineCompletionEndOfLifeReasonKind, InlineCompletionTriggerKind } from '../../../../../../editor/common/languages.js';
import { LanguageFeaturesService } from '../../../../../../editor/common/services/languageFeaturesService.js';
import { ILanguageFeaturesService } from '../../../../../../editor/common/services/languageFeatures.js';
import { EditorOption, IEditorOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { MockInlineCompletionsProvider, withAsyncTestCodeEditorAndInlineCompletionsModel } from '../../../../../../editor/contrib/inlineCompletions/test/browser/utils.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { ChatInputSuggestionService, ChatInputSuggestionTakeContrib } from '../../../browser/sessionObserver/chatInputSuggestionService.js';
import { toInputSuggestion } from '../../../browser/agentSessions/agentHost/agentHostNextActionPrediction.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { ChatRequestQueueKind, IChatRequestAcceptedEvent, IChatService } from '../../../common/chatService/chatService.js';
import { CHAT_QUESTION_ANSWER_SCHEME } from '../../../browser/widget/chatContentParts/chatQuestionAnswerEditor.js';
import { ChatSessionAttentionService } from '../../../browser/sessionObserver/chatSessionAttentionService.js';
import { ChatNotificationKind, getChatNotificationDedupeKey } from '../../../common/chatNotification.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { ChatAgentLocation, ChatConfiguration } from '../../../common/constants.js';
import { ChatSessionObserver } from '../../../browser/sessionObserver/chatSessionObserver.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import type { IChatChangeEvent, IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';
import { timeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { AgentHostConfigurationSyncTarget, resolveAgentHostConfigurationSyncPatch } from '../../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import '../../../browser/sessionObserver/sessionObserver.contribution.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { Extensions as ConfigurationExtensions, getConfigurationExperimentName, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { KeybindingsRegistry } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IMenuItem, isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { IContext } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';

suite('chatSessionObserver', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function observerWidget(session: URI, focused = false, documentFocused = () => true) {
		const shown = store.add(new Emitter<void>());
		const hidden = store.add(new Emitter<void>());
		const widget = {
			location: ChatAgentLocation.Chat, visible: true, domNode: { isConnected: true, ownerDocument: { hasFocus: documentFocused } }, viewModel: { sessionResource: session },
			onDidChangeViewModel: Event.None, onDidShow: shown.event, onDidHide: hidden.event,
			inputEditor: { hasTextFocus: () => focused, onDidFocusEditorText: Event.None, onDidBlurEditorText: Event.None },
		};
		return { widget: widget as unknown as IChatWidget, hide: () => { widget.visible = false; hidden.fire(); } };
	}

	function observer(widgets: IChatWidget[], lastFocused: IChatWidget, onDidChangeActiveWindow: Event<number> = Event.None) {
		const widgetService = upcastPartial<IChatWidgetService>({
			getAllWidgets: () => widgets, get lastFocusedWidget() { return lastFocused; },
			onDidAddWidget: Event.None, onDidRemoveWidget: Event.None, onDidChangeFocusedWidget: Event.None, onDidChangeFocusedSession: Event.None,
		});
		return store.add(new ChatSessionObserver(widgetService, upcastPartial<IHostService>({ hasFocus: true, onDidChangeFocus: Event.None, onDidChangeActiveWindow })));
	}

	test('presence: a chat in another window than the one with focus is not focused', () => {
		const session = URI.parse('copilotcli:/s1');
		let auxiliaryFocused = true;
		const { widget } = observerWidget(session, true, () => auxiliaryFocused);
		const activeWindow = store.add(new Emitter<number>());
		const service = observer([widget], widget, activeWindow.event);
		const before = service.activeSessions.map(a => [a.windowFocused, a.inputFocused]);
		// Focus moves from the chat's auxiliary window to the main window: the app keeps focus.
		auxiliaryFocused = false;
		activeWindow.fire(1);
		assert.deepStrictEqual({ before, after: service.activeSessions.map(a => [a.windowFocused, a.inputFocused]) }, { before: [[true, true]], after: [[false, false]] });
	});

	test('presence: a chat that is hidden is no longer visible or focused', () => {
		const session = URI.parse('copilotcli:/s1');
		const { widget, hide } = observerWidget(session, true);
		const service = observer([widget], widget);
		const before = service.activeSessions.map(a => [a.windowFocused, a.inputFocused]);
		hide();
		assert.deepStrictEqual({ before, after: service.activeSessions }, { before: [[true, true]], after: [] });
	});

	test('presence: each chat is watched once, from when it is added until it is removed, and an unchanged presence fires nothing', () => {
		const session = URI.parse('copilotcli:/s1');
		const shown = observerWidget(session, true);
		const listeners: string[] = [];
		const watched = (name: string) => (listener: () => void) => { listeners.push(`+${name}`); const off = shown.widget.onDidHide(listener); return { dispose: () => { listeners.push(`-${name}`); off.dispose(); } }; };
		Object.assign(shown.widget, { onDidChangeViewModel: watched('viewModel') });
		const added = store.add(new Emitter<IChatWidget>());
		const removed = store.add(new Emitter<IChatWidget>());
		const focusedWidget = store.add(new Emitter<IChatWidget | undefined>());
		const widgets: IChatWidget[] = [];
		const service = store.add(new ChatSessionObserver(upcastPartial<IChatWidgetService>({
			getAllWidgets: () => widgets, get lastFocusedWidget() { return shown.widget; },
			onDidAddWidget: added.event, onDidRemoveWidget: removed.event, onDidChangeFocusedWidget: focusedWidget.event, onDidChangeFocusedSession: Event.None,
		}), upcastPartial<IHostService>({ hasFocus: true, onDidChangeFocus: Event.None, onDidChangeActiveWindow: Event.None })));
		const changes: number[] = [];
		store.add(service.onDidChangeActiveSessions(active => changes.push(active.length)));
		widgets.push(shown.widget);
		added.fire(shown.widget);
		focusedWidget.fire(shown.widget);
		focusedWidget.fire(shown.widget);
		removed.fire(shown.widget);
		assert.deepStrictEqual({ listeners, changes }, { listeners: ['+viewModel', '-viewModel'], changes: [1, 0] });
	});

	test('presence: a session shown in two chats is focused when the second one is', () => {
		const session = URI.parse('copilotcli:/s1');
		const first = observerWidget(session).widget;
		const second = observerWidget(session, true).widget;
		const service = observer([first, second], second);
		assert.deepStrictEqual(service.activeSessions, [{ resource: session, windowFocused: true, inputFocused: true }]);
	});

	test('drafts: one per session, edit then send resolves with the edit', () => {
		const drafts = store.add(new ChatSuggestedRequestService());
		const resolved: IChatSuggestedRequestResolution[] = [];
		store.add(drafts.onDidResolveSuggestedRequest(r => resolved.push(r)));
		const session = URI.parse('copilotcli:/s1');
		drafts.setSuggestedRequest({ id: 'd1', session, text: 'Stop retrying the same test', label: 'Suggested', createdAt: 1 });
		drafts.setSuggestedRequest({ id: 'd2', session, text: 'Run the full suite', label: 'Suggested', createdAt: 2 });
		assert.deepStrictEqual(drafts.getSuggestedRequests(session).map(d => d.id), ['d2']);
		assert.deepStrictEqual(resolved.map(r => [r.draft.id, r.outcome]), [['d1', 'expired']]);

		drafts.takeForEditing('d2');
		assert.strictEqual(drafts.getSuggestedRequests(session).length, 0);
		// A newer take replaces the one the session was editing.
		drafts.setSuggestedRequest({ id: 'd3', session, text: 'Run only the parser tests', label: 'Suggested', createdAt: 3 });
		drafts.takeForEditing('d3');
		assert.deepStrictEqual([drafts.editingSuggestedRequest(session)?.id, resolved.at(-1)?.draft.id, resolved.at(-1)?.outcome], ['d3', 'd2', 'expired']);
		drafts.resolveSuggestedRequest('d3', 'steered');
		assert.deepStrictEqual(resolved.at(-1), { draft: resolved.at(-1)!.draft, outcome: 'steered' });
		assert.strictEqual(drafts.editingSuggestedRequest(session), undefined);
	});

	test('drafts: a draft an input holds to edit never shows again as a row beside it', () => {
		const drafts = store.add(new ChatSuggestedRequestService());
		const session = URI.parse('copilotcli:/s1');
		const draft = { id: 'd1', session, text: 'Stop retrying the same test', label: 'Suggested', createdAt: 1 };
		drafts.setSuggestedRequest(draft);
		drafts.takeForEditing('d1');
		drafts.setSuggestedRequest({ ...draft, createdAt: 2 });
		assert.deepStrictEqual([drafts.getSuggestedRequests(session), drafts.editingSuggestedRequest(session)?.id], [[], 'd1']);
	});

	test('input suggestions: ghost text on an empty input or a prefix, and a submission tied to the accept', async () => {
		const session = URI.parse('copilotcli:/s1');
		const model = store.add(createTextModel('', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/input-1' })));
		const options: unknown[] = [];
		const widget = {
			viewModel: { sessionResource: session, model: { hasRequests: true } }, visible: true, onDidShow: Event.None, onDidChangeViewModel: Event.None, getInput: () => model.getValue(),
			inputEditor: { getModel: () => model, hasTextFocus: () => false, onDidFocusEditorText: Event.None, onDidChangeModelContent: Event.None, updateOptions: (o: unknown) => options.push(o), getOption: () => '', getContribution: () => undefined },
		} as unknown as IChatWidget;
		const widgets = { getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None } as unknown as IChatWidgetService;
		const accepted = store.add(new Emitter<IChatRequestAcceptedEvent>());
		const chatService = { onDidAcceptRequest: accepted.event } as unknown as IChatService;
		const features = new LanguageFeaturesService();
		const service = store.add(new ChatInputSuggestionService(features, widgets, chatService, new TestConfigurationService(), store.add(new ChatSuggestedRequestService())));
		const states: IChatInputSuggestionEvent[] = [];
		const submissions: IChatRequestSubmission[] = [];
		store.add(service.onDidChangeSuggestionState(e => states.push(e)));
		store.add(service.onDidSubmitRequest(e => submissions.push(e)));

		const provider = features.inlineCompletionsProvider.all(model)[0];
		const ctx = { triggerKind: InlineCompletionTriggerKind.Automatic, selectedSuggestionInfo: undefined, includeInlineEdits: false, includeInlineCompletions: true, requestIssuedDateTime: 0, earliestShownDateTime: 0 } as never;
		const provide = async () => (await provider.provideInlineCompletions(model, model.getFullModelRange().getEndPosition(), ctx, CancellationToken.None))?.items[0];

		assert.strictEqual(await provide(), undefined);
		service.setSuggestion(session, { id: 'r1', text: 'Run the full suite, then commit.' });
		const item = await provide();
		assert.strictEqual(item?.insertText, 'Run the full suite, then commit.');
		// Shown in the visible input before it is focused, and kept there on blur.
		assert.deepStrictEqual(options.at(-1), { inlineSuggest: { enabled: true, keepOnBlur: true } });

		// A prefix of the suggestion keeps it; other text hides it (never over what the user typed).
		model.setValue('Run the');
		assert.strictEqual((await provide())?.insertText, 'Run the full suite, then commit.');
		model.setValue('Push it');
		assert.strictEqual(await provide(), undefined);

		model.setValue('');
		const shown = (await provide())!;
		provider.handleItemDidShow?.({ items: [shown] }, shown, '', undefined as never);
		provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		assert.deepStrictEqual(states.map(s => s.state), ['shown', 'accepted']);

		// A suggested request sent from its row neither uses nor consumes it, also while the composer holds the same text.
		model.setValue('Run the full suite, then commit.');
		accepted.fire({ chatSessionResource: session, isNewSession: false, text: 'Run the full suite, then commit.', queue: ChatRequestQueueKind.Queued });
		assert.deepStrictEqual([submissions, service.getSuggestion(session)?.id], [[], 'r1']);
		// The composer's own send uses it, also when what goes out isn't what the input held, as after a prompt file or an edit.
		accepted.fire({ chatSessionResource: session, isNewSession: false, text: 'Follow the release prompt: Run the full suite, then commit.', queue: ChatRequestQueueKind.Steering, fromInput: true });
		assert.deepStrictEqual(submissions.map(s => [s.kind, s.fromSuggestion?.id]), [['steer', 'r1']]);
		assert.strictEqual(service.getSuggestion(session), undefined);
	});

	test('input suggestions: Next Action Prediction\'s draft shows no toolbar on hover, while word accept and Tab still take it; another provider\'s ghost text keeps its toolbar', async () => {
		const session = URI.parse('copilotcli:/toolbar');
		const input = store.add(createTextModel('', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/input-toolbar' })));
		const other = new MockInlineCompletionsProvider();
		await withAsyncTestCodeEditorAndInlineCompletionsModel(input, { fakeClock: true, provider: other }, async ({ editor, model, instantiationService }) => {
			const widget = {
				viewModel: { sessionResource: session, model: { hasRequests: true } }, visible: true, onDidShow: Event.None, onDidChangeViewModel: Event.None,
				inputEditor: { getModel: () => input, onDidFocusEditorText: Event.None, updateOptions: (o: IEditorOptions) => editor.updateOptions(o), getContribution: () => ({ model: constObservable(model) }) },
			} as unknown as IChatWidget;
			const widgets = { getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None } as unknown as IChatWidgetService;
			const service = new ChatInputSuggestionService(instantiationService.get(ILanguageFeaturesService), widgets, { onDidAcceptRequest: Event.None } as unknown as IChatService, new TestConfigurationService(), store.add(new ChatSuggestedRequestService()));
			try {
				const states: string[] = [];
				store.add(service.onDidChangeSuggestionState(e => states.push(e.state)));
				const shown = () => [editor.getValue(), model.primaryGhostText.get()?.renderForScreenReader(editor.getValue()) ?? '', editor.getOption(EditorOption.inlineSuggest).showToolbar];

				other.setReturnValue({ insertText: 'fix the bug', range: new Range(1, 1, 1, 1) });
				model.triggerExplicitly();
				await timeout(1000);
				const ofOther = shown();
				model.stop();
				other.setReturnValue(undefined);

				service.setSuggestion(session, { id: 'r1', text: 'Run the full suite' });
				await timeout(1000);
				const ofDraft = shown();
				await model.acceptNextWord();
				const afterWord = shown();
				await model.accept(editor);
				assert.deepStrictEqual({ ofOther, ofDraft, afterWord, afterTab: editor.getValue(), states }, {
					ofOther: ['', 'fix the bug', 'onHover'],
					ofDraft: ['', 'Run the full suite', 'never'],
					afterWord: ['Run', ' the full suite', 'never'],
					afterTab: 'Run the full suite',
					states: ['accepted', 'accepted'],
				});
			} finally {
				service.dispose();
			}
		});
	});

	function suggestionHarness(session: URI, model?: Pick<IChatModel, 'onDidChange' | 'lastRequest'>) {
		const input = store.add(createTextModel('', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/input-2' })));
		const widget = {
			viewModel: { sessionResource: session, model: { hasRequests: true } }, visible: true, onDidShow: Event.None, onDidChangeViewModel: Event.None, getInput: () => input.getValue(),
			inputEditor: { getModel: () => input, hasTextFocus: () => false, onDidFocusEditorText: Event.None, onDidChangeModelContent: Event.None, updateOptions: () => { }, getContribution: () => undefined },
		} as unknown as IChatWidget;
		const widgets = { getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None } as unknown as IChatWidgetService;
		const accepted = store.add(new Emitter<IChatRequestAcceptedEvent>());
		const chatService = { onDidAcceptRequest: accepted.event, getSession: () => model } as unknown as IChatService;
		const features = new LanguageFeaturesService();
		const configuration = new TestConfigurationService();
		const drafts = store.add(new ChatSuggestedRequestService());
		const service = store.add(new ChatInputSuggestionService(features, widgets, chatService, configuration, drafts));
		const states: IChatInputSuggestionEvent[] = [];
		const submissions: IChatRequestSubmission[] = [];
		store.add(service.onDidChangeSuggestionState(e => states.push(e)));
		store.add(service.onDidSubmitRequest(e => submissions.push(e)));
		const ctx = { triggerKind: InlineCompletionTriggerKind.Automatic, selectedSuggestionInfo: undefined, includeInlineEdits: false, includeInlineCompletions: true, requestIssuedDateTime: 0, earliestShownDateTime: 0 } as never;
		const provide = async (model = input) => (await features.inlineCompletionsProvider.all(model)[0].provideInlineCompletions(model, model.getFullModelRange().getEndPosition(), ctx, CancellationToken.None))?.items[0];
		const provider = features.inlineCompletionsProvider.all(input)[0];
		/** Esc in the input that shows `item`, whose editor then ends it as rejected. */
		const escape = (item: NonNullable<Awaited<ReturnType<typeof provide>>>) => CommandsRegistry.getCommand('workbench.action.chat.hideInputSuggestion')!.handler({
			get: () => ({ getFocusedCodeEditor: () => ({ getContribution: () => ({ model: { get: () => ({ stop: () => provider.handleEndOfLifetime?.({ items: [item] }, item, { kind: InlineCompletionEndOfLifeReasonKind.Rejected }, undefined as never) }) } }) }) }),
		} as unknown as ServicesAccessor);
		/** An answer box of a carousel, bound to its surface as the carousel binds it. */
		const answerBox = (claim: IChatInputAnswerSurface, index = 0, count = 1, options?: readonly IChatSuggestedOption[]) => {
			const model = store.add(createTextModel('', null, undefined, URI.from({ scheme: CHAT_QUESTION_ANSWER_SCHEME, path: `/box-${index}`, query: session.toString() })));
			store.add(claim.bindAnswerBox(model, index, count, options));
			return model;
		};
		return { service, states, submissions, provide, provider, escape, input, accepted, answerBox, configuration, drafts, chatService };
	}

	test('answer surfaces: a shown carousel takes the answer from the input; the answer goes with the suggestion it showed', async () => {
		const session = URI.parse('agent-host-claude:/s2');
		const { service, states, submissions, provide, answerBox: bindBox } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'a1', answer: { questionId: 'q1', selectedOptions: ['vitest'], freeform: 'with coverage' } });

		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q1'));
		const answerBox = bindBox(claim);
		assert.strictEqual(await provide(), undefined);
		assert.strictEqual((await provide(answerBox))?.insertText, 'with coverage');

		claim.reportInteraction('shown');
		claim.reportInteraction('shown');
		claim.submit(['vitest'], '');
		// Whether it counts as the suggestion's is the runtime's call, not the surface's: no take was reported.
		assert.deepStrictEqual(states.map(s => s.state), ['shown']);
		assert.deepStrictEqual(submissions.map(s => [s.kind, s.text, s.fromSuggestion?.id]), [['answer', 'vitest', 'a1']]);
		assert.strictEqual(service.getSuggestion(session), undefined);

		service.setSuggestion(session, { id: 'a2', answer: { questionId: 'q2', selectedOptions: ['vitest'], freeform: 'with coverage' } });
		store.add(service.claimAnswerSurface(session, 'answer', 'q2')).submit(['mocha'], 'no coverage');
		assert.strictEqual(submissions[1].fromSuggestion, undefined, 'an answer that takes nothing of the suggestion is the user\'s own');
	});

	test('answer surfaces: an answer box offers none of the words the agent\'s recommendation hides in its question, even when asked for them', async () => {
		const session = URI.parse('agent-host-copilotcli:/agent-first-words');
		const { service, provide, answerBox } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'w', answer: { questionId: 'q1', freeform: 'jest' } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q1'));
		const box = answerBox(claim, 0, 1, [{ label: 'mocha', recommended: true }, { label: 'vitest' }]);
		assert.strictEqual(await provide(box), undefined);
	});

	test('answer surfaces: an answer box that loses focus or goes away clears the focus only while it is still its question\'s', () => {
		const session = URI.parse('agent-host-copilot:/s10');
		const { service } = suggestionHarness(session);
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q1'));
		const focused = () => service.getFocusedAnswer(session)?.question;
		claim.focusAnswer(0);
		claim.focusAnswer(1);
		// The first box goes away after the second took focus.
		claim.focusAnswer(0, false);
		const kept = focused();
		claim.focusAnswer(1, false);
		assert.deepStrictEqual([kept, focused()], [1, undefined]);
	});

	test('answer surfaces: a plan review\'s feedback box has focus as its review\'s one question', () => {
		const session = URI.parse('agent-host-copilot:/plan-focus');
		const { service } = suggestionHarness(session);
		const claim = store.add(service.claimAnswerSurface(session, 'planDecision', 'r1'));
		claim.focusAnswer(0);
		const focused = service.getFocusedAnswer(session);
		claim.focusAnswer(0, false);
		assert.deepStrictEqual([focused, service.getFocusedAnswer(session)], [{ requestId: 'r1', question: 0 }, undefined]);
	});

	test('answer surfaces: a suggestion the runtime withdraws after the surface showed it stays there until it is submitted, and goes with the answer', async () => {
		const session = URI.parse('agent-host-copilot:/s9');
		const { service, submissions, provide, provider, escape, answerBox: bindBox } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'a1', answer: { questionId: 'q1', selectedOptions: ['stderr'], freeform: 'always' } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q1'));
		let changes = 0;
		store.add(claim.onDidChangeAnswer(() => changes++));
		claim.reportInteraction('shown');
		service.setSuggestion(session, undefined);
		const answerBox = bindBox(claim);
		assert.deepStrictEqual([claim.answer?.selectedOptions, changes, (await provide(answerBox))?.insertText], [['stderr'], 0, 'always']);
		claim.submit(['stderr'], '');

		// One it never showed goes with the withdrawal; one the user dismissed is not kept.
		service.setSuggestion(session, { id: 'a2', answer: { questionId: 'q2', selectedOptions: ['stdout'] } });
		const unseen = store.add(service.claimAnswerSurface(session, 'answer', 'q2'));
		service.setSuggestion(session, undefined);
		service.setSuggestion(session, { id: 'a3', answer: { questionId: 'q3', freeform: 'stdout' } });
		const dismissed = store.add(service.claimAnswerSurface(session, 'answer', 'q3'));
		const box3 = bindBox(dismissed);
		const shown = (await provide(box3))!;
		provider.handleItemDidShow?.({ items: [shown] }, shown, '', undefined as never);
		escape(shown);
		service.setSuggestion(session, undefined);
		assert.deepStrictEqual([submissions.map(s => s.fromSuggestion?.id), unseen.answer, dismissed.answer], [['a1'], undefined, undefined]);
	});

	test('answer surfaces: turning Next Action Prediction off takes back the suggestion a question already showed', async () => {
		const session = URI.parse('agent-host-copilot:/s11');
		const { service, provide, answerBox: bindBox, configuration } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'a1', answer: { questionId: 'q1', selectedOptions: ['stderr'], freeform: 'always' } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q1'));
		let changes = 0;
		store.add(claim.onDidChangeAnswer(() => changes++));
		claim.reportInteraction('shown');
		const answerBox = bindBox(claim);
		await configuration.setUserConfiguration(NextActionPredictionEnabledSettingId, false);
		configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: key => key === NextActionPredictionEnabledSettingId, affectedKeys: new Set([NextActionPredictionEnabledSettingId]), change: { keys: [NextActionPredictionEnabledSettingId], overrides: [] }, source: ConfigurationTarget.USER });
		// The runtime withdraws it too, once the host hears of the setting.
		service.setSuggestion(session, undefined);
		assert.deepStrictEqual([claim.answer, changes, await provide(answerBox)], [undefined, 1, undefined]);
	});

	test('answer surfaces: each question\'s answer box gets its own words, and a multi-question answer goes with the suggestion taken in it', async () => {
		const session = URI.parse('agent-host-copilotcli:/s7');
		const { service, states, submissions, provide, provider, answerBox } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'm1', answer: { questionId: 'c1', questions: [{ selectedOptions: ['Weekly'] }, { freeform: 'Personal' }] } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'c1'));
		const [first, second] = [answerBox(claim, 0, 2), answerBox(claim, 1, 2)];
		assert.strictEqual(await provide(first), undefined, 'the first question is a pick, with no words');
		const shown = (await provide(second))!;
		assert.strictEqual(shown.insertText, 'Personal');
		provider.handleItemDidShow?.({ items: [shown] }, shown, '', undefined as never);
		provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		assert.deepStrictEqual(states.filter(s => s.id === 'm1').map(s => s.state), ['shown', 'accepted']);

		// One answer for a whole carousel of several questions can't say which box its words are for.
		service.setSuggestion(session, { id: 'm2', answer: { questionId: 'c1', freeform: 'Weekly; Personal' } });
		assert.strictEqual(await provide(second), undefined);

		service.setSuggestion(session, { id: 'm3', answer: { questionId: 'c1', questions: [{ selectedOptions: ['Weekly'] }, { freeform: 'Personal' }] } });
		claim.submit(['Weekly'], 'Personal');
		assert.deepStrictEqual(states.filter(s => s.state === 'accepted' && s.id === 'm3'), []);
		assert.deepStrictEqual(submissions.map(s => [s.text, s.fromSuggestion?.id]), [['Weekly — Personal', 'm1']], 'the suggestion the user took, not the newer one');

		// Each question is compared with its own suggested answer: a pick suggested for another question isn't the suggestion's.
		const yesNo = (questionId: string) => service.setSuggestion(session, { id: questionId, answer: { questionId, questions: [{ selectedOptions: ['Yes'] }, { selectedOptions: ['No'] }] } });
		yesNo('c2');
		store.add(service.claimAnswerSurface(session, 'answer', 'c2')).submit(['No', 'Yes'], '', [{ selected: ['No'], words: '' }, { selected: ['Yes'], words: '' }]);
		yesNo('c3');
		store.add(service.claimAnswerSurface(session, 'answer', 'c3')).submit(['Yes', 'Yes'], '', [{ selected: ['Yes'], words: '' }, { selected: ['Yes'], words: '' }]);
		assert.deepStrictEqual(submissions.slice(1).map(s => s.fromSuggestion?.id), [undefined, 'c3']);
	});

	test('answer surfaces: a pick goes with the suggestion only when it is the option the suggestion names', () => {
		const session = URI.parse('agent-host-copilotcli:/s10');
		const { service, submissions } = suggestionHarness(session);
		const answer = (id: string, options: string[]) => {
			service.setSuggestion(session, { id, answer: { questionId: id, selectedOptions: ['Yes'] } });
			store.add(service.claimAnswerSurface(session, 'answer', id)).submit(['Yes - but only locally'], '', [{ selected: ['Yes - but only locally'], words: '', options: options.map(label => ({ label })) }]);
		};
		answer('exact', ['Yes - but only locally', 'Yes']);
		answer('described', ['Yes - but only locally', 'No']);
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), [undefined, 'described']);
	});

	test('answer surfaces: a pick goes with the suggestion that names its option by id or value, and a yes-or-no answer with one of yes or no in any case', () => {
		const session = URI.parse('agent-host-copilotcli:/picks-by-id');
		const { service, submissions } = suggestionHarness(session);
		const yesNo = [{ id: 'true', label: 'True', value: 'true' }, { id: 'false', label: 'False', value: 'false' }];
		const languages = [{ id: 'py', label: 'Python', value: 'py' }, { id: 'go', label: 'Go', value: 'go' }];
		const answer = (id: string, pick: string, selected: string, options: typeof yesNo) => {
			service.setSuggestion(session, { id, answer: { questionId: id, selectedOptions: [pick] } });
			store.add(service.claimAnswerSurface(session, 'answer', id)).submit([selected], '', [{ selected: [selected], words: '', options }]);
		};
		answer('yes', 'Yes', 'True', yesNo);
		answer('false', 'FALSE', 'False', yesNo);
		answer('no', 'No', 'True', yesNo);
		answer('value', 'go', 'Go', languages);
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), ['yes', 'false', undefined, 'value']);
	});

	test('answer surfaces: a pick the agent\'s recommendation hides on one question of a carousel never goes with the suggestion, also while another question shows its pick', () => {
		const session = URI.parse('agent-host-copilotcli:/agent-first');
		const { service, submissions } = suggestionHarness(session);
		const runners = [{ label: 'mocha', recommended: true }, { label: 'vitest' }];
		const features = [{ label: 'Subtasks' }, { label: 'Reminders' }];
		const answer = (id: string, feature: string) => {
			service.setSuggestion(session, { id, answer: { questionId: id, questions: [{ selectedOptions: ['vitest'] }, { selectedOptions: ['Reminders'] }] } });
			const claim = store.add(service.claimAnswerSurface(session, 'answer', id));
			claim.reportInteraction('shown');
			claim.submit(['vitest', feature], '', [{ selected: ['vitest'], words: '', options: runners }, { selected: [feature], words: '', options: features }]);
		};
		answer('hidden', 'Subtasks');
		answer('shown', 'Reminders');
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), [undefined, 'shown']);
	});

	test('answer surfaces: a carousel answer goes with the suggestion whose words any question took, whatever they became', async () => {
		const session = URI.parse('agent-host-copilotcli:/s12');
		const { service, submissions, provide, provider, answerBox } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'm1', answer: { questionId: 'c1', questions: [{ freeform: 'Weekly on Mondays' }, { freeform: 'Personal' }] } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'c1'));
		for (const box of [answerBox(claim, 0, 2), answerBox(claim, 1, 2)]) {
			const item = (await provide(box))!;
			provider.handleEndOfLifetime?.({ items: [item] }, item, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		}
		claim.submit([], 'Weekly on Fridays\nWork', [{ selected: [], words: 'Weekly on Fridays' }, { selected: [], words: 'Work' }]);
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), ['m1']);
	});

	test('answer surfaces: a take stays through edits and an emptied answer box, whatever the answer becomes', async () => {
		const session = URI.parse('agent-host-copilotcli:/s13');
		const { service, submissions, provide, provider, answerBox } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'q', answer: { questionId: 'q', freeform: 'I prefer staging' } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q'));
		const box = answerBox(claim);
		const item = (await provide(box))!;
		provider.handleEndOfLifetime?.({ items: [item] }, item, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		for (const text of ['I prefer staging', '', 'I need more time']) {
			box.setValue(text);
		}
		claim.submit([], 'I need more time', [{ selected: [], words: 'I need more time' }]);
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), ['q']);
	});

	test('answer surfaces: choosing the Reject a verdict-only suggestion stars goes with it, whatever feedback comes along', () => {
		const session = URI.parse('agent-host-copilotcli:/s14');
		const { service, submissions } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'v', answer: { reviewId: 'v', decision: 'reject' } });
		const claim = store.add(service.claimAnswerSurface(session, 'planDecision', 'v'));
		claim.reportInteraction('accepted');
		claim.submit(['Reject'], 'Keep one PR');
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), ['v']);
	});

	test('answer surfaces: untaken words never go with the suggestion, even exactly its words', () => {
		const session = URI.parse('agent-host-copilotcli:/s15');
		const { service, submissions } = suggestionHarness(session);
		const answer = (id: string, words: string) => {
			service.setSuggestion(session, { id, answer: { questionId: id, freeform: 'Use the  staging database' } });
			store.add(service.claimAnswerSurface(session, 'answer', id)).submit([], words, [{ selected: [], words }]);
		};
		answer('exact', ' Use the staging\ndatabase ');
		answer('longer', 'Use the staging database first');
		answer('case', 'use the staging database');
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion), [undefined, undefined, undefined]);
	});

	test('answer surfaces: an answer goes with the suggestion the user took, at face value, whatever its words', async () => {
		const session = URI.parse('agent-host-codex:/s3');
		const { service, submissions, provide, provider, answerBox } = suggestionHarness(session);
		const review = (id: string, feedback: string, decision: 'approve' | 'reject' = 'reject') => {
			service.setSuggestion(session, { id, answer: { reviewId: id, decision, freeform: 'Split step 3 into two PRs' } });
			const claim = store.add(service.claimAnswerSurface(session, 'planDecision', id));
			claim.reportInteraction('accepted');
			claim.submit([decision === 'approve' ? 'Approve' : 'Reject'], feedback);
		};
		review('own', 'Keep one PR');
		review('decision', '');
		review('approved', 'Keep one PR', 'approve');
		service.setSuggestion(session, { id: 'box', answer: { questionId: 'q1', freeform: 'with coverage' } });
		const claim = store.add(service.claimAnswerSurface(session, 'answer', 'q1'));
		const item = (await provide(answerBox(claim)))!;
		provider.handleEndOfLifetime?.({ items: [item] }, item, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		claim.submit([], 'no coverage yet', [{ selected: [], words: 'no coverage yet' }]);
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion?.id), ['own', 'decision', 'approved', 'box']);
	});

	test('a targeted answer belongs only to its request, even when reused suggestion ids and stale editor callbacks overlap', async () => {
		const session = URI.parse('agent-host-copilot:/s1');
		const { service, states, submissions, provide, provider, accepted, input, answerBox } = suggestionHarness(session);
		const stale = store.add(service.claimAnswerSurface(session, 'answer', 'old'));
		const wrongKind = store.add(service.claimAnswerSurface(session, 'planDecision', 'next'));
		const current = store.add(service.claimAnswerSurface(session, 'answer', 'next'));
		const oldBox = answerBox(stale);
		const unbound = store.add(createTextModel('', null, undefined, URI.from({ scheme: CHAT_QUESTION_ANSWER_SCHEME, path: '/unbound', query: session.toString() })));
		service.setSuggestion(session, { id: 's1', answer: { questionId: 'old', freeform: 'old answer' } });
		const oldItem = (await provide(oldBox))!;
		service.setSuggestion(session, { id: 's1', answer: { questionId: 'next', freeform: 'new answer' } });

		assert.deepStrictEqual([stale.answer, wrongKind.answer, await provide(oldBox), await provide(unbound), await provide()], Array(5).fill(undefined));
		provider.handleEndOfLifetime?.({ items: [oldItem] }, oldItem, { kind: InlineCompletionEndOfLifeReasonKind.Rejected }, undefined as never);
		stale.reportInteraction('shown');
		wrongKind.reportInteraction('accepted');
		stale.submit([], 'old answer');
		wrongKind.submit(['Approve'], '');
		const currentItem = (await provide(answerBox(current)))!;
		assert.strictEqual(currentItem.insertText, 'new answer');
		provider.handleEndOfLifetime?.({ items: [currentItem] }, currentItem, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		input.setValue('unrelated message');
		accepted.fire({ chatSessionResource: session, text: 'unrelated message', isNewSession: false, fromInput: true });
		current.submit([], 'new answer');
		assert.deepStrictEqual({
			states: states.map(e => e.state),
			submissions: submissions.map(s => [s.kind, s.fromSuggestion?.id]),
			remaining: service.getSuggestion(session),
		}, {
			states: ['accepted'],
			submissions: [['answer', undefined], ['planDecision', undefined], ['send', undefined], ['answer', 's1']],
			remaining: undefined,
		});
	});

	test('only an unaddressed answer falls back to a composer with no open answer surface', async () => {
		const session = URI.parse('agent-host-copilot:/s2');
		const { service, provide } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'p', answer: { reviewId: 'pending', freeform: 'Plan feedback' } });
		assert.strictEqual(await provide(), undefined);
		const noId = store.add(service.claimAnswerSurface(session, 'answer', undefined));
		service.setSuggestion(session, { id: 'a', answer: { freeform: 'Follow up' } });
		assert.strictEqual(noId.answer, undefined);
		assert.strictEqual(await provide(), undefined);
		noId.submit([], 'Answer');
		assert.strictEqual((await provide())?.insertText, 'Follow up');
	});

	test('input suggestions: selecting and deleting a typed prefix never blanks the suggestion', async () => {
		const session = URI.parse('agent-host-copilotcli:/select-all');
		const { service, input, provider } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'can you run the tests?' });

		await withAsyncTestCodeEditorAndInlineCompletionsModel(input, { fakeClock: true, provider }, async ({ editor, model, context }) => {
			await model.trigger();
			context.keyboardType('can yo');
			await timeout(1000);
			editor.runCommand(CoreNavigationCommands.SelectAll);
			context.cursorRight();
			editor.runCommand(CoreNavigationCommands.SelectAll);
			context.leftDelete();
			await timeout(1000);

			assert.deepStrictEqual(context.getAndClearViewStates(), [
				'',
				'[can you run the tests?]',
				'can yo[u run the tests?]',
				'[can you run the tests?]',
			]);
		});
	});

	test('input suggestions: clearing a partially accepted reply does not bring it back', async () => {
		const session = URI.parse('agent-host-copilotcli:/partial-accept');
		const { service, input, provider } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'Run the tests' });

		await withAsyncTestCodeEditorAndInlineCompletionsModel(input, { fakeClock: true, provider }, async ({ editor, model, context }) => {
			await model.trigger();
			await model.acceptNextWord();
			const accepted = input.getValue();
			editor.runCommand(CoreNavigationCommands.SelectAll);
			context.getAndClearViewStates();
			context.leftDelete();
			await timeout(1000);

			assert.deepStrictEqual({ accepted, cleared: input.getValue(), updates: context.getAndClearViewStates() }, {
				accepted: 'Run', cleared: '', updates: [],
			});
		});
	});

	test('input suggestions: only Esc dismisses it, for good; only a newer one shows again', async () => {
		const session = URI.parse('agent-host-copilotcli:/s4');
		const { service, states, provide, provider, escape } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'Dig deeper on Helmsignal.' });
		const shown = (await provide())!;
		provider.handleItemDidShow?.({ items: [shown] }, shown, '', undefined as never);
		// Another editor showing its own suggestion rejects this one too, which is no dismissal.
		provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Rejected }, undefined as never);
		const again = (await provide())!;
		assert.deepStrictEqual([again.insertText, states.map(s => s.state)], ['Dig deeper on Helmsignal.', ['shown']]);
		escape(again);
		assert.strictEqual(await provide(), undefined);
		assert.deepStrictEqual(states.map(s => s.state), ['shown', 'rejected']);
		service.setSuggestion(session, { id: 'r2', text: 'Pick Helmsignal.' });
		assert.strictEqual((await provide())?.insertText, 'Pick Helmsignal.');
	});

	test('input suggestions: a reply taken with Tab and then cleared is not offered again, nor once a reload brings it back taken', async () => {
		const session = URI.parse('agent-host-copilotcli:/s12');
		const { service, provide, provider, input } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'Run the full suite.' });
		const shown = (await provide())!;
		input.setValue('Run the full suite.');
		provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		input.setValue('');
		const cleared = await provide();
		// A reloaded window hears from its host that the user took it.
		const reloaded = suggestionHarness(session);
		reloaded.service.setSuggestion(session, toInputSuggestion({ id: 'r1', kind: 'reply', text: 'Run the full suite.', taken: true }));
		assert.deepStrictEqual([cleared, await reloaded.provide()], [undefined, undefined]);
	});

	test('input suggestions: a reload holds again the reply its composer held, also after a save before the host offers it as taken, and no other composer does', async () => {
		const session = URI.parse('agent-host-copilotcli:/reload');
		const { service, provide, provider, drafts, chatService } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', sourceId: 'r1', text: 'Run the full suite.' });
		const shown = (await provide())!;
		provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		const widget = { input: { boundSessionResource: session } } as unknown as IChatWidget;
		const saved: Record<string, unknown> = {};
		store.add(new ChatInputSuggestionTakeContrib(widget, service, drafts, chatService)).getInputState(saved);
		// Saved again before the host offers it, the take still waits for it.
		const waitingHarness = suggestionHarness(session);
		const waiting = store.add(new ChatInputSuggestionTakeContrib(widget, waitingHarness.service, waitingHarness.drafts, waitingHarness.chatService));
		waiting.setInputState(saved);
		const savedAgain: Record<string, unknown> = {};
		waiting.getInputState(savedAgain);
		const sent = [savedAgain, {}].map(state => {
			const reloaded = suggestionHarness(session);
			store.add(new ChatInputSuggestionTakeContrib(widget, reloaded.service, reloaded.drafts, reloaded.chatService)).setInputState(state);
			reloaded.service.setSuggestion(session, { ...toInputSuggestion({ id: 'r1', kind: 'reply', text: 'Run the full suite.', taken: true }), sourceId: 'r1' });
			reloaded.accepted.fire({ chatSessionResource: session, isNewSession: false, text: 'Run the full suite now', fromInput: true });
			return reloaded.submissions[0]?.fromSuggestion?.id;
		});
		assert.deepStrictEqual(sent, ['r1', undefined]);
	});

	test('input suggestions: a reload holds again the steer its composer was editing, so its next send goes with it', () => {
		const session = URI.parse('agent-host-copilotcli:/reload-steer');
		const { service, drafts, chatService } = suggestionHarness(session);
		const steer = { id: 's1', session, text: 'Run only the parser tests', label: 'Suggested', createdAt: 0, requestMetadata: { 'copilot.nextActionSuggestionId': 's1' } };
		drafts.setSuggestedRequest(steer);
		drafts.takeForEditing('s1');
		const widget = { input: { boundSessionResource: session } } as unknown as IChatWidget;
		const saved: Record<string, unknown> = {};
		store.add(new ChatInputSuggestionTakeContrib(widget, service, drafts, chatService)).getInputState(saved);
		const reloaded = suggestionHarness(session);
		store.add(new ChatInputSuggestionTakeContrib(widget, reloaded.service, reloaded.drafts, reloaded.chatService)).setInputState(JSON.parse(JSON.stringify(saved)));
		assert.deepStrictEqual(reloaded.drafts.editingSuggestedRequest(session), steer);
	});

	test('input suggestions: a recalled prompt history entry holds again only the very take it saved, while it can still be the input\'s', async () => {
		const session = URI.parse('agent-host-copilotcli:/history');
		const model: Pick<IChatModel, 'onDidChange'> & { lastRequest: IChatRequestModel | undefined } = { onDidChange: Event.None, lastRequest: undefined };
		const { service, provide, provider, accepted, drafts, chatService } = suggestionHarness(session, model);
		const contrib = store.add(new ChatInputSuggestionTakeContrib({ input: { boundSessionResource: session } } as unknown as IChatWidget, service, drafts, chatService));
		const save = () => {
			const state: Record<string, unknown> = {};
			contrib.getInputState(state);
			return state;
		};
		// A command saved to the history while the reply r1 was taken, then the reply sent.
		service.setSuggestion(session, { id: 'r1', sourceId: 'r1', text: 'Run the tests' });
		const item = (await provide())!;
		provider.handleEndOfLifetime?.({ items: [item] }, item, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		const withReply = save();
		accepted.fire({ chatSessionResource: session, isNewSession: false, text: 'Run the tests', fromInput: true });
		// Another window takes the next reply.
		service.setSuggestion(session, { id: 'r2', sourceId: 'r2', text: 'Run the tests again', taken: true });
		contrib.setInputState(withReply);
		const reply = service.getTakenSuggestion(session);
		// One saved while a steer was being edited, then the steer sent, here or before a reload.
		drafts.setSuggestedRequest({ id: 's1', session, text: 'Lint the docs', label: 'Suggested', createdAt: 0 });
		drafts.takeForEditing('s1');
		const withSteer = save();
		drafts.resolveSuggestedRequest('s1', 'sent');
		contrib.setInputState(withSteer);
		model.lastRequest = upcastPartial<IChatRequestModel>({ timestamp: Date.now() + 1 });
		const reloaded = suggestionHarness(session, model);
		store.add(new ChatInputSuggestionTakeContrib({ input: { boundSessionResource: session } } as unknown as IChatWidget, reloaded.service, reloaded.drafts, reloaded.chatService)).setInputState(withSteer);
		assert.deepStrictEqual({ reply, steer: drafts.editingSuggestedRequest(session), afterReload: reloaded.drafts.editingSuggestedRequest(session) }, { reply: undefined, steer: undefined, afterReload: undefined });
	});

	test('input suggestions: a reply taken with Tab and then cleared shows again when the user asks for it', async () => {
		const session = URI.parse('agent-host-copilotcli:/s13');
		const { service, provide, provider, input } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'Run the full suite.' });
		const shown = (await provide())!;
		input.setValue('Run the full suite.');
		provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		input.setValue('');
		const hidden = await provide();
		const asked = service.showRequested(session, 'r1');
		const offered = (await provide())?.insertText;
		input.setValue('Something else');
		assert.deepStrictEqual([hidden, asked, offered, service.showRequested(session, 'r1')], [undefined, true, 'Run the full suite.', false]);
	});

	test('input suggestions: a new one always replaces the last; it shows only over input it continues', async () => {
		// The runtime keeps what the user typed before it offers a reply; the service only renders.
		const session = URI.parse('agent-host-copilotcli:/s5');
		const { service, provide, input } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'Commit it, but don\'t push yet.' });
		input.setValue('Not yet, first');
		service.setSuggestion(session, { id: 'r2', text: 'Show me the diff first.' });
		assert.strictEqual(service.getSuggestion(session)?.id, 'r2');
		assert.strictEqual(await provide(), undefined);
		service.setSuggestion(session, { id: 'r3', text: 'Not yet, first show me the diff.' });
		assert.strictEqual((await provide())?.insertText, 'Not yet, first show me the diff.');
	});

	test('input suggestions: completing a reply keeps the words typed before it', async () => {
		const session = URI.parse('agent-host-copilotcli:/s9');
		const { service, provide, input } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'Fix the tests' });
		input.setValue('fix  the');
		const spaced = (await provide())?.insertText;
		// Typed as I and a combining dot, İ is one character in the reply.
		service.setSuggestion(session, { id: 'r2', text: '\u0130stanbul first' });
		input.setValue('I\u0307s');
		assert.deepStrictEqual([spaced, (await provide())?.insertText], ['fix  the tests', 'I\u0307stanbul first']);
	});

	test('input suggestions: completing a reply after a typed indent or line break neither repeats nor drops the reply\'s indent', async () => {
		const session = URI.parse('agent-host-copilotcli:/s11');
		const { service, provide, input } = suggestionHarness(session);
		service.setSuggestion(session, { id: 'r1', text: 'if ready:\n    deploy()\n    notify()' });
		input.setValue('if ready:\n    ');
		const indented = (await provide())?.insertText;
		input.setValue('if ready:\n');
		const unindented = (await provide())?.insertText;
		// Typed with other case and spacing, the indent typed so far is kept once.
		input.setValue('If  ready:\n  ');
		const loose = (await provide())?.insertText;
		// An input on Windows breaks its lines with \r\n.
		input.setValue('if ready:\r\n    ');
		assert.deepStrictEqual([indented, unindented, loose, (await provide())?.insertText], ['if ready:\n    deploy()\n    notify()', 'if ready:\n    deploy()\n    notify()', 'If  ready:\n    deploy()\n    notify()', 'if ready:\r\n    deploy()\n    notify()']);
	});

	test('input suggestions: a send after Tab took the suggestion names it whatever the composer became, also once it is withdrawn, and one without a take never does', async () => {
		const session = URI.parse('copilotcli:/s8');
		const model = store.add(createTextModel('', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/input-8' })));
		const widget = {
			viewModel: { sessionResource: session, model: { hasRequests: true } }, visible: true, onDidShow: Event.None, onDidChangeViewModel: Event.None, input: { boundSessionResource: session }, getInput: () => model.getValue(),
			inputEditor: { getModel: () => model, hasTextFocus: () => false, onDidFocusEditorText: Event.None, onDidChangeModelContent: (listener: () => void) => model.onDidChangeContent(listener), updateOptions: () => { }, getOption: () => '', getContribution: () => undefined },
		} as unknown as IChatWidget;
		const accepted = store.add(new Emitter<IChatRequestAcceptedEvent>());
		const features = new LanguageFeaturesService();
		const service = store.add(new ChatInputSuggestionService(features, { getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None } as unknown as IChatWidgetService,
			{ onDidAcceptRequest: accepted.event, getSession: () => undefined } as unknown as IChatService, new TestConfigurationService(), store.add(new ChatSuggestedRequestService())));
		const submissions: IChatRequestSubmission[] = [];
		store.add(service.onDidSubmitRequest(e => submissions.push(e)));
		const ctx = { triggerKind: InlineCompletionTriggerKind.Automatic, selectedSuggestionInfo: undefined, includeInlineEdits: false, includeInlineCompletions: true, requestIssuedDateTime: 0, earliestShownDateTime: 0 } as never;
		const provider = features.inlineCompletionsProvider.all(model)[0];
		const take = async (id: string, text: string) => {
			model.setValue('');
			service.setSuggestion(session, { id, text });
			const shown = (await provider.provideInlineCompletions(model, model.getFullModelRange().getEndPosition(), ctx, CancellationToken.None))!.items[0];
			model.setValue(text);
			provider.handleEndOfLifetime?.({ items: [shown] }, shown, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
		};
		const send = () => accepted.fire({ chatSessionResource: session, isNewSession: false, text: model.getValue(), fromInput: true });

		service.setSuggestion(session, { id: 'r1', text: 'Run the tests.' });
		model.setValue('Run the tests.');
		send();
		await take('r2', 'Run the tests.');
		service.setSuggestion(session, undefined);
		model.setValue('Run the');
		model.setValue('Run the tests again, then lint');
		send();
		await take('r3', 'Commit it.');
		model.setValue('Push it instead');
		model.setValue('Commit it.');
		send();
		await take('r4', 'Commit it.');
		model.setValue('');
		model.setValue('Commit it.');
		send();
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion), [undefined, { id: 'r2' }, { id: 'r3' }, { id: 'r4' }]);
	});

	test('input suggestions: a steer taken to edit stays taken whatever the composer becomes', () => {
		const session = URI.parse('agent-host-copilot:/steer-edit');
		const model = store.add(createTextModel('', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/input-steer' })));
		const widget = {
			viewModel: { sessionResource: session, model: { hasRequests: true } }, visible: true, onDidShow: Event.None, onDidChangeViewModel: Event.None, input: { boundSessionResource: session, inputUri: model.uri }, getInput: () => model.getValue(),
			inputEditor: { getModel: () => model, hasTextFocus: () => false, onDidFocusEditorText: Event.None, onDidChangeModelContent: (listener: () => void) => model.onDidChangeContent(listener), updateOptions: () => { }, getOption: () => '', getContribution: () => undefined },
		} as unknown as IChatWidget;
		const drafts = store.add(new ChatSuggestedRequestService());
		store.add(new ChatInputSuggestionService(new LanguageFeaturesService(), { getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None } as unknown as IChatWidgetService,
			{ onDidAcceptRequest: Event.None } as unknown as IChatService, new TestConfigurationService(), drafts));
		const resolved: string[] = [];
		store.add(drafts.onDidResolveSuggestedRequest(r => resolved.push(`${r.outcome} ${r.reason}`)));
		drafts.setSuggestedRequest({ id: 's1', session, text: 'Run only the parser tests', label: 'Suggested', createdAt: 0 });
		drafts.takeForEditing('s1');
		const editing: (string | undefined)[] = [];
		for (const text of ['Run only the parser tests', 'Run only the parser tests, then lint', 'Run only', 'Lint the docs']) {
			model.setValue(text);
			editing.push(drafts.editingSuggestedRequest(session)?.id);
		}
		assert.deepStrictEqual({ editing, resolved }, { editing: ['s1', 's1', 's1', 's1'], resolved: [] });
	});

	test('input suggestions: a newer take replaces the last, Esc after a take only hides the rest of it, and turning Next Action Prediction off ends it', async () => {
		const session = URI.parse('agent-host-copilot:/takes');
		const { service, states, submissions, provide, provider, escape, accepted, configuration, drafts } = suggestionHarness(session);
		const send = () => accepted.fire({ chatSessionResource: session, isNewSession: false, text: 'Something else', fromInput: true });
		const tab = async (id: string) => {
			service.setSuggestion(session, { id, text: 'Run the tests, then lint.' });
			const item = (await provide())!;
			provider.handlePartialAccept?.({ items: [item] }, item, 4, undefined as never);
			return item;
		};
		escape(await tab('r1'));
		send();
		await tab('r2');
		drafts.setSuggestedRequest({ id: 's1', session, text: 'Lint the docs', label: 'Suggested', createdAt: 0 });
		drafts.takeForEditing('s1');
		send();
		await tab('r3');
		const editing = drafts.editingSuggestedRequest(session);
		const unshown = URI.parse('agent-host-copilot:/unshown');
		drafts.setSuggestedRequest({ id: 's2', session: unshown, text: 'Lint the docs', label: 'Suggested', createdAt: 0 });
		drafts.takeForEditing('s2');
		configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: key => key === NextActionPredictionEnabledSettingId, affectedKeys: new Set([NextActionPredictionEnabledSettingId]), change: { keys: [NextActionPredictionEnabledSettingId], overrides: [] }, source: ConfigurationTarget.USER });
		send();
		assert.deepStrictEqual({ rejected: states.filter(s => s.state === 'rejected'), editing, unshown: drafts.editingSuggestedRequest(unshown), sent: submissions.map(s => s.fromSuggestion?.id) }, { rejected: [], editing: undefined, unshown: undefined, sent: ['r1', undefined, undefined] });
	});

	test('input suggestions: a send with a take goes with the chat request it added, or else the next one of its words, and never one linked before', async () => {
		const session = URI.parse('agent-host-copilot:/link');
		const changes = store.add(new Emitter<IChatChangeEvent>());
		const model: Pick<IChatModel, 'onDidChange'> & { lastRequest: IChatRequestModel | undefined } = { onDidChange: changes.event, lastRequest: undefined };
		const { service, provide, provider, accepted, submissions } = suggestionHarness(session, model);
		const add = (id: string, text: string) => {
			model.lastRequest = upcastPartial<IChatRequestModel>({ id, message: { text, parts: [] } });
			changes.fire(upcastPartial<IChatChangeEvent>({ kind: 'addRequest', request: model.lastRequest }));
		};
		const takeAndSend = async (id: string) => {
			service.setSuggestion(session, { id, text: 'Run the tests' });
			const item = (await provide())!;
			provider.handleEndOfLifetime?.({ items: [item] }, item, { kind: InlineCompletionEndOfLifeReasonKind.Accepted, alternativeAction: false }, undefined as never);
			accepted.fire({ chatSessionResource: session, isNewSession: false, text: 'Run the tests', fromInput: true });
		};
		// As the chat service sends at once: it adds the request, then accepts the send.
		add('request-1', 'Run the tests');
		await takeAndSend('r1');
		// The same words again before their own request comes: not the request linked already, nor one of other words.
		await takeAndSend('r2');
		const waiting = submissions.length;
		add('other', 'Sent by a command');
		add('request-2', 'Run the tests');
		assert.deepStrictEqual({ waiting, submissions: submissions.map(s => [s.requestId, s.fromSuggestion?.id]) }, { waiting: 1, submissions: [['request-1', 'r1'], ['request-2', 'r2']] });
	});

	test('input suggestions: an untaken send never goes with the reply, even exactly its words', () => {
		const session = URI.parse('agent-host-copilotcli:/s16');
		const { service, accepted, submissions } = suggestionHarness(session);
		for (const text of ['Run the  tests,\nthen commit.', 'run the tests, then commit.']) {
			service.setSuggestion(session, { id: 'r', text: 'Run the tests, then commit.' });
			accepted.fire({ chatSessionResource: session, text, isNewSession: false, fromInput: true });
		}
		assert.deepStrictEqual(submissions.map(s => s.fromSuggestion), [undefined, undefined]);
	});

	test('input suggestions: switching sessions or sending drops the ghost text the input still holds', async () => {
		const a = URI.parse('agent-host-copilotcli:/a');
		const b = URI.parse('agent-host-copilotcli:/b');
		const input = store.add(createTextModel('', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/input-3' })));
		const calls: string[] = [];
		const inline = { stop: () => calls.push('stop'), trigger: () => calls.push('trigger'), state: observableValue('state', undefined) };
		const controller = { model: observableValue('model', inline) };
		const switched = store.add(new Emitter<void>());
		const accepted = store.add(new Emitter<IChatRequestAcceptedEvent>());
		const widget = {
			viewModel: { sessionResource: a, model: { hasRequests: true } }, visible: true, onDidShow: Event.None, onDidChangeViewModel: switched.event, getInput: () => input.getValue(),
			inputEditor: { getModel: () => input, hasTextFocus: () => false, onDidFocusEditorText: Event.None, onDidChangeModelContent: Event.None, updateOptions: () => { }, getOption: () => '', getContribution: () => controller },
		} as unknown as IChatWidget & { viewModel: { sessionResource: URI } };
		const widgets = { getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None } as unknown as IChatWidgetService;
		const features = new LanguageFeaturesService();
		const service = store.add(new ChatInputSuggestionService(features, widgets, { onDidAcceptRequest: accepted.event } as unknown as IChatService, new TestConfigurationService(), store.add(new ChatSuggestedRequestService())));
		const ctx = { triggerKind: InlineCompletionTriggerKind.Automatic, selectedSuggestionInfo: undefined, includeInlineEdits: false, includeInlineCompletions: true, requestIssuedDateTime: 0, earliestShownDateTime: 0 } as never;
		const provide = async () => (await features.inlineCompletionsProvider.all(input)[0].provideInlineCompletions(input, input.getFullModelRange().getEndPosition(), ctx, CancellationToken.None))?.items[0];

		service.setSuggestion(a, { id: 'ra', text: 'Ship the redesign.' });
		service.setSuggestion(b, { id: 'rb', text: 'Test the contact form.' });
		assert.strictEqual((await provide())?.insertText, 'Ship the redesign.');

		calls.length = 0;
		widget.viewModel.sessionResource = b;
		switched.fire();
		// Stopped first, so the input asks again rather than keep A's still-valid item.
		assert.deepStrictEqual(calls.slice(0, 2), ['stop', 'trigger']);
		assert.strictEqual((await provide())?.insertText, 'Test the contact form.');

		// To a session with no suggestion: the last one's ghost text is dropped all the same.
		service.setSuggestion(a, undefined);
		calls.length = 0;
		widget.viewModel.sessionResource = a;
		switched.fire();
		assert.strictEqual(calls[0], 'stop');
		assert.strictEqual(await provide(), undefined);
		service.setSuggestion(a, { id: 'ra2', text: 'Ship it.' });
		input.setValue('Something else');
		calls.length = 0;
		accepted.fire({ chatSessionResource: a, isNewSession: false, text: 'Something else', fromInput: true });
		assert.deepStrictEqual(calls, ['stop']);
	});


	test('attention: an OS notification goes the needs-input way (window attention, then a toast that opens the session), unless notifications are off', async () => {
		const session = URI.parse('agent-host-copilotcli:/s11');
		const calls: string[] = [];
		const host = {
			focus: async (_w: unknown, o?: { mode: number }) => { calls.push(`focus:${o?.mode}`); },
			showToast: async (o: { title: string; body: string; dedupeKey?: string }) => { calls.push(`toast:${o.title}|${o.body}|${o.dedupeKey}`); return { clicked: true, supported: true }; },
		} as unknown as IHostService;
		const widgets = { getWidgetBySessionResource: () => undefined, openSession: async () => { calls.push('open'); return undefined; } } as unknown as IChatWidgetService;
		const chatService = { getSession: () => ({ title: 'Ambient names' }) } as unknown as IChatService;
		const config = new TestConfigurationService({ [ChatConfiguration.NotifyWindowOnConfirmation]: 'off' });
		const service = store.add(new ChatSessionAttentionService(host, config, widgets, chatService));

		await service.notify(session, { body: 'NAP drafted a steer' });
		assert.strictEqual(calls.length, 0);

		await config.setUserConfiguration(ChatConfiguration.NotifyWindowOnConfirmation, 'always');
		await service.notify(session, { body: 'NAP drafted a steer' });
		assert.ok(calls.includes(`toast:Session: Ambient names|NAP drafted a steer|${getChatNotificationDedupeKey(session, ChatNotificationKind.Attention)}`));
		assert.strictEqual(calls.at(-1), 'open');

		const opener = store.add(service.registerSessionOpener(async resource => { calls.push(`agents:${resource.toString()}`); }));
		await service.notify(session, { body: 'NAP drafted a steer' });
		assert.strictEqual(calls.at(-1), `agents:${session.toString()}`);
		opener.dispose();
		await service.notify(session, { body: 'NAP drafted a steer' });
		assert.strictEqual(calls.at(-1), 'open');
	});

	test('attention: clearing a session\'s mark closes its OS notification', async () => {
		const session = URI.parse('agent-host-copilotcli:/s12');
		const tokens: CancellationToken[] = [];
		const host = {
			focus: async () => { },
			showToast: (_o: unknown, token: CancellationToken) => new Promise(resolve => {
				tokens.push(token);
				const listener = token.onCancellationRequested(() => { listener.dispose(); resolve({ clicked: false, supported: true }); });
			}),
		} as unknown as IHostService;
		const widgets = { getWidgetBySessionResource: () => undefined } as unknown as IChatWidgetService;
		const chatService = { getSession: () => undefined } as unknown as IChatService;
		const config = new TestConfigurationService({ [ChatConfiguration.NotifyWindowOnConfirmation]: 'always' });
		const service = store.add(new ChatSessionAttentionService(host, config, widgets, chatService));

		service.setAttention(session, { icon: Codicon.commentDraft, tooltip: 'Run the tests' });
		const notified = service.notify(session, { body: 'Run the tests' });
		await timeout(0);
		service.setAttention(session, undefined);
		const closed = tokens.map(t => t.isCancellationRequested);
		service.clear();
		await notified;
		assert.deepStrictEqual(closed, [true]);
	});

	test('an experiment can turn each Next Action Prediction setting on or off on its own', () => {
		const properties = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties();
		const ids = Object.keys(properties).filter(id => /^chat\.nextActionPrediction\./.test(id));
		assert.deepStrictEqual(ids.map(id => [id, properties[id].experiment?.mode, properties[id].experiment && getConfigurationExperimentName(id, properties[id].experiment)]), ids.map(id => [id, 'auto', `config.${id}`]));
		assert.strictEqual(ids.length, 11);
	});

	test('each kind of automatic suggestion mirrors to its agent host key, on unless the user turns it off', () => {
		const patch = resolveAgentHostConfigurationSyncPatch(new TestConfigurationService({ 'chat.nextActionPrediction.suggest.steers': false }), AgentHostConfigurationSyncTarget.Local);
		assert.deepStrictEqual(Object.fromEntries(Object.entries(patch).filter(([key]) => key.startsWith('nextActionPredictionSuggest'))), {
			nextActionPredictionSuggestReplies: true,
			nextActionPredictionSuggestSteers: false,
			nextActionPredictionSuggestRedrafts: true,
			nextActionPredictionSuggestAnswers: true,
			nextActionPredictionSuggestPlanReviews: true,
		});
	});

	test('Suggest Next Message asks the focused chat\'s session for a suggestion, and says quietly when none comes', async () => {
		const results = [true, false, undefined];
		const asked: string[] = [];
		const statuses: string[] = [];
		const input = document.createElement('div');
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: upcastPartial<IChatWidget>({ visible: true, viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: URI.parse('agent-host-copilot:/s') }), getInput: () => '', inputEditor: upcastPartial<IChatWidget['inputEditor']>({ getDomNode: () => input, hasTextFocus: () => true }) }) }));
		instantiation.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({ requestInputSuggestion: async resource => results[asked.push(resource.toString()) - 1] }));
		// By the input, where the user is: the Agents window has no status bar.
		instantiation.stub(IHoverService, upcastPartial<IHoverService>({ showInstantHover: options => { statuses.push(`${options.content} @${options.target === input ? 'input' : 'elsewhere'}`); return undefined; } }));
		instantiation.stub(IProgressService, upcastPartial<IProgressService>({ withProgress: ((_options: unknown, task: (progress: unknown) => Promise<unknown>) => task({ report: () => { } })) as IProgressService['withProgress'] }));
		for (const _ of results) {
			await instantiation.invokeFunction(accessor => CommandsRegistry.getCommand(NextActionPredictionSuggestCommandId)!.handler(accessor));
		}
		assert.deepStrictEqual({ asked, statuses }, { asked: ['agent-host-copilot:/s', 'agent-host-copilot:/s', 'agent-host-copilot:/s'], statuses: ['No suggestion right now @input', 'No suggestion right now @input'] });
	});

	test('Suggest Next Message from a chat\'s sparkle asks that chat, not the one focused last', async () => {
		const asked: string[] = [];
		const widget = (path: string) => upcastPartial<IChatWidget>({ visible: true, viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: URI.parse(`agent-host-copilot:/${path}`) }), getInput: () => '', inputEditor: upcastPartial<IChatWidget['inputEditor']>({ hasTextFocus: () => true }) });
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: widget('focused') }));
		instantiation.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({ requestInputSuggestion: async resource => { asked.push(resource.path); return true; } }));
		instantiation.stub(IHoverService, upcastPartial<IHoverService>({}));
		instantiation.stub(IProgressService, upcastPartial<IProgressService>({ withProgress: ((_options: unknown, task: (progress: unknown) => Promise<unknown>) => task({ report: () => { } })) as IProgressService['withProgress'] }));
		await instantiation.invokeFunction(accessor => CommandsRegistry.getCommand(NextActionPredictionSuggestCommandId)!.handler(accessor, { widget: widget('clicked') }));
		assert.deepStrictEqual(asked, ['/clicked']);
	});

	test('Suggest Next Message asks only from the chat\'s input the user is in, unless it holds a slash command or a shell line, or for a question the chat shows', async () => {
		const asked: string[] = [];
		const widget = (path: string, visible: boolean, focused: boolean, input = '') => upcastPartial<IChatWidget>({ visible, viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: URI.parse(`agent-host-copilot:/${path}`) }), getInput: () => input, inputEditor: upcastPartial<IChatWidget['inputEditor']>({ hasTextFocus: () => focused }) });
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		instantiation.stub(IChatInputSuggestionService, upcastPartial<IChatInputSuggestionService>({ hasAnswerSurface: session => session.path.startsWith('/question') }));
		instantiation.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({ requestInputSuggestion: async resource => { asked.push(resource.path); return true; } }));
		instantiation.stub(IHoverService, upcastPartial<IHoverService>({}));
		instantiation.stub(IProgressService, upcastPartial<IProgressService>({ withProgress: ((_options: unknown, task: (progress: unknown) => Promise<unknown>) => task({ report: () => { } })) as IProgressService['withProgress'] }));
		for (const w of [widget('typing', true, true), widget('question', true, false), widget('elsewhere', true, false), widget('question-hidden', false, false), widget('command', true, true, ' /compact'), widget('shell', true, true, '!ls'), widget('question-shell', true, true, '!ls')]) {
			await instantiation.invokeFunction(accessor => CommandsRegistry.getCommand(NextActionPredictionSuggestCommandId)!.handler(accessor, { widget: w }));
		}
		assert.deepStrictEqual(asked, ['/typing', '/question', '/question-shell']);
	});

	test('Suggest Next Message has its key and its sparkle in Copilot chats with a session only', () => {
		const keybinding = KeybindingsRegistry.getDefaultKeybindings().find(item => item.command === NextActionPredictionSuggestCommandId);
		const sparkle = MenuRegistry.getMenuItems(MenuId.ChatExecute).find((item): item is IMenuItem => isIMenuItem(item) && item.command.id === NextActionPredictionSuggestCommandId);
		const offered = (provider: string, empty = false, onRequest = true) => {
			const values: Record<string, unknown> = { [ChatContextKeys.enabled.key]: true, [ChatContextKeys.inChatSession.key]: true, [ChatContextKeys.chatIsAgentHostSession.key]: true, [ChatContextKeys.chatAgentHostProviderId.key]: provider, [ChatContextKeys.chatSessionIsEmpty.key]: empty, [`config.${NextActionPredictionEnabledSettingId}`]: true, [`config.${NextActionPredictionSuggestOnRequestSettingId}`]: onRequest };
			const context: IContext = { getValue: <T>(key: string) => values[key] as T };
			return [keybinding?.when?.evaluate(context), sparkle?.when?.evaluate(context)].map(offer => offer && sparkle?.command.precondition?.evaluate(context));
		};
		// A new chat before its first send has no session to ask, and suggestions on request can be off: the key falls through, and the sparkle is hidden.
		assert.deepStrictEqual([offered('copilotcli'), offered('copilot'), offered('claude'), offered('copilotcli', true), offered('copilotcli', false, false)], [[true, true], [true, true], [false, false], [false, false], [false, false]]);
	});
});
