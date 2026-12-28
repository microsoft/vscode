/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mockObject, upcastDeepPartial, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { TestExtensionService, TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IChatAcceptInputOptions } from '../../browser/chat.js';
import { IChatTipService } from '../../browser/chatTipService.js';
import { forkPromptOptimisticInput } from '../../browser/actions/chatForkActions.js';
import { ChatSuggestedRequestService } from '../../browser/sessionObserver/chatSuggestedRequestService.js';
import { ChatWidget } from '../../browser/widget/chatWidget.js';
import { IChatOptimisticInput } from '../../browser/widget/input/chatOptimisticInput.js';
import { toPasteVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { IChatSendRequestOptions, IChatService } from '../../common/chatService/chatService.js';
import { IChatVariablesService } from '../../common/attachments/chatVariables.js';
import { ChatAgentLocation, ChatModeKind } from '../../common/constants.js';
import { LocalChatSessionUri } from '../../common/model/chatUri.js';
import { ChatAgentService, IChatAgentService } from '../../common/participants/chatAgents.js';
import { IChatSlashCommandOptimisticInput, IChatSlashCommandService, IChatSlashData } from '../../common/participants/chatSlashCommands.js';
import { ChatRequestSlashCommandPart, IParsedChatRequest } from '../../common/requestParser/chatParserTypes.js';
import { ChatRequestParser } from '../../common/requestParser/chatRequestParser.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { MockChatService } from '../common/chatService/mockChatService.js';
import { MockChatVariablesService } from '../common/mockChatVariables.js';
import { MockPromptsService } from '../common/promptSyntax/service/mockPromptsService.js';

suite('ChatWidget Slash Commands', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const forkCommand: IChatSlashData = { command: 'fork', detail: 'Fork', locations: [ChatAgentLocation.Chat], executeImmediately: true, silent: true, optimisticInput: forkPromptOptimisticInput };

	test('optimistic input does not inspect the composer for unrelated submissions', () => {
		const scenarios = [
			{ resource: URI.parse('agent-host-copilot:/source'), query: 'programmatic prompt', options: undefined },
			{ resource: URI.parse('agent-host-copilot:/source'), query: undefined, options: { preserveInput: true } },
			{ resource: URI.parse('local:/source'), query: undefined, options: undefined },
		];
		const privateMethods = ChatWidget.prototype as unknown as {
			_captureOptimisticInput(query: string | undefined, options: IChatAcceptInputOptions | undefined): IChatOptimisticInput | undefined;
		};
		for (const { resource, query, options } of scenarios) {
			const widget = upcastDeepPartial<ChatWidget>({
				viewModel: { sessionResource: resource },
				parsedInput: { parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, 5), new Range(1, 1, 1, 6), forkCommand)] },
				getInput: () => assert.fail('unrelated submissions must not inspect the draft'),
			});
			const cleanup = privateMethods._captureOptimisticInput.call(widget, query, options);
			assert.strictEqual(cleanup, undefined);
		}
	});

	test('a fork prompt\'s optimistic input clears only the unchanged agent-host source input model', () => {
		const sourceState = observableValue('sourceInput', {
			inputText: '/fork preserve this',
			attachments: [{ id: 'source-attachment' }],
		});
		const targetState = observableValue('targetInput', {
			inputText: 'new target typing',
			attachments: [{ id: 'target-attachment' }],
		});
		const inputModel = {
			state: sourceState,
			setState: (change: Partial<ReturnType<typeof sourceState.get>>) => sourceState.set({ ...sourceState.get(), ...change }, undefined),
		};
		let input = sourceState.get().inputText;
		let attachmentIds = new Set(['source-attachment']);
		const widgetModel = {
			sessionResource: URI.parse('agent-host-copilot:/source'),
			model: { inputModel },
		};
		const composer = { attachmentModel: { getAttachmentIDs: () => attachmentIds, get attachments() { return sourceState.get().attachments; } } };
		const widget = {
			viewModel: widgetModel,
			chatService: { acquireExistingSession: () => ({ dispose: () => { } }) },
			chatWidgetService: { getAllWidgets: () => [] },
			getContrib: () => undefined,
			getInput: () => input,
			input: composer,
			inputPart: composer,
			parsedInput: upcastPartial<IParsedChatRequest>({
				parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, '/fork'.length), new Range(1, 1, 1, 6), forkCommand)],
			}),
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_captureOptimisticInput(query: string | undefined, options: IChatAcceptInputOptions | undefined): IChatOptimisticInput | undefined;
		};

		const cleanup = privateMethods._captureOptimisticInput.call(widget, undefined, undefined);
		assert.ok(cleanup);
		cleanup.complete();
		assert.deepStrictEqual(sourceState.get(), { inputText: '', attachments: [] });
		assert.deepStrictEqual(targetState.get(), { inputText: 'new target typing', attachments: [{ id: 'target-attachment' }] });

		sourceState.set({ inputText: '/fork preserve this', attachments: [{ id: 'source-attachment' }] }, undefined);
		input = '/fork preserve this';
		attachmentIds = new Set(['source-attachment']);
		const editedCleanup = privateMethods._captureOptimisticInput.call(widget, undefined, undefined)!;
		sourceState.set({ ...sourceState.get(), inputText: 'new source typing' }, undefined);
		editedCleanup.complete();
		assert.strictEqual(sourceState.get().inputText, 'new source typing');

		sourceState.set({ inputText: '/fork preserve this', attachments: [{ id: 'source-attachment' }] }, undefined);
		attachmentIds = new Set(['source-attachment']);
		const attachmentCleanup = privateMethods._captureOptimisticInput.call(widget, undefined, undefined)!;
		sourceState.set({ ...sourceState.get(), attachments: [{ id: 'new-attachment' }] }, undefined);
		attachmentIds = new Set(['new-attachment']);
		attachmentCleanup.complete();
		assert.deepStrictEqual(sourceState.get().attachments, [{ id: 'new-attachment' }]);

		widgetModel.sessionResource = URI.parse('local:/source');
		assert.strictEqual(privateMethods._captureOptimisticInput.call(widget, undefined, undefined), undefined);
		widgetModel.sessionResource = URI.parse('agent-host-copilot:/source');
		assert.strictEqual(privateMethods._captureOptimisticInput.call(widget, 'programmatic', undefined), undefined);
		assert.strictEqual(privateMethods._captureOptimisticInput.call(widget, undefined, { preserveInput: true }), undefined);
		assert.ok(privateMethods._captureOptimisticInput.call(widget, '', undefined), 'an empty query submits the composer input');
		widgetModel.sessionResource = URI.parse('remote-example-copilot:/source');
		assert.ok(privateMethods._captureOptimisticInput.call(widget, undefined, undefined), 'remote agent-host sessions own fork-prompt cleanup');

		input = '  @agent /fork prefixed';
		(widget as unknown as { parsedInput: IParsedChatRequest }).parsedInput = upcastPartial<IParsedChatRequest>({
			parts: [new ChatRequestSlashCommandPart(new OffsetRange(9, 14), new Range(1, 10, 1, 15), forkCommand)],
		});
		assert.ok(privateMethods._captureOptimisticInput.call(widget, undefined, undefined), 'a global fork after whitespace and an agent mention owns its prompt');
		input = 'plain text /fork mention';
		(widget as unknown as { parsedInput: IParsedChatRequest }).parsedInput = upcastPartial<IParsedChatRequest>({ parts: [] });
		assert.strictEqual(privateMethods._captureOptimisticInput.call(widget, undefined, undefined), undefined);
	});

	test('a fork prompt\'s optimistic input preserves changed attachment content with unchanged IDs', () => {
		const original = toPasteVariableEntry('Pasted text', 'original content', { id: 'same-id' });
		const updated = toPasteVariableEntry('Pasted text', 'edited content', { id: 'same-id' });
		const inputText = '/fork preserve this';
		const state = observableValue('sourceInput', { inputText, attachments: [original] });
		const inputModel = {
			state,
			setState: (change: Partial<ReturnType<typeof state.get>>) => state.set({ ...state.get(), ...change }, undefined),
		};
		const composer = { attachmentModel: { getAttachmentIDs: () => new Set(state.get().attachments.map(attachment => attachment.id)), get attachments() { return state.get().attachments; } } };
		const widget = {
			viewModel: {
				sessionResource: URI.parse('agent-host-copilot:/source'),
				model: { inputModel },
			},
			chatService: { acquireExistingSession: () => ({ dispose: () => { } }) },
			chatWidgetService: { getAllWidgets: () => [] },
			getContrib: () => undefined,
			getInput: () => state.get().inputText,
			input: composer,
			inputPart: composer,
			parsedInput: upcastPartial<IParsedChatRequest>({
				parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, 5), new Range(1, 1, 1, 6), forkCommand)],
			}),
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_captureOptimisticInput(query: string | undefined, options: IChatAcceptInputOptions | undefined): IChatOptimisticInput | undefined;
		};
		const cleanup = privateMethods._captureOptimisticInput.call(widget, undefined, undefined);
		assert.ok(cleanup);
		state.set({ inputText, attachments: [] }, undefined);
		state.set({ inputText, attachments: [updated] }, undefined);
		cleanup.complete();
		assert.deepStrictEqual(state.get(), { inputText, attachments: [updated] });
	});

	test('the latest pending submission shows its progress until it settles or the widget shows another chat', () => {
		const onDidChangeViewModel = disposables.add(new Emitter<void>());
		const pending = observableValue<readonly IChatOptimisticInput[]>('pendingOptimisticInputs', []);
		const progress = derived(reader => pending.read(reader).at(-1)?.progressLabel);
		const placeholders: (string | undefined)[] = [];
		const source = URI.parse('agent-host-copilot:/source');
		// The input goes to the fork, so the steer this chat's input took to edit ends there.
		const drafts = disposables.add(new ChatSuggestedRequestService());
		drafts.setSuggestedRequest({ id: 's1', session: source, text: 'Run only the parser tests', label: 'Suggested', createdAt: 0 });
		drafts.takeForEditing('s1');
		const widget = {
			_store: disposables.add(new DisposableStore()),
			suggestedRequests: drafts,
			viewModel: { sessionResource: source },
			_pendingOptimisticInputs: pending,
			optimisticInputProgress: progress,
			onDidChangeViewModel: onDidChangeViewModel.event,
			_applyInputPlaceholder: () => placeholders.push(progress.get()),
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_trackOptimisticInput(optimisticInput: IChatOptimisticInput): IDisposable;
		};
		const acknowledged: string[] = [];
		const track = (progressLabel: string, sessionResource = source) => privateMethods._trackOptimisticInput.call(widget, { sessionResource, progressLabel, acknowledge: () => acknowledged.push(progressLabel), complete: () => { }, dispose: () => { } });

		const fork = track('Forking');
		const handoff = track('Handing off');
		const whileBoth = progress.get();
		handoff.dispose();
		const afterHandoff = progress.get();
		handoff.dispose();
		fork.dispose();
		const afterBoth = progress.get();
		const third = track('Forking');
		onDidChangeViewModel.fire();
		const afterSwitch = progress.get();
		third.dispose();
		// Queued in another chat, it starts while this widget shows this one.
		track('Queued elsewhere', URI.parse('agent-host-copilot:/other')).dispose();

		assert.deepStrictEqual({ acknowledged, whileBoth, afterHandoff, afterBoth, afterSwitch, pending: pending.get().length, placeholders, editing: drafts.editingSuggestedRequest(source) }, {
			editing: undefined,
			acknowledged: ['Forking', 'Handing off', 'Forking', 'Queued elsewhere'],
			whileBoth: 'Handing off',
			afterHandoff: 'Forking',
			afterBoth: undefined,
			afterSwitch: undefined,
			pending: 0,
			placeholders: ['Forking', 'Handing off', 'Forking', undefined, 'Forking', undefined],
		});
	});

	test('any slash command can opt into optimistic input for the submissions it applies to', () => {
		const state = observableValue('input', { inputText: '/handoff to cloud', attachments: [] });
		const submissions: { readonly sessionResource: string; readonly argument: string }[] = [];
		let optimisticInput: IChatSlashCommandOptimisticInput | undefined = { progressLabel: 'Handing off' };
		let silent = true;
		const widget = {
			viewModel: { sessionResource: URI.parse('local:/source'), model: { inputModel: { state, setState: () => { } } } },
			chatService: { acquireExistingSession: () => ({ dispose: () => { } }) },
			chatWidgetService: { getAllWidgets: () => [] },
			getInput: () => state.get().inputText,
			input: { attachmentModel: { get attachments() { return state.get().attachments; } } },
			get parsedInput(): IParsedChatRequest {
				return { text: state.get().inputText, parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, 8), new Range(1, 1, 1, 9), { command: 'handoff', detail: 'Hand off', locations: [ChatAgentLocation.Chat], executeImmediately: true, silent, optimisticInput })] };
			},
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_captureOptimisticInput(query: string | undefined, options: IChatAcceptInputOptions | undefined): IChatOptimisticInput | undefined;
		};
		const capture = () => privateMethods._captureOptimisticInput.call(widget, undefined, undefined);

		const always = capture();
		always?.dispose();
		optimisticInput = {
			progressLabel: 'Handing off',
			appliesTo: submission => {
				submissions.push({ sessionResource: submission.sessionResource.toString(), argument: submission.argument });
				return submission.argument.trim() === 'later';
			},
		};
		const notApplying = capture();
		optimisticInput = { progressLabel: 'Handing off' };
		// Its outcome would never be reported here.
		silent = false;
		const notSilent = capture();
		optimisticInput = undefined;
		const undeclared = capture();

		assert.deepStrictEqual({ always: always?.progressLabel, notApplying, notSilent, undeclared, submissions }, {
			always: 'Handing off',
			notApplying: undefined,
			notSilent: undefined,
			undeclared: undefined,
			submissions: [{ sessionResource: 'local:/source', argument: ' to cloud' }],
		});
	});

	test('an immediate command with optimistic input runs wherever it starts in the draft, and acknowledges its draft only once it executes', async () => {
		const events: string[] = [];
		const widget = {
			viewModel: { sessionResource: URI.parse('agent-host-copilot:/source'), model: { getRequests: () => [] } },
			location: ChatAgentLocation.Chat,
			chatSlashCommandService: { executeCommand: async () => { events.push('execute'); return { preserveInput: true }; } },
			chatTipService: { recordSlashCommandUsage: () => { } },
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_tryExecuteImmediateSlashCommand(input: string, parsedInput: IParsedChatRequest, requestOptions: IChatSendRequestOptions, onWillExecuteOptimisticInput?: () => IDisposable): Promise<{ readonly executed: boolean }>;
		};
		const run = async (input: string, optimistic: boolean) => {
			const start = input.indexOf('/fork');
			const parsedInput: IParsedChatRequest = { text: input, parts: [new ChatRequestSlashCommandPart(new OffsetRange(start, start + 5), new Range(1, start + 1, 1, start + 6), forkCommand)] };
			const result = await privateMethods._tryExecuteImmediateSlashCommand.call(widget, input, parsedInput, {}, optimistic ? () => {
				events.push(`${input}: acknowledge`);
				return toDisposable(() => events.push(`${input}: settle`));
			} : undefined);
			events.push(`${input}: executed ${result.executed}`);
		};

		await run('/fork prompt', true);
		// Queued instead, it could run in an agent host that never reports its outcome.
		await run(' /fork prompt', true);
		// Without optimistic input, an immediate command still has to start the draft.
		await run(' /fork prompt', false);

		assert.deepStrictEqual(events, [
			'/fork prompt: acknowledge', 'execute', '/fork prompt: settle', '/fork prompt: executed true',
			' /fork prompt: acknowledge', 'execute', ' /fork prompt: settle', ' /fork prompt: executed true',
			' /fork prompt: executed false',
		]);
	});

	test('while its chat is idle, only a command that bypasses the request runs in the widget', async () => {
		const executed: string[] = [];
		const commands = ['clear', 'models'].map(command => ({ command, detail: '', executeImmediately: true, silent: true, bypassesRequest: command === 'clear', locations: [ChatAgentLocation.Chat] }));
		const widget = {
			viewModel: { sessionResource: URI.parse('agent-host-copilot:/source'), model: { getRequests: () => [] } },
			location: ChatAgentLocation.Chat,
			chatSlashCommandService: { executeCommand: async (command: string) => { executed.push(command); } },
			chatTipService: { recordSlashCommandUsage: () => { } },
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_tryExecuteImmediateSlashCommand(input: string, parsedInput: IParsedChatRequest, requestOptions: IChatSendRequestOptions, onWillExecuteOptimisticInput: undefined, onlyBypassingRequest: boolean): Promise<{ readonly executed: boolean }>;
		};
		for (const command of commands) {
			const text = `/${command.command}`;
			const parsedInput: IParsedChatRequest = { text, parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), command)] };
			await privateMethods._tryExecuteImmediateSlashCommand.call(widget, text, parsedInput, {}, undefined, true);
		}
		assert.deepStrictEqual(executed, ['clear']);
	});

	test('during-request execution retains attachments for a non-preserved slash command', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, disposables.add(new TestStorageService()));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IExtensionService, new TestExtensionService());
		instantiationService.stub(IChatService, new MockChatService());
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IChatAgentService, disposables.add(instantiationService.createInstance(ChatAgentService)));
		instantiationService.stub(IPromptsService, disposables.add(new MockPromptsService()));
		instantiationService.stub(IChatVariablesService, new MockChatVariablesService());

		const chatSlashCommandService = mockObject<IChatSlashCommandService>()({ _serviceBrand: undefined });
		let executedPrompt: string | undefined;
		let executedRequestOptions: IChatSendRequestOptions | undefined;
		chatSlashCommandService.getCommands.returns([{ command: 'btw', executeDuringRequest: true, silent: true }]);
		let acceptedInput: { storeToHistory: boolean | undefined; preserveFocus: boolean | undefined } | undefined;
		chatSlashCommandService.executeCommand.callsFake(async (command, prompt, _progress, _history, _location, _sessionResource, _token, requestOptions) => {
			assert.strictEqual(command, 'btw');
			assert.ok(acceptedInput);
			executedPrompt = prompt;
			executedRequestOptions = requestOptions;
		});
		instantiationService.stub(IChatSlashCommandService, chatSlashCommandService);
		const recordedSlashCommands: string[] = [];

		const pastedText = toPasteVariableEntry('Pasted text #1', 'Long pasted text');
		let hasActiveRequest = false;
		const widget = {
			viewModel: {
				sessionResource: LocalChatSessionUri.forSession('test-session'),
				model: {
					getRequests: () => [],
					hasActiveRequest: { get: () => hasActiveRequest },
				},
			},
			instantiationService,
			requestParser: instantiationService.createInstance(ChatRequestParser),
			location: ChatAgentLocation.Chat,
			_lastSelectedAgent: undefined,
			_lockedAgent: undefined,
			attachmentCapabilities: undefined,
			chatAgentService: instantiationService.get(IChatAgentService),
			chatSlashCommandService,
			chatTipService: mockObject<IChatTipService>()({
				recordSlashCommandUsage: (command: string) => recordedSlashCommands.push(command),
			}),
			input: {
				currentModeKind: ChatModeKind.Ask,
				getAttachedContext: () => ({ asArray: () => [pastedText] }),
				acceptInput(storeToHistory?: boolean, preserveFocus?: boolean): void {
					acceptedInput = { storeToHistory, preserveFocus };
				},
			},
		} as unknown as ChatWidget;

		const privateMethods = ChatWidget.prototype as unknown as {
			_getAttachedContextForConcurrentSlashCommand(preserveInput: boolean | undefined): NonNullable<IChatSendRequestOptions['attachedContext']>;
			_executeSlashCommandDuringRequest(input: string, requestOptions: IChatSendRequestOptions, storeToHistory: boolean, preserveFocus: boolean | undefined): Promise<boolean>;
		};
		// Owned /fork <prompt> input deliberately does not use preserveInput: its
		// source attachments remain part of the request both before and during an
		// active request. A true preserveInput remains an unrelated-draft path.
		const idleForkPromptContext = privateMethods._getAttachedContextForConcurrentSlashCommand.call(widget, false);
		hasActiveRequest = true;
		const activeForkPromptContext = privateMethods._getAttachedContextForConcurrentSlashCommand.call(widget, false);
		hasActiveRequest = false;
		const attachedContext = idleForkPromptContext;
		const preservedInputContext = privateMethods._getAttachedContextForConcurrentSlashCommand.call(widget, true);
		const handledWithoutActiveRequest = await privateMethods._executeSlashCommandDuringRequest.call(widget, '   /btw   keep indentation', { attachedContext }, true, true);
		hasActiveRequest = true;
		const handled = await privateMethods._executeSlashCommandDuringRequest.call(widget, '   /btw   keep indentation', { attachedContext }, true, true);

		assert.deepStrictEqual({
			handledWithoutActiveRequest,
			handled,
			executedPrompt,
			acceptedInput,
			attachedContext: executedRequestOptions?.attachedContext,
			idleForkPromptContext,
			activeForkPromptContext,
			preservedInputContext,
			recordedSlashCommands,
		}, {
			handledWithoutActiveRequest: false,
			handled: true,
			executedPrompt: 'keep indentation',
			acceptedInput: { storeToHistory: true, preserveFocus: true },
			attachedContext: [pastedText],
			idleForkPromptContext: [pastedText],
			activeForkPromptContext: [pastedText],
			preservedInputContext: [],
			recordedSlashCommands: ['btw'],
		});
	});

	test('a command that runs during a request acknowledges its optimistic input while it runs, and completes it only on success', async () => {
		const events: string[] = [];
		let fail = false;
		const sessionResource = URI.parse('local:/source');
		const command: IChatSlashData = { command: 'btw', detail: 'By the way', locations: [ChatAgentLocation.Chat], executeDuringRequest: true, silent: true, optimisticInput: { progressLabel: 'Asking' } };
		const widget = {
			viewModel: { sessionResource, model: { hasActiveRequest: { get: () => true }, getRequests: () => [] } },
			requestParser: { parseChatRequest: (_resource: URI, text: string): IParsedChatRequest => ({ text, parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, 4), new Range(1, 1, 1, 5), command)] }) },
			location: ChatAgentLocation.Chat,
			input: { currentModeKind: ChatModeKind.Ask, acceptInput: (_storeToHistory: boolean, _preserveFocus: boolean, preserveInput?: boolean) => events.push(preserveInput ? 'accept, keeping the draft' : 'accept') },
			chatSlashCommandService: { executeCommand: async () => { events.push('execute'); if (fail) { throw new Error('failed'); } } },
			chatTipService: { recordSlashCommandUsage: () => { } },
			_trackOptimisticInput: () => { events.push('acknowledge'); return toDisposable(() => events.push('end progress')); },
		} as unknown as ChatWidget;
		const privateMethods = ChatWidget.prototype as unknown as {
			_executeSlashCommandDuringRequest(input: string, requestOptions: IChatSendRequestOptions, storeToHistory: boolean, preserveFocus: boolean | undefined, optimisticInput?: IChatOptimisticInput): Promise<boolean>;
		};
		const optimisticInput: IChatOptimisticInput = { sessionResource, progressLabel: 'Asking', acknowledge: () => { }, complete: () => events.push('complete'), dispose: () => { } };

		await privateMethods._executeSlashCommandDuringRequest.call(widget, '/btw why', {}, true, false, optimisticInput);
		events.push('then a failing one');
		fail = true;
		// The caller gives the draft back by disposing the optimistic input.
		await assert.rejects(privateMethods._executeSlashCommandDuringRequest.call(widget, '/btw why', {}, true, false, optimisticInput));

		assert.deepStrictEqual(events, [
			'accept, keeping the draft', 'acknowledge', 'execute', 'complete', 'end progress',
			'then a failing one',
			'accept, keeping the draft', 'acknowledge', 'execute', 'end progress',
		]);
	});
});
