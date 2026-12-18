/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, IPromptChoice } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { ForkConversationActionId } from '../../../../../../workbench/contrib/chat/browser/actions/chatForkActions.js';
import { IChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { IChatModelReference, IChatService } from '../../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatSessionForkError, IChatSession, IChatSessionsService } from '../../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { IChatModel, IChatRequestModel } from '../../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { IChatRequestViewModel } from '../../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IOpenSessionOptions, ISessionNavigationRequest, ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService } from '../../../../../../workbench/services/sessions/browser/sessionHost.js';
import { focusedSessionHostServiceOf, ITestSessionsService, ITestSessionWithChat } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IChat, ISession } from '../../../../../../workbench/services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IForkChatOptions } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import '../../browser/agentHostForkActions.js';

const forkCommand = CommandsRegistry.getCommand(ForkConversationActionId)!;

suite('Agent Host fork actions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(multipleChats: boolean, peer = false, requestIds = ['request-1', 'request-2']) {
		const instantiationService = store.add(new TestInstantiationService());
		const sourceResource = URI.parse('agent-host-copilotcli:/source');
		const sourceChat = upcastPartial<IChat>({ resource: peer ? sourceResource.with({ fragment: 'peer' }) : sourceResource });
		const forkChat = upcastPartial<IChat>({ resource: multipleChats ? sourceResource.with({ fragment: 'fork' }) : URI.parse('agent-host-copilotcli:/fork') });
		const source = upcastPartial<ISession>({
			sessionId: 'source',
			resource: sourceResource,
			providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
			capabilities: constObservable({ supportsMultipleChats: multipleChats }),
		});
		const forkSession = upcastPartial<ISession>({ sessionId: 'fork', resource: forkChat.resource });
		const activeChat = observableValue<IChat>('activeChat', sourceChat);
		const initialActiveSession = upcastPartial<ITestSessionWithChat>({ ...source, activeChat });
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', initialActiveSession);
		const navigationRequest = observableValue<ISessionNavigationRequest | undefined>('navigationRequest', undefined);
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const started = new DeferredPromise<void>();
		const historyStarted = new DeferredPromise<void>();
		let forkAvailable = true;
		let forkGate: Promise<void> | undefined;
		let historyGate: Promise<void> | undefined;
		let forkError: Error | undefined;
		const forkCalls: { kind: string; source: URI; requestId: string | undefined }[] = [];
		const forkOptions: IForkChatOptions[] = [];
		const opens: { kind: string; resource: URI; options?: IOpenSessionOptions & { referenceChatResource?: URI; referenceSessionId?: string } }[] = [];
		const recoveryChoices: IPromptChoice[] = [];

		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override prompt(...args: Parameters<INotificationService['prompt']>) {
				recoveryChoices.push(...args[2]);
				return super.prompt(...args);
			}
		}());
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ getWidgetBySessionResource: () => undefined }));
		let historyLoad: Promise<void> | undefined;
		const loads: string[] = [];
		instantiationService.stub(IChatService, upcastPartial<IChatService>({
			getSession: () => historyLoad ? undefined : upcastPartial<IChatModel>({
				getRequests: () => requestIds.map(id => upcastPartial<IChatRequestModel>({ id })),
			}),
			acquireOrLoadSession: async resource => {
				loads.push(`load ${resource}`);
				await historyLoad;
				historyLoad = undefined;
				return upcastPartial<IChatModelReference>({ dispose: () => loads.push(`release ${resource}`) });
			},
		}));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			getSession: resource => isEqual(resource, source.resource) ? source : forkAvailable && isEqual(resource, forkChat.resource) ? forkSession : undefined,
			getSessionForChatResource: resource => isEqual(resource, sourceChat.resource) ? { session: source, chat: sourceChat } : isEqual(resource, forkChat.resource) ? { session: source, chat: forkChat } : undefined,
			onDidChangeSessions: onDidChangeSessions.event,
			forkChatInSession: async (_session, source, turnId, options) => {
				forkCalls.push({ kind: 'chat', source, requestId: turnId });
				forkOptions.push(options ?? {});
				started.complete();
				await forkGate;
				if (forkError) {
					throw forkError;
				}
				return forkChat;
			},
		}));
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [sourceChat.resource.scheme],
			getOrCreateChatSession: async () => {
				historyStarted.complete();
				await historyGate;
				return upcastPartial<IChatSession>({
					history: [{ type: 'request', id: 'request-2', prompt: 'second', participant: '' }],
				});
			},
			forkChatSession: async (source, request, _token, options) => {
				forkCalls.push({ kind: 'session', source, requestId: request?.id });
				forkOptions.push(options ?? {});
				started.complete();
				await forkGate;
				return { resource: forkChat.resource, label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } };
			},
		}));
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession,
			navigationRequest,
			openChat: async (_session, resource, options) => { opens.push({ kind: 'chat', resource, options }); },
			openChatToSide: async (_session, resource, options) => { opens.push({ kind: 'chatToSide', resource, options }); },
			openSession: async (resource, options) => { opens.push({ kind: 'session', resource, options }); },
			openSessionToSide: async (session, options) => { opens.push({ kind: 'sessionToSide', resource: session.resource, options }); },
		}));
		instantiationService.stub(IFocusedSessionHostService, focusedSessionHostServiceOf(activeSession));

		const checkpoint = upcastPartial<IChatRequestViewModel>({
			id: 'request-2',
			sessionResource: sourceChat.resource,
			message: { text: 'second', parts: [] },
		});
		return {
			source, sourceChat, forkChat, forkCalls, forkOptions, opens, recoveryChoices, started, historyStarted, activeSession, activeChat, initialActiveSession, navigationRequest, onDidChangeSessions,
			setForkGate: (gate: Promise<void>) => forkGate = gate,
			setHistoryGate: (gate: Promise<void>) => historyGate = gate,
			setForkAvailable: (available: boolean) => {
				forkAvailable = available;
				if (available) {
					onDidChangeSessions.fire({ added: [forkSession], removed: [], changed: [] });
				}
			},
			setForkError: (error: Error | undefined) => forkError = error,
			loads,
			setHistoryLoad: (load: Promise<void>) => historyLoad = load,
			run: async (toSide: boolean, slashCommand = false, title?: string, initialMessage?: { readonly text: string }) => {
				const options = toSide || title !== undefined || initialMessage !== undefined ? { ...(toSide ? { toSide: true } : {}), ...(title !== undefined ? { title } : {}), ...(initialMessage ? { initialMessage } : {}) } : undefined;
				await instantiationService.invokeFunction(
					forkCommand.handler,
					slashCommand ? sourceChat.resource : toSide ? { element: checkpoint, toSide } : checkpoint,
					slashCommand ? options : undefined,
				);
			},
		};
	}

	for (const multipleChats of [false, true]) {
		for (const peer of [false, true]) {
			for (const toSide of [false, true]) {
				test(`forks a ${peer ? 'peer' : 'main'} chat into a ${multipleChats ? 'chat' : 'session'}${toSide ? ' to the side' : ' normally'}`, async () => {
					const harness = createHarness(multipleChats, peer);
					await harness.run(toSide);

					assert.deepStrictEqual({ forks: harness.forkCalls, opens: harness.opens }, {
						forks: [{ kind: multipleChats ? 'chat' : 'session', source: harness.sourceChat.resource, requestId: multipleChats ? 'request-1' : 'request-2' }],
						opens: [{
							kind: multipleChats ? toSide ? 'chatToSide' : 'chat' : toSide ? 'sessionToSide' : 'session',
							resource: harness.forkChat.resource,
							options: multipleChats
								? { referenceChatResource: harness.sourceChat.resource }
								: toSide ? { source: 'fork', referenceSessionId: harness.source.sessionId } : { source: 'fork' },
						}],
					});
				});
			}
		}

		for (const toSide of [false, true]) {
			for (const slashCommand of [false, true]) {
				for (const destination of ['another session', 'another chat', 'the composer', 'another view', 'away and back']) {
					test(`does not open a delayed ${multipleChats ? 'chat' : 'session'} fork${toSide ? ' to the side' : ''} from ${slashCommand ? '/fork' : 'a checkpoint'} after navigating to ${destination}`, async () => {
						const harness = createHarness(multipleChats, true);
						const gate = new DeferredPromise<void>();
						harness.setForkGate(gate.p);
						const running = harness.run(toSide, slashCommand);
						await harness.started.p;
						const beforeCompletion = [...harness.opens];
						if (destination === 'another chat') {
							harness.activeChat.set(upcastPartial<IChat>({ resource: URI.parse('test:/other-chat') }), undefined);
						} else {
							harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
							if (destination === 'the composer') {
								harness.activeSession.set(undefined, undefined);
							} else if (destination !== 'another view') {
								harness.activeSession.set(upcastPartial<ITestSessionWithChat>({ sessionId: 'unrelated', resource: URI.parse('test:/unrelated') }), undefined);
								if (destination === 'away and back') {
									harness.activeSession.set(harness.initialActiveSession, undefined);
								}
							}
						}
						gate.complete();
						await running;
						await timeout(0);

						assert.deepStrictEqual({ beforeCompletion, forks: harness.forkCalls, opens: harness.opens }, {
							beforeCompletion: [],
							forks: [{ kind: multipleChats ? 'chat' : 'session', source: harness.sourceChat.resource, requestId: slashCommand ? multipleChats ? 'request-2' : undefined : multipleChats ? 'request-1' : 'request-2' }],
							opens: [],
						});
					});
				}
			}
		}

		test(`preserves later navigation while a ${multipleChats ? 'chat' : 'session'} fork prompt is submitted`, async () => {
			const harness = createHarness(multipleChats, true);
			const gate = new DeferredPromise<void>();
			harness.setForkGate(gate.p);
			const running = harness.run(false, true, undefined, { text: 'send on the fork' });
			await harness.started.p;
			harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
			gate.complete();
			await running;

			assert.deepStrictEqual({ forks: harness.forkCalls, options: harness.forkOptions, opens: harness.opens }, {
				forks: [{ kind: multipleChats ? 'chat' : 'session', source: harness.sourceChat.resource, requestId: multipleChats ? 'request-2' : undefined }],
				options: [{ initialMessage: { text: 'send on the fork' } }],
				opens: [],
			});
		});

		test(`retains the source and reports a generic initial-prompt failure from the ${multipleChats ? 'peer-chat' : 'contributed'} path`, async () => {
			const harness = createHarness(multipleChats);
			const gate = new DeferredPromise<void>();
			harness.setForkGate(gate.p);
			const running = harness.run(true, true, undefined, { text: 'keep this source draft' });
			const rejected = assert.rejects(running, /Fork failed/);
			await harness.started.p;
			await gate.error(new Error('Fork failed'));
			await rejected;

			assert.deepStrictEqual(harness.opens, []);
		});

		test(`keeps /fork navigation unchanged for a ${multipleChats ? 'chat' : 'session'}`, async () => {
			const harness = createHarness(multipleChats, true);
			await harness.run(false, true);
			await timeout(0);

			assert.deepStrictEqual({ forks: harness.forkCalls, opens: harness.opens }, {
				forks: [{ kind: multipleChats ? 'chat' : 'session', source: harness.sourceChat.resource, requestId: multipleChats ? 'request-2' : undefined }],
				opens: [{ kind: multipleChats ? 'chat' : 'session', resource: harness.forkChat.resource, options: multipleChats ? { referenceChatResource: harness.sourceChat.resource } : { source: 'fork' } }],
			});
		});
	}

	test('loads the history of a chat that is not open, and does not open the fork after navigating away meanwhile', async () => {
		const harness = createHarness(true);
		const load = new DeferredPromise<void>();
		harness.setHistoryLoad(load.p);
		const run = harness.run(false, true);
		await timeout(0);
		harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
		load.complete();
		await run;

		assert.deepStrictEqual({ loads: harness.loads, forks: harness.forkCalls, opens: harness.opens }, {
			loads: [`load ${harness.sourceChat.resource}`, `release ${harness.sourceChat.resource}`],
			forks: [{ kind: 'chat', source: harness.sourceChat.resource, requestId: 'request-2' }],
			opens: [],
		});
	});

	test('captures navigation before resolving the checkpoint history', async () => {
		const harness = createHarness(true, true);
		const gate = new DeferredPromise<void>();
		harness.setHistoryGate(gate.p);
		const running = harness.run(false);
		await harness.historyStarted.p;
		harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
		gate.complete();
		await running;

		assert.deepStrictEqual({ forks: harness.forkCalls, opens: harness.opens }, {
			forks: [{ kind: 'chat', source: harness.sourceChat.resource, requestId: 'request-1' }],
			opens: [],
		});
	});

	test('preserves later navigation while waiting for a separately forked session to appear', async () => {
		const harness = createHarness(false);
		harness.setForkAvailable(false);
		const running = harness.run(true);
		await timeout(0);
		harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
		harness.setForkAvailable(true);
		await running;

		assert.deepStrictEqual({ opens: harness.opens, hasListener: harness.onDidChangeSessions.hasListeners() }, {
			opens: [],
			hasListener: false,
		});
	});

	test('preserves navigation after /fork settles but before its deferred open', async () => {
		const harness = createHarness(false);
		await harness.run(false, true);
		harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.opens, []);
	});

	test('captures navigation independently for overlapping chat forks', async () => {
		const harness = createHarness(true);
		const firstGate = new DeferredPromise<void>();
		harness.setForkGate(firstGate.p);
		const first = harness.run(false);
		await harness.started.p;
		harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
		const secondGate = new DeferredPromise<void>();
		harness.setForkGate(secondGate.p);
		const second = harness.run(false);
		await timeout(0);
		firstGate.complete();
		await first;
		const beforeSecond = [...harness.opens];
		secondGate.complete();
		await second;

		assert.deepStrictEqual({ beforeSecond, forks: harness.forkCalls.length, opens: harness.opens }, {
			beforeSecond: [],
			forks: 2,
			opens: [{ kind: 'chat', resource: harness.forkChat.resource, options: { referenceChatResource: harness.sourceChat.resource } }],
		});
	});

	test('forwards the exact requested title when forking as a chat', async () => {
		const harness = createHarness(true, true);
		await harness.run(false, true, '  Exact fork title  ');

		assert.deepStrictEqual(harness.forkOptions, [{ title: '  Exact fork title  ' }]);
	});

	test('inspects an unknown prompt fork through the parent chat without automatically reopening or resending', async () => {
		const harness = createHarness(true, true);
		harness.setForkError(new ChatSessionForkError(harness.forkChat.resource, new Error('connection lost')));

		await assert.rejects(harness.run(false, true, undefined, { text: 'inspect before resending' }));
		const beforeInspection = [...harness.opens];
		harness.navigationRequest.set({ token: CancellationToken.None }, undefined);
		await harness.recoveryChoices[0]?.run();

		assert.deepStrictEqual({
			beforeInspection,
			choices: harness.recoveryChoices.map(choice => choice.label),
			forks: harness.forkCalls,
			opens: harness.opens,
		}, {
			beforeInspection: [],
			choices: ['Inspect Target'],
			forks: [{ kind: 'chat', source: harness.sourceChat.resource, requestId: 'request-2' }],
			opens: [{ kind: 'chat', resource: harness.forkChat.resource, options: { referenceChatResource: harness.sourceChat.resource } }],
		});
	});

	test('uses the last reported request when /fork runs while the source is streaming', async () => {
		const harness = createHarness(true, true, ['completed-turn', 'streaming-turn']);
		await harness.run(false, true);

		assert.deepStrictEqual({ forks: harness.forkCalls, opens: harness.opens }, {
			forks: [{ kind: 'chat', source: harness.sourceChat.resource, requestId: 'streaming-turn' }],
			opens: [{ kind: 'chat', resource: harness.forkChat.resource, options: { referenceChatResource: harness.sourceChat.resource } }],
		});
	});

	test('falls back to the contributed fork when a multiple-chat source has no request history', async () => {
		const harness = createHarness(true, true, []);
		await harness.run(false, true);
		await timeout(0);

		assert.deepStrictEqual({ forks: harness.forkCalls, opens: harness.opens }, {
			forks: [{ kind: 'session', source: harness.sourceChat.resource, requestId: undefined }],
			opens: [{ kind: 'session', resource: harness.forkChat.resource, options: { source: 'fork' } }],
		});
	});

	test('opens a separately forked session without a reference chat, so a chat window source does not host it (follow-up of #347086)', async () => {
		const harness = createHarness(false);
		await harness.run(true);

		assert.deepStrictEqual(harness.opens.map(open => ({ kind: open.kind, hasReferenceChat: !!(open.options as { referenceChatResource?: unknown } | undefined)?.referenceChatResource })), [
			{ kind: 'sessionToSide', hasReferenceChat: false },
		]);
	});

	test('waits for a separately forked session to appear before opening beside the source', async () => {
		const harness = createHarness(false);
		harness.setForkAvailable(false);
		const running = harness.run(true);
		await timeout(0);
		const waiting = { opens: [...harness.opens], hasListener: harness.onDidChangeSessions.hasListeners() };
		harness.setForkAvailable(true);
		await running;

		assert.deepStrictEqual({ waiting, opens: harness.opens, hasListener: harness.onDidChangeSessions.hasListeners() }, {
			waiting: { opens: [], hasListener: true },
			opens: [{ kind: 'sessionToSide', resource: harness.forkChat.resource, options: { source: 'fork', referenceSessionId: harness.source.sessionId } }],
			hasListener: false,
		});
	});
});
