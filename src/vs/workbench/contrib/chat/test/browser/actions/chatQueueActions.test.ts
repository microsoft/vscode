/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getActiveDocument } from '../../../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { OS } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { EditorContextKeys } from '../../../../../../editor/common/editorContextKeys.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { isISubmenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { KeybindingsRegistry } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeybindingResolver } from '../../../../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IChatAcceptInputOptions, IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { ChatAskInSideChatAction, ChatDiscardSuggestedRequestAction, ChatDismissSuggestedRequestAction, ChatEditSuggestedRequestAction, ChatQueueSuggestedRequestAction, ChatQueueMessageAction, ChatSteerWithMessageAction, ChatTakeSuggestedRequestIntoInputAction, registerChatQueueActions } from '../../../browser/actions/chatQueueActions.js';
import { ChatSuggestedRequestService } from '../../../browser/sessionObserver/chatSuggestedRequestService.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatSideChatService } from '../../../common/chatSideChatService.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';
import { ChatViewModelItem, IChatRequestViewModel, IChatSuggestedRequestViewModel, IChatViewModel } from '../../../common/model/chatViewModel.js';
import { ChatRequestQueueKind } from '../../../common/chatService/chatService.js';
import { IChatSuggestedRequestService } from '../../../common/sessionObserver/chatSessionObserver.js';

// Register actions once so the keybindings appear in KeybindingsRegistry.
registerChatQueueActions();

suite('Queue/Steer keybinding resolution', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function buildResolverForCommands(commandIds: string[]): KeybindingResolver {
		const items: ResolvedKeybindingItem[] = [];
		for (const item of KeybindingsRegistry.getDefaultKeybindingsForOS(OS)) {
			if (!item.command || !commandIds.includes(item.command) || !item.keybinding) {
				continue;
			}
			const resolved = USLayoutResolvedKeybinding.resolveKeybinding(item.keybinding, OS)[0];
			items.push(new ResolvedKeybindingItem(resolved, item.command, item.commandArgs, item.when ?? undefined, true, null, false));
		}
		return new KeybindingResolver(items, [], () => { });
	}

	function lookupForConfig(defaultAction: 'steer' | 'queue', preparing = false) {
		const config = new TestConfigurationService({ [ChatConfiguration.RequestQueueingDefaultAction]: defaultAction });
		const ctxService = new ContextKeyService(config);
		// Simulate the chat input being focused with a request in progress, like the picker does.
		const overlay = ctxService.createOverlay([
			[ChatContextKeys.inputHasText.key, true],
			[ChatContextKeys.inChatInput.key, true],
			[ChatContextKeys.requestInProgress.key, true],
			[ChatContextKeys.transcriptProgressActive.key, preparing],
		]);
		const resolver = buildResolverForCommands([ChatQueueMessageAction.ID, ChatSteerWithMessageAction.ID]);
		return {
			result: {
				queue: resolver.lookupPrimaryKeybinding(ChatQueueMessageAction.ID, overlay, true)?.resolvedKeybinding?.getDispatchChords()[0] ?? null,
				steer: resolver.lookupPrimaryKeybinding(ChatSteerWithMessageAction.ID, overlay, true)?.resolvedKeybinding?.getDispatchChords()[0] ?? null,
			},
			dispose: () => ctxService.dispose(),
		};
	}

	test('with default=steer, Enter steers and Alt+Enter queues', () => {
		const { result, dispose } = lookupForConfig('steer');
		disposables.add(toDisposable(() => dispose()));
		assert.deepStrictEqual(result, { queue: 'alt+Enter', steer: 'Enter' });
	});

	test('with default=queue, Enter queues and Alt+Enter steers', () => {
		const { result, dispose } = lookupForConfig('queue');
		disposables.add(toDisposable(() => dispose()));
		assert.deepStrictEqual(result, { queue: 'Enter', steer: 'alt+Enter' });
	});

	test('preparation disables Enter and Alt+Enter queueing for either default', () => {
		for (const defaultAction of ['steer', 'queue'] as const) {
			const { result, dispose } = lookupForConfig(defaultAction, true);
			try {
				assert.deepStrictEqual(result, { queue: null, steer: null });
			} finally {
				dispose();
			}
		}
	});

	test('Tab Moves Focus leaves Tab available for navigation but still allows dismissing a draft', () => {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		const ids = [ChatTakeSuggestedRequestIntoInputAction.ID, ChatDismissSuggestedRequestAction.ID];
		const resolver = buildResolverForCommands(ids);
		assert.deepStrictEqual([false, true].map(tabMovesFocus => {
			const overlay = context.createOverlay([
				[ChatContextKeys.hasSuggestedRequest.key, true], [ChatContextKeys.inChatInput.key, true],
				[EditorContextKeys.tabMovesFocus.key, tabMovesFocus],
			]);
			return ids.map(id => resolver.lookupPrimaryKeybinding(id, overlay, true)?.resolvedKeybinding?.getDispatchChords()[0]);
		}), [['Tab', 'Escape'], [undefined, 'Escape']]);
	});

	test('attachment-only busy inputs expose contributed send options without changing the default menu', () => {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		const submenu = MenuRegistry.getMenuItems(MenuId.ChatExecute).find(item => isISubmenuItem(item) && item.submenu === MenuId.ChatExecuteQueue);
		assert.ok(submenu);
		const visible = [false, true].map(hasSecondaryActions => {
			const overlay = context.createOverlay([
				[ChatContextKeys.inputHasText.key, false],
				[ChatContextKeys.inputHasSendableContent.key, true],
				[ChatContextKeys.requestInProgress.key, true],
				[ChatContextKeys.transcriptProgressActive.key, false],
				[ChatContextKeys.hasSecondaryExecuteActions.key, hasSecondaryActions],
			]);
			return overlay.contextMatchesRules(submenu.when);
		});
		assert.deepStrictEqual(visible, [false, true]);
	});
});

suite('ChatSteerWithMessageAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function run(isHiddenFromTranscript: boolean, preparing = false, action = new ChatSteerWithMessageAction()): ChatRequestQueueKind | undefined {
		const store = disposables.add(new DisposableStore());
		const instantiationService = store.add(new TestInstantiationService());
		let queue: ChatRequestQueueKind | undefined;
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: upcastPartial<IChatWidget>({
				isTranscriptProgressActive: preparing,
				getInput: () => 'follow up',
				acceptInput: async (_query, options) => {
					queue = options?.queue;
					return undefined;
				},
				viewModel: upcastPartial<IChatViewModel>({
					model: upcastPartial<IChatModel>({
						requestInProgress: constObservable(true),
						lastRequest: upcastPartial<IChatRequestModel>({ isHiddenFromTranscript }),
					}),
				}),
			}),
		}));
		// Sent-request edits are routed through the submit command, which carries the queue option.
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
			executeCommand: async (_command: string, ...args: unknown[]) => {
				queue = (args[0] as { acceptInputOptions?: IChatAcceptInputOptions } | undefined)?.acceptInputOptions?.queue;
			},
		}));

		instantiationService.invokeFunction(accessor => action.run(accessor));
		return queue;
	}

	test('queues behind a hidden active request instead of steering it', () => {
		assert.deepStrictEqual({
			hidden: run(true),
			visible: run(false),
		}, {
			hidden: ChatRequestQueueKind.Queued,
			visible: ChatRequestQueueKind.Steering,
		});
	});

	test('direct queue and steer commands cannot dispatch during preparation', () => {
		assert.deepStrictEqual({
			steer: run(false, true),
			queue: run(false, true, new ChatQueueMessageAction()),
		}, { steer: undefined, queue: undefined });
	});

	for (const [label, createAction, activeOptions] of [
		['queue', () => new ChatQueueMessageAction(), { queue: ChatRequestQueueKind.Queued }],
		['steer', () => new ChatSteerWithMessageAction(), { queue: ChatRequestQueueKind.Steering }],
	] as const) {
		for (const requestInProgress of [false, true]) {
			test(`${requestInProgress ? 'active-turn' : 'idle'} ${label} action routes sent edits through submit and keeps pending edits direct`, async () => {
				for (const pendingKind of [undefined, ChatRequestQueueKind.Queued] as const) {
					const store = disposables.add(new DisposableStore());
					const instantiationService = store.add(new TestInstantiationService());
					const submitted: Array<{ command: string; args: unknown[] }> = [];
					const accepted: Array<IChatAcceptInputOptions | undefined> = [];
					const widget = upcastPartial<IChatWidget>({
						isTranscriptProgressActive: false,
						getInput: () => 'edited message',
						acceptInput: async (_query?: string, options?: IChatAcceptInputOptions) => {
							accepted.push(options);
							return undefined;
						},
						viewModel: upcastPartial<IChatViewModel>({
							editing: upcastPartial<IChatRequestViewModel>({ id: 'req-1', pendingKind }),
							model: upcastPartial<IChatModel>({
								requestInProgress: constObservable(requestInProgress),
								requestNeedsInput: constObservable(undefined),
								lastRequest: upcastPartial<IChatRequestModel>({ isHiddenFromTranscript: false }),
							}),
						}),
					});
					instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: widget }));
					instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
						executeCommand: async (command: string, ...args: unknown[]) => {
							submitted.push({ command, args });
						},
					}));

					await instantiationService.invokeFunction(accessor => createAction().run(accessor));

					const expectedOptions = requestInProgress ? activeOptions : undefined;
					if (pendingKind === undefined) {
						assert.deepStrictEqual({ accepted, submitted }, {
							accepted: [],
							submitted: [{ command: 'workbench.action.chat.submit', args: [{ widget, acceptInputOptions: expectedOptions }] }],
						});
					} else {
						assert.deepStrictEqual({ accepted, submitted }, {
							accepted: [expectedOptions],
							submitted: [],
						});
					}
				}
			});
		}
	}
});

suite('ChatAskInSideChatAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { canAsk?: boolean; askFails?: boolean; preparing?: boolean } = {}) {
		const store = disposables.add(new DisposableStore());
		const instantiationService = store.add(new TestInstantiationService());
		const sessionResource = URI.parse('test:///chat/source');

		let input = 'what about this?';
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: upcastPartial<IChatWidget>({
				isTranscriptProgressActive: options.preparing,
				domNode: getActiveDocument().createElement('div'),
				inputEditor: { getDomNode: () => null } as ICodeEditor,
				getInput: () => input,
				setInput: (value?: string) => { input = value ?? ''; },
				viewModel: upcastPartial<IChatViewModel>({ model: upcastPartial<IChatModel>({ sessionResource }) }),
			}),
		}));

		const asked: string[] = [];
		instantiationService.stub(IChatSideChatService, upcastPartial<IChatSideChatService>({
			canAskInSideChat: () => options.canAsk ?? true,
			askInSideChat: async (resource, query) => {
				if (options.askFails) {
					asked.push('failed');
					throw new Error('nope');
				}
				asked.push(`${resource.toString()}:${query}`);
			},
		}));
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(ILogService, new NullLogService());

		const action = new ChatAskInSideChatAction();
		return {
			run: () => instantiationService.invokeFunction(accessor => action.run(accessor)),
			asked,
			sessionResource,
			getInput: () => input,
		};
	}

	test('delegates the composed message to the side chat service and clears the input', async () => {
		const { run, asked, sessionResource, getInput } = setup();

		await run();

		assert.deepStrictEqual({ asked, input: getInput() }, {
			asked: [`${sessionResource.toString()}:what about this?`],
			input: '',
		});
	});

	test('preparation preserves the draft without starting a side chat', async () => {
		const { run, asked, getInput } = setup({ preparing: true });
		await run();
		assert.deepStrictEqual({ asked, input: getInput() }, { asked: [], input: 'what about this?' });
	});

	test('restores the composed message when the side chat cannot be created', async () => {
		const { run, asked, getInput } = setup({ askFails: true });

		await run();

		assert.deepStrictEqual({ asked, input: getInput() }, {
			asked: ['failed'],
			input: 'what about this?',
		});
	});

	test('does nothing but warn when no provider supports the conversation', async () => {
		const { run, asked, getInput } = setup({ canAsk: false });

		await run();

		assert.deepStrictEqual({ asked, input: getInput() }, {
			asked: [],
			input: 'what about this?',
		});
	});
});

suite('Suggested request actions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('queue targets only its row and leaves the draft available on blocked and rejected submissions', async () => {
		const session = URI.parse('test:///chat');
		const drafts = store.add(new ChatSuggestedRequestService());
		const draft = { id: 'd1', session, text: 'Run tests', label: 'Suggested', createdAt: 0 };
		drafts.setSuggestedRequest(draft);
		const viewModel = upcastPartial<IChatViewModel>({ sessionResource: session });
		const row = upcastPartial<IChatSuggestedRequestViewModel>({ kind: 'suggestedRequest', id: draft.id, text: draft.text, sessionResource: session });
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatSuggestedRequestService, drafts);
		const sends: unknown[] = [];
		const widget = upcastPartial<IChatWidget>({
			viewModel,
			acceptInput: async (query, options) => {
				sends.push([query, options?.suggestedRequestId, options?.queue, options?.preserveInput]);
				if (sends.length === 2) {
					throw new Error('Rejected');
				}
				return undefined;
			},
		});
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ getAllWidgets: () => [], getWidgetBySessionResource: () => widget }));
		const run = () => instantiationService.invokeFunction(accessor => new ChatQueueSuggestedRequestAction().run(accessor, row));
		await run();
		await assert.rejects(run(), /Rejected/);
		const expected = [draft.text, draft.id, ChatRequestQueueKind.Queued, true];
		assert.deepStrictEqual({ sends, pending: drafts.getSuggestedRequests(session), editing: drafts.editingSuggestedRequest(session) }, { sends: [expected, expected], pending: [draft], editing: undefined });
	});

	test('a row\'s actions target the widget that shows the row when two widgets show its chat', () => {
		const session = URI.parse('test:///chat');
		const drafts = store.add(new ChatSuggestedRequestService());
		drafts.setSuggestedRequest({ id: 'd1', session, text: 'Run tests', label: 'Suggested', createdAt: 0 });
		const row = upcastPartial<IChatSuggestedRequestViewModel>({ kind: 'suggestedRequest', id: 'd1', text: 'Run tests', sessionResource: session });
		const taken: string[] = [];
		const widget = (name: string, items: ChatViewModelItem[]) => upcastPartial<IChatWidget>({
			viewModel: upcastPartial<IChatViewModel>({ sessionResource: session, getItems: () => items }),
			takeSuggestedRequestIntoInput: id => { taken.push(`${name}:${id}`); },
		});
		// Each widget renders its own row for the same draft.
		const first = widget('first', [{ ...row }]);
		const second = widget('second', [row]);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatSuggestedRequestService, drafts);
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ getAllWidgets: () => [first, second], getWidgetBySessionResource: () => first }));
		instantiationService.invokeFunction(accessor => new ChatEditSuggestedRequestAction().run(accessor, row));
		assert.deepStrictEqual(taken, ['second:d1']);
	});

	test('Discard on the draft\'s row reports it dismissed with no reason', () => {
		const resolved: unknown[] = [];
		const instantiationService = new TestInstantiationService();
		instantiationService.stub(IChatSuggestedRequestService, upcastPartial<IChatSuggestedRequestService>({
			getSuggestedRequest: id => ({ id, session: URI.parse('test://session'), text: 'Run the tests', label: 'Suggested', createdAt: 0 }),
			resolveSuggestedRequest: (...args: unknown[]) => { resolved.push(args); },
		}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ getAllWidgets: () => [], getWidgetBySessionResource: () => undefined }));
		const row = upcastPartial<IChatSuggestedRequestViewModel>({ kind: 'suggestedRequest', id: 'd1', text: 'Run the tests' });
		// A queued request is no draft, even with a draft's id.
		instantiationService.invokeFunction(accessor => new ChatDiscardSuggestedRequestAction().run(accessor, { id: 'd1', message: 'Run the tests', pendingKind: ChatRequestQueueKind.Queued }));
		instantiationService.invokeFunction(accessor => new ChatDiscardSuggestedRequestAction().run(accessor, row));
		assert.deepStrictEqual(resolved, [['d1', 'discarded']]);
	});
});
