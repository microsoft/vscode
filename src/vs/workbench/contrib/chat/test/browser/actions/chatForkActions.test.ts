/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { OffsetRange } from '../../../../../../editor/common/core/ranges/offsetRange.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService, IPromptChoice } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IAgentSessionsService } from '../../../browser/agentSessions/agentSessionsService.js';
import { captureForkPromptSourceInput, ForkConversationAction, IForkConversationOptions } from '../../../browser/actions/chatForkActions.js';
import { ChatDynamicVariableModel } from '../../../browser/attachments/chatDynamicVariables.js';
import { IDynamicVariable } from '../../../common/attachments/chatVariables.js';
import { ChatViewPaneTarget, IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { IChatPetService } from '../../../browser/chatPetService.js';
import { ChatSlashCommandsContribution } from '../../../browser/chatSlashCommands.js';
import { IChatEditorOptions } from '../../../browser/widgetHosts/editor/chatEditor.js';
import { IChatModelReference, IChatService } from '../../../common/chatService/chatService.js';
import { ChatSessionForkError, getChatSessionInitialMessageVariables, IChatSession, IChatSessionItem, IChatSessionRequestHistoryItem, IChatSessionsService } from '../../../common/chatSessionsService.js';
import { ChatAgentLocation, SessionTypeSelectionReason } from '../../../common/constants.js';
import { IChatModel, IChatRequestModel, ISerializableChatData } from '../../../common/model/chatModel.js';
import { IChatRequestViewModel, IChatViewModel } from '../../../common/model/chatViewModel.js';
import { IChatAgentService } from '../../../common/participants/chatAgents.js';
import { IChatSlashCallback, IChatSlashCommandService, IChatSlashData } from '../../../common/participants/chatSlashCommands.js';
import { ChatRequestSlashCommandPart, IParsedChatRequest } from '../../../common/requestParser/chatParserTypes.js';

class TestForkConversationAction extends ForkConversationAction {
	openForkedSession(instantiationService: TestInstantiationService, parentSessionResource: URI, forkedSessionResource: URI, options?: IForkConversationOptions): Promise<void> {
		return this._openForkedSession(instantiationService, parentSessionResource, forkedSessionResource, options);
	}
}

suite('ForkConversationAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('rebases and deduplicates fork prompt variables', () => {
		const variables = getChatSessionInitialMessageVariables({
			text: 'prompt',
			textOffset: 13,
			requestOptions: {
				attachedContext: [
					{ id: 'text', name: 'text', kind: 'generic', value: URI.parse('file:///text'), range: { start: 13, endExclusive: 19 } },
					{ id: 'prefix', name: 'prefix', kind: 'generic', value: URI.parse('file:///prefix'), range: { start: 2, endExclusive: 7 } },
				],
				resolvedVariables: [
					{ id: 'text', name: 'text', kind: 'generic', value: URI.parse('file:///text'), range: { start: 13, endExclusive: 19 } },
					{ id: 'image', name: 'image', kind: 'generic', value: URI.parse('file:///image') },
				],
			},
		});

		assert.deepStrictEqual(variables.map(variable => ({ id: variable.id, range: variable.range })), [
			{ id: 'text', range: { start: 0, endExclusive: 6 } },
			{ id: 'prefix', range: undefined },
			{ id: 'image', range: undefined },
		]);
	});

	test('retains target identity and original cause for unknown prompt forks', () => {
		const target = URI.parse('contributed:/source#fork');
		const cause = new Error('connection lost');
		const error = new ChatSessionForkError(target, cause);
		assert.deepStrictEqual({
			target: error.target,
			cause: error.cause,
		}, { target, cause });
	});

	test('offers fork presentations and sends any argument as the fork prompt', async () => {
		let forkCommand: IChatSlashCallback | undefined;
		let forkData: IChatSlashData | undefined;
		const commandCalls: { readonly options: unknown }[] = [];
		const slashCommandService = new class extends mock<IChatSlashCommandService>() {
			override registerSlashCommand(data: IChatSlashData, callback: IChatSlashCallback) {
				if (data.command === 'fork') {
					forkData = data;
					forkCommand = callback;
				}
				return Disposable.None;
			}
		}();
		const commandService = upcastPartial<ICommandService>({
			executeCommand: async (_commandId: string, _resource: URI, options?: unknown) => {
				commandCalls.push({ options });
			},
		});
		const configurationService = new TestConfigurationService();
		disposables.add(new ChatSlashCommandsContribution(
			slashCommandService, commandService, new class extends mock<IChatAgentService>() { }(),
			disposables.add(new TestInstantiationService()), new class extends mock<IAgentSessionsService>() { }(),
			new class extends mock<IChatService>() { }(), configurationService, new class extends mock<IChatWidgetService>() { }(),
			new class extends mock<IAgentHostService>() { }(), new class extends mock<IAgentHostUntitledProvisionalSessionService>() { }(),
			new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() { }(), new class extends mock<IWorkspaceContextService>() { }(),
			new class extends mock<IChatPetService>() { }(), new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = false; }(),
			new class extends mock<IAgentHostConnectionsService>() { }(),
		));
		assert.deepStrictEqual(forkData?.completionVariants?.map(variant => [variant.label, variant.insertText, variant.argumentHint, variant.executeImmediately, variant.detail ?? forkData?.detail]), [
			['/fork', '', undefined, true, 'Fork conversation into a new chat session'],
			['/fork <prompt>', '/fork ', 'prompt', undefined, 'Fork conversation and send a prompt'],
		]);

		const resource = URI.parse('agent-host-copilot:/source');
		assert.ok(forkCommand);
		await forkCommand('line one\nline two', { report: () => { } }, [], ChatAgentLocation.Chat, resource, CancellationToken.None, {
			attachedContext: [],
		}, { input: '/fork   line one\nline two' });
		await forkCommand('prompt is plain text', { report: () => { } }, [], ChatAgentLocation.Chat, resource, CancellationToken.None, undefined, { input: '/fork prompt is plain text' });
		await forkCommand('', { report: () => { } }, [], ChatAgentLocation.Chat, resource, CancellationToken.None, undefined, { input: '/fork   ' });
		await forkCommand('ignored text', { report: () => { } }, [], ChatAgentLocation.Chat, URI.parse('contributed:/source'), CancellationToken.None, undefined, { input: '/fork ignored text' });

		assert.deepStrictEqual(commandCalls.map(call => call.options), [
			{ initialMessage: { text: 'line one\nline two', textOffset: 8, requestOptions: { attachedContext: [], resolvedVariables: undefined } } },
			{ initialMessage: { text: 'prompt is plain text', textOffset: 6, requestOptions: undefined } },
			undefined,
			undefined,
		]);
	});

	test('a fork prompt with an unknown outcome settles without returning the prompt', async () => {
		let forkCommand: IChatSlashCallback | undefined;
		let failure: Error | undefined;
		const slashCommandService = new class extends mock<IChatSlashCommandService>() {
			override registerSlashCommand(data: IChatSlashData, callback: IChatSlashCallback) {
				if (data.command === 'fork') {
					forkCommand = callback;
				}
				return Disposable.None;
			}
		}();
		const commandService = upcastPartial<ICommandService>({
			executeCommand: async () => { throw failure; },
		});
		disposables.add(new ChatSlashCommandsContribution(
			slashCommandService, commandService, new class extends mock<IChatAgentService>() { }(),
			disposables.add(new TestInstantiationService()), new class extends mock<IAgentSessionsService>() { }(),
			new class extends mock<IChatService>() { }(), new TestConfigurationService(), new class extends mock<IChatWidgetService>() { }(),
			new class extends mock<IAgentHostService>() { }(), new class extends mock<IAgentHostUntitledProvisionalSessionService>() { }(),
			new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() { }(), new class extends mock<IWorkspaceContextService>() { }(),
			new class extends mock<IChatPetService>() { }(), new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = false; }(),
			new class extends mock<IAgentHostConnectionsService>() { }(),
		));
		const resource = URI.parse('agent-host-copilot:/source');
		const run = async (error: Error) => {
			failure = error;
			return forkCommand!('prompt', { report: () => { } }, [], ChatAgentLocation.Chat, resource, CancellationToken.None, undefined, { input: '/fork prompt' })
				.then(result => result, (rejected: Error) => rejected.message);
		};

		assert.deepStrictEqual({
			unknownOutcome: await run(new ChatSessionForkError(URI.parse('agent-host-copilot:/source#fork'), new Error('connection lost'))),
			notCreated: await run(new Error('The fork could not be created')),
		}, {
			unknownOutcome: { followUp: [], preserveInput: true },
			notCreated: 'The fork could not be created',
		});
	});

	test('fork prompt source input retains the source chat until the fork outcome is known', () => {
		// Opening the fork releases the source chat, which persists its draft
		// when no reference remains. The captured input must outlive that release.
		const inputText = '/fork keep the source alive';
		const state = observableValue('sourceInput', { inputText, attachments: [] });
		const events: string[] = [];
		const widget = {
			viewModel: {
				sessionResource: URI.parse('agent-host-copilot:/source'),
				model: {
					inputModel: {
						state,
						setState: (change: Partial<ReturnType<typeof state.get>>) => {
							events.push(`setState ${JSON.stringify(change)}`);
							state.set({ ...state.get(), ...change }, undefined);
						},
					},
				},
			},
			getInput: () => state.get().inputText,
			input: { attachmentModel: { get attachments() { return state.get().attachments; } } },
			parsedInput: upcastPartial<IParsedChatRequest>({
				parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, 5), new Range(1, 1, 1, 6), { command: 'fork', detail: 'Fork', locations: [ChatAgentLocation.Chat] })],
			}),
		} as unknown as IChatWidget;
		const chatService = upcastPartial<IChatService>({
			acquireExistingSession: (resource: URI) => {
				events.push(`acquire ${resource.toString()}`);
				return upcastPartial<IChatModelReference>({ dispose: () => { events.push('release'); } });
			},
		});

		const succeeded = captureForkPromptSourceInput(widget, chatService)!;
		events.push('fork succeeded');
		succeeded.clear();
		succeeded.dispose();
		const succeededState = state.get();

		state.set({ inputText, attachments: [] }, undefined);
		const failed = captureForkPromptSourceInput(widget, chatService)!;
		events.push('fork failed');
		failed.dispose();
		failed.dispose();

		assert.deepStrictEqual({ events, succeededState, failedState: state.get() }, {
			events: [
				'acquire agent-host-copilot:/source',
				'fork succeeded',
				'setState {"inputText":"","attachments":[]}',
				'release',
				'acquire agent-host-copilot:/source',
				'fork failed',
				'release',
			],
			succeededState: { inputText: '', attachments: [] },
			failedState: { inputText, attachments: [] },
		});
	});

	test('an acknowledged fork prompt clears at once and returns only to an empty composer when the fork fails', () => {
		const inputText = '/fork acknowledge me';
		const state = observableValue('sourceInput', { inputText, attachments: [] as unknown[], contrib: {} as Record<string, unknown> });
		const composer = { attachmentModel: { get attachments() { return state.get().attachments; } } };
		// The references in the composer's editor, which reach its input model only after a delay.
		let editorReferences: IDynamicVariable[] = [];
		const widget = {
			viewModel: {
				sessionResource: URI.parse('agent-host-copilot:/source'),
				model: { inputModel: { state, setState: (change: Partial<ReturnType<typeof state.get>>) => state.set({ ...state.get(), ...change, contrib: { ...state.get().contrib, ...change.contrib } }, undefined) } },
			},
			getInput: () => state.get().inputText,
			getContrib: (id: string) => id === ChatDynamicVariableModel.ID ? { variables: editorReferences } : undefined,
			supportsFileReferences: true,
			input: composer,
			inputPart: composer,
			parsedInput: upcastPartial<IParsedChatRequest>({
				parts: [new ChatRequestSlashCommandPart(new OffsetRange(0, 5), new Range(1, 1, 1, 6), { command: 'fork', detail: 'Fork', locations: [ChatAgentLocation.Chat] })],
			}),
		} as unknown as IChatWidget;
		const chatService = upcastPartial<IChatService>({ acquireExistingSession: () => upcastPartial<IChatModelReference>({ dispose: () => { } }) });
		const observed: { readonly case: string; readonly whilePending: string; readonly settled: string; readonly references: readonly string[] | undefined }[] = [];
		const settle = (name: string, outcome: (input: NonNullable<ReturnType<typeof captureForkPromptSourceInput>>) => void) => {
			state.set({ inputText, attachments: [], contrib: {} }, undefined);
			const input = captureForkPromptSourceInput(widget, chatService)!;
			input.acknowledge();
			const whilePending = state.get().inputText;
			outcome(input);
			input.dispose();
			const references = state.get().contrib[ChatDynamicVariableModel.ID] as IDynamicVariable[] | undefined;
			observed.push({ case: name, whilePending, settled: state.get().inputText, references: references?.map(reference => reference.id) });
		};

		settle('succeeded', input => input.clear());
		settle('failed', () => { });
		editorReferences = [{ id: 'vscode.file', fullName: 'a.ts', range: new Range(1, 7, 1, 15), data: URI.file('/a.ts') }];
		settle('failed with a reference newer than its draft', () => { });
		editorReferences = [];
		settle('failed after a new draft', () => state.set({ ...state.get(), inputText: 'next prompt' }, undefined));
		settle('failed after a later fork was acknowledged', () => {
			state.set({ ...state.get(), inputText: '/fork later' }, undefined);
			const later = captureForkPromptSourceInput(widget, chatService)!;
			later.acknowledge();
			later.clear();
		});
		settle('succeeded after the same prompt was typed again', input => {
			state.set({ ...state.get(), inputText }, undefined);
			input.clear();
		});
		settle('failed after its widget closed', () => { (widget as { input: unknown }).input = undefined; });
		// Submitted from an inline request edit: the composer's own draft is not the fork's.
		(widget as { input: unknown }).input = { attachmentModel: { attachments: [] } };
		settle('from an inline edit', input => input.clear());

		assert.deepStrictEqual(observed, [
			{ case: 'succeeded', whilePending: '', settled: '', references: [] },
			{ case: 'failed', whilePending: '', settled: inputText, references: [] },
			{ case: 'failed with a reference newer than its draft', whilePending: '', settled: inputText, references: ['vscode.file'] },
			{ case: 'failed after a new draft', whilePending: '', settled: 'next prompt', references: [] },
			{ case: 'failed after a later fork was acknowledged', whilePending: '', settled: '', references: [] },
			{ case: 'succeeded after the same prompt was typed again', whilePending: '', settled: inputText, references: [] },
			{ case: 'failed after its widget closed', whilePending: '', settled: inputText, references: [] },
			{ case: 'from an inline edit', whilePending: inputText, settled: '', references: undefined },
		]);
	});

	test('retains the created target when opening an initial-message fork fails', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('agent-host-copilot:/source');
		const target = URI.parse('agent-host-copilot:/source#fork');
		const cause = new Error('Unable to open the new chat');
		let creations = 0;
		let openings = 0;
		instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			forkChatSession: async () => {
				creations++;
				return { resource: target, label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } };
			},
		}));
		const action = new class extends ForkConversationAction {
			protected override async _openForkedSession(): Promise<void> {
				openings++;
				throw cause;
			}
		};
		await assert.rejects(
			instantiationService.invokeFunction(accessor => action.run(accessor, source, { initialMessage: { text: 'new prompt' } })),
			error => {
				assert.ok(error instanceof ChatSessionForkError);
				assert.deepStrictEqual({ target: error.target, cause: error.cause, creations, openings }, { target, cause, creations: 1, openings: 1 });
				return true;
			},
		);
	});

	test('offers target inspection for an unknown transport outcome without restoring or resending the prompt', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('agent-host-copilot:/source');
		const target = source.with({ fragment: 'fork' });
		const failure = new ChatSessionForkError(target, new Error('connection lost'));
		const choices: IPromptChoice[] = [];
		const prompts: string[] = [];
		const errors: string[] = [];
		const opens: URI[] = [];
		let creations = 0;
		instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override prompt(...args: Parameters<INotificationService['prompt']>) {
				prompts.push(String(args[1]));
				choices.push(...args[2]);
				return super.prompt(...args);
			}
			override error(...args: Parameters<TestNotificationService['error']>) {
				errors.push(String(args[0]));
				return super.error(...args);
			}
		}());
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			forkChatSession: async () => {
				creations++;
				throw failure;
			},
		}));
		const action = new class extends ForkConversationAction {
			protected override async _openForkedSession(_instantiationService: IInstantiationService, _source: URI, target: URI): Promise<void> {
				opens.push(target);
			}
		};
		await assert.rejects(
			instantiationService.invokeFunction(accessor => action.run(accessor, source, { initialMessage: { text: 'new prompt' } })),
			error => error === failure,
		);
		const beforeInspection = [...opens];
		await choices[0]?.run();

		assert.deepStrictEqual({ beforeInspection, choices: choices.map(choice => choice.label), creations, opens, prompts, errors }, {
			beforeInspection: [],
			choices: ['Inspect Target'],
			creations: 1,
			opens: [target],
			prompts: ['The fork request outcome is unknown: connection lost. Inspect the target before sending the prompt again.'],
			errors: [],
		});
	});

	test('reports a failure to inspect the target instead of silently doing nothing', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('agent-host-copilot:/source');
		const target = source.with({ fragment: 'fork' });
		const failure = new ChatSessionForkError(target, new Error('connection lost'));
		const choices: IPromptChoice[] = [];
		const errors: string[] = [];
		instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override prompt(...args: Parameters<INotificationService['prompt']>) {
				choices.push(...args[2]);
				return super.prompt(...args);
			}
			override error(...args: Parameters<TestNotificationService['error']>) {
				errors.push(String(args[0]));
				return super.error(...args);
			}
		}());
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			forkChatSession: async () => {
				throw failure;
			},
		}));
		const action = new class extends ForkConversationAction {
			protected override async _openForkedSession(): Promise<void> {
				throw new Error('The forked chat did not appear, so it was most likely never created.');
			}
		};
		await assert.rejects(
			instantiationService.invokeFunction(accessor => action.run(accessor, source, { initialMessage: { text: 'new prompt' } })),
			error => error === failure,
		);
		await choices[0]?.run();

		assert.deepStrictEqual(errors, [
			'The forked chat could not be opened: The forked chat did not appear, so it was most likely never created..',
		]);
	});

	test('locates the fork prompt in the original slash command input', async () => {
		let forkCommand: IChatSlashCallback | undefined;
		let forkData: IChatSlashData | undefined;
		const commandCalls: { readonly resource: URI; readonly options: object | undefined }[] = [];
		const slashCommandService = new class extends mock<IChatSlashCommandService>() {
			override registerSlashCommand(data: IChatSlashData, callback: IChatSlashCallback) {
				if (data.command === 'fork') {
					forkData = data;
					forkCommand = callback;
				}
				return Disposable.None;
			}
		}();
		const commandService = upcastPartial<ICommandService>({
			executeCommand: async (_commandId: string, resource: URI, options?: object) => {
				commandCalls.push({ resource, options });
				return undefined;
			},
		});
		const configurationService = new TestConfigurationService();
		disposables.add(new ChatSlashCommandsContribution(
			slashCommandService,
			commandService,
			new class extends mock<IChatAgentService>() { }(),
			disposables.add(new TestInstantiationService()),
			new class extends mock<IAgentSessionsService>() { }(),
			new class extends mock<IChatService>() { }(),
			configurationService,
			new class extends mock<IChatWidgetService>() { }(),
			new class extends mock<IAgentHostService>() { }(),
			new class extends mock<IAgentHostUntitledProvisionalSessionService>() { }(),
			new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() { }(),
			new class extends mock<IWorkspaceContextService>() { }(),
			new class extends mock<IChatPetService>() { }(),
			new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = false; }(),
			new class extends mock<IAgentHostConnectionsService>() { }(),
		));
		const agentHostResource = URI.parse('agent-host-copilot:/source');

		assert.ok(forkCommand);
		await forkCommand('icipant /fork Participant prompt  ', { report: () => { } }, [], ChatAgentLocation.Chat, agentHostResource, CancellationToken.None, undefined, { input: '@participant /fork Participant prompt  ' });
		await forkCommand('ork  Leading prompt  ', { report: () => { } }, [], ChatAgentLocation.Chat, agentHostResource, CancellationToken.None, undefined, { input: '   /fork  Leading prompt  ' });
		await forkCommand('  Fallback  prompt.  ', { report: () => { } }, [], ChatAgentLocation.Chat, agentHostResource, CancellationToken.None);

		assert.deepStrictEqual({
			executeImmediately: forkData?.executeImmediately,
			detailIncludesNewChatSession: forkData?.detail.includes('new chat session'),
			commandCalls,
		}, {
			executeImmediately: true,
			detailIncludesNewChatSession: true,
			commandCalls: [
				{ resource: agentHostResource, options: { initialMessage: { text: 'Participant prompt  ', textOffset: 19, requestOptions: undefined } } },
				{ resource: agentHostResource, options: { initialMessage: { text: 'Leading prompt  ', textOffset: 10, requestOptions: undefined } } },
				{ resource: agentHostResource, options: { initialMessage: { text: 'Fallback  prompt.  ', textOffset: 8, requestOptions: undefined } } },
			],
		});
	});

	test('forwards a title from a URI fork through contributed hooks', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('contributed:/source');
		const fork = URI.parse('contributed:/fork');
		const calls: { resource: URI; options: object | undefined }[] = [];
		const hooks: (IForkConversationOptions | undefined)[] = [];
		instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			sessionSupportsFork: () => true,
			forkChatSession: async (resource, _request, _token, options?: object) => {
				calls.push({ resource, options });
				return { resource: fork, label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } };
			},
		}));
		const action = new class extends ForkConversationAction {
			protected override async _tryForkAsChat(_instantiationService: IInstantiationService, _source: URI, _request: IChatSessionRequestHistoryItem | undefined, options?: IForkConversationOptions): Promise<boolean> {
				hooks.push(options);
				return false;
			}
			protected override async _openForkedSession(): Promise<void> { }
		};

		await instantiationService.invokeFunction(accessor => action.run(accessor, source, { title: 'My title' }));

		assert.deepStrictEqual({ calls, hooks }, {
			calls: [{ resource: source, options: { title: 'My title' } }],
			hooks: [{ title: 'My title' }],
		});
	});

	const circularMetadata: { self?: object } = {};
	circularMetadata.self = circularMetadata;
	const sharedRequestOptions = { attachedContext: [] };
	const forkIdentityCases: { name: string; first: IForkConversationOptions; second: IForkConversationOptions }[] = [
		{ name: 'requested title', first: { title: 'First' }, second: { title: 'Second' } },
		{ name: 'initial prompt', first: { initialMessage: { text: 'First' } }, second: { initialMessage: { text: 'Second' } } },
		{ name: 'source request', first: { title: 'Same title', sourceRequestId: 'first' }, second: { title: 'Same title', sourceRequestId: 'second' } },
		{
			name: 'initial prompt offset',
			first: { initialMessage: { text: 'Same prompt', textOffset: 13, requestOptions: sharedRequestOptions } },
			second: { initialMessage: { text: 'Same prompt', textOffset: 20, requestOptions: sharedRequestOptions } },
		},
		{
			name: 'initial prompt intent reference',
			first: { initialMessage: { text: 'Same prompt' } },
			second: { initialMessage: { text: 'Same prompt' } },
		},
		{
			name: 'initial attachment payload',
			first: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: 'first payload' }] } } },
			second: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: 'second payload' }] } } },
		},
		{
			name: 'circular attachment value and metadata context',
			first: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: circularMetadata, _meta: circularMetadata }] } } },
			second: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: circularMetadata, _meta: circularMetadata }] } } },
		},
		{
			name: 'BigInt attachment context',
			first: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: 1n }] } } },
			second: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: 2n }] } } },
		},
		{
			name: 'function attachment context with colliding serialization',
			first: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: () => 'first payload' }] } } },
			second: { initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: () => 'second payload' }] } } },
		},
	];
	for (const scenario of forkIdentityCases) {
		test(`uses the ${scenario.name} in contributed pending fork identity`, async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			const source = URI.parse('contributed:/source');
			const calls: (object | undefined)[] = [];
			const gates: DeferredPromise<IChatSessionItem>[] = [];
			instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ openSession: async () => undefined }));
			instantiationService.stub(INotificationService, new TestNotificationService());
			instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
				getContentProviderSchemes: () => [source.scheme],
				sessionSupportsFork: () => true,
				forkChatSession: async (_resource, _request, _token, options?: object) => {
					calls.push(options);
					const gate = new DeferredPromise<IChatSessionItem>();
					gates.push(gate);
					return gate.p;
				},
			}));
			const action = new ForkConversationAction();

			const first = instantiationService.invokeFunction(accessor => action.run(accessor, source, scenario.first));
			const second = instantiationService.invokeFunction(accessor => action.run(accessor, source, scenario.second));
			const duplicate = instantiationService.invokeFunction(accessor => action.run(accessor, source, scenario.first));
			const repeatedContext = instantiationService.invokeFunction(accessor => action.run(accessor, source, {
				...scenario.first,
				...(scenario.first.initialMessage?.requestOptions ? { initialMessage: { ...scenario.first.initialMessage } } : {}),
			}));
			const outcomes = Promise.allSettled([first, second, duplicate, repeatedContext]);
			await timeout(0);
			for (const [index, gate] of gates.entries()) {
				gate.complete({ resource: URI.parse(`contributed:/fork-${index + 1}`), label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } });
			}
			const results = await outcomes;
			await timeout(0);

			assert.deepStrictEqual({ calls, outcomes: results.map(result => result.status) }, {
				calls: [scenario.first, scenario.second],
				outcomes: ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'],
			});
		});
	}

	test('clears a failed pending fork before retrying the same context', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('contributed:/source');
		const target = URI.parse('contributed:/fork');
		const cause = new Error('Unable to create the fork');
		const gate = new DeferredPromise<IChatSessionItem>();
		const options: IForkConversationOptions = {
			initialMessage: { text: 'Same prompt', requestOptions: { attachedContext: [{ id: 'context', name: 'context', kind: 'generic', value: 1n }] } },
		};
		let creations = 0;
		let openings = 0;
		let fail = true;
		instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			openSession: async () => {
				openings++;
				return undefined;
			},
		}));
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			forkChatSession: async () => {
				creations++;
				if (fail) {
					return gate.p;
				}
				return { resource: target, label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } };
			},
		}));
		const action = new ForkConversationAction();
		const first = instantiationService.invokeFunction(accessor => action.run(accessor, source, options));
		const duplicate = instantiationService.invokeFunction(accessor => action.run(accessor, source, options));
		const outcomes = Promise.allSettled([first, duplicate]);
		await timeout(0);
		gate.error(cause);
		const results = await outcomes;
		fail = false;
		await instantiationService.invokeFunction(accessor => action.run(accessor, source, options));

		assert.deepStrictEqual({
			errors: results.map(result => result.status === 'rejected' ? result.reason : undefined),
			creations,
			openings,
		}, { errors: [cause, cause], creations: 2, openings: 1 });
	});

	test('opens a fork with the current session selection reason', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const parentSessionResource = URI.parse('vscode-chat-session://parent');
		const forkedSessionResource = URI.parse('vscode-chat-session://fork');
		let openCall: { resource: URI; usesViewTarget: boolean; options: IChatEditorOptions | undefined } | undefined;
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			openSession: async (resource, target, options) => {
				openCall = { resource, usesViewTarget: target === ChatViewPaneTarget, options };
				return undefined;
			},
		}));

		await new TestForkConversationAction().openForkedSession(instantiationService, parentSessionResource, forkedSessionResource, { toSide: true });

		assert.deepStrictEqual(openCall, {
			resource: forkedSessionResource,
			usesViewTarget: true,
			options: { sessionTypeSelectionReason: 'currentSession' },
		});
	});

	for (const toSide of [false, true]) {
		test(`preserves the local checkpoint and source when opening a fork${toSide ? ' to the side' : ''}`, async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			const source = URI.parse('test-chat:/source');
			const fork = URI.parse('test-chat:/fork');
			const requests = ['first', 'second', 'third'].map((message, index) => ({
				requestId: `request-${index + 1}`,
				message,
				variableData: { variables: [] },
				response: [],
			}));
			const serializedData: ISerializableChatData = {
				version: 3,
				sessionId: 'source',
				creationDate: 0,
				customTitle: undefined,
				initialLocation: ChatAgentLocation.Chat,
				responderUsername: 'test',
				requests,
			};
			const model = upcastPartial<IChatModel>({
				sessionResource: source,
				title: 'Source',
				toJSON: () => serializedData,
				getRequests: () => requests.map(request => upcastPartial<IChatRequestModel>({ id: request.requestId })),
			});
			const checkpoint = upcastPartial<IChatRequestViewModel>({
				id: 'request-2',
				sessionResource: source,
				message: { text: 'second', parts: [] },
			});
			let loaded: Parameters<IChatService['loadSessionFromData']>[0] | undefined;
			let disposed = false;
			let opened: { parent: URI; resource: URI; options: IForkConversationOptions | undefined } | undefined;
			instantiationService.stub(IChatService, upcastPartial<IChatService>({
				getSession: resource => resource.toString() === source.toString() ? model : undefined,
				loadSessionFromData: data => {
					loaded = data;
					return upcastPartial<IChatModelReference>({
						object: upcastPartial<IChatModel>({ sessionResource: fork }),
						dispose: () => disposed = true,
					});
				},
			}));
			instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({ getContentProviderSchemes: () => [] }));
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: () => undefined,
				lastFocusedWidget: upcastPartial<IChatWidget>({
					viewModel: upcastPartial<IChatViewModel>({ sessionResource: URI.parse('test-chat:/unrelated') }),
				}),
			}));
			const action = new class extends ForkConversationAction {
				protected override async _openForkedSession(_instantiationService: IInstantiationService, parent: URI, resource: URI, options?: IForkConversationOptions): Promise<void> {
					opened = { parent, resource, options };
				}
			};

			await instantiationService.invokeFunction(accessor => action.run(accessor, toSide ? { element: checkpoint, toSide } : checkpoint));

			assert.deepStrictEqual({
				opened,
				messages: loaded?.requests.map(request => request.message),
				sourceMessages: serializedData.requests.map(request => request.message),
				disposed,
			}, {
				opened: { parent: source, resource: fork, options: toSide ? { toSide: true } : undefined },
				messages: ['first'],
				sourceMessages: ['first', 'second', 'third'],
				disposed: true,
			});
		});
	}

	test('forwards a checkpoint for an active request absent from contributed history', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('agent-host-copilot:/source');
		const fork = source.with({ fragment: 'fork' });
		const checkpoint = upcastPartial<IChatRequestViewModel>({
			id: 'active-request',
			sessionResource: source,
			message: { text: 'still running', parts: [] },
		});
		const serializedData: ISerializableChatData = {
			version: 3,
			sessionId: 'source',
			creationDate: 0,
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'test',
			requests: ['completed-request', checkpoint.id].map(requestId => ({
				requestId,
				message: requestId === checkpoint.id ? 'still running' : 'first',
				variableData: { variables: [] },
				response: [],
			})),
		};
		let forkCall: { source: URI; request: IChatSessionRequestHistoryItem | undefined } | undefined;
		let opened: URI | undefined;
		instantiationService.stub(IChatService, upcastPartial<IChatService>({
			getSession: resource => resource.toString() === source.toString()
				? upcastPartial<IChatModel>({ toJSON: () => serializedData })
				: undefined,
		}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			getWidgetBySessionResource: () => undefined,
			openSession: async resource => {
				opened = resource;
				return undefined;
			},
		}));
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			getOrCreateChatSession: async () => upcastPartial<IChatSession>({
				history: [{ type: 'request', id: 'completed-request', prompt: 'first', participant: '' }],
			}),
			forkChatSession: async (resource, request) => {
				forkCall = { source: resource, request };
				return { resource: fork, label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } };
			},
		}));

		await instantiationService.invokeFunction(accessor => new ForkConversationAction().run(accessor, checkpoint));

		assert.deepStrictEqual({
			source: forkCall?.source,
			requestId: forkCall?.request?.id,
			opened,
			sourceRequests: serializedData.requests.map(request => request.requestId),
		}, {
			source,
			requestId: checkpoint.id,
			opened: fork,
			sourceRequests: ['completed-request', 'active-request'],
		});
	});

	test('forwards contributed checkpoint placement through the hooks and deduplicates pending forks', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const source = URI.parse('contributed:/source');
		const fork = URI.parse('contributed:/fork');
		const checkpoint = upcastPartial<IChatRequestViewModel>({
			id: 'request-2',
			sessionResource: source,
			message: { text: 'second', parts: [] },
		});
		const request: IChatSessionRequestHistoryItem = { type: 'request', id: checkpoint.id, prompt: 'second', participant: '' };
		const gate = new DeferredPromise<IChatSessionItem>();
		const started = new DeferredPromise<void>();
		const calls: { resource: URI; request: IChatSessionRequestHistoryItem | undefined; options: object | undefined }[] = [];
		const hooks: { source: URI; request: IChatSessionRequestHistoryItem | undefined; options: IForkConversationOptions | undefined }[] = [];
		const opens: { source: URI; resource: URI; options: IForkConversationOptions | undefined }[] = [];
		instantiationService.stub(IChatService, upcastPartial<IChatService>({}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ getWidgetBySessionResource: () => undefined }));
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [source.scheme],
			sessionSupportsFork: () => true,
			getOrCreateChatSession: async () => upcastPartial<IChatSession>({ history: [request] }),
			forkChatSession: async (resource, request, _token, options) => {
				calls.push({ resource, request, options });
				started.complete();
				return gate.p;
			},
		}));
		const action = new class extends ForkConversationAction {
			protected override async _tryForkAsChat(_instantiationService: IInstantiationService, source: URI, request: IChatSessionRequestHistoryItem | undefined, options?: IForkConversationOptions): Promise<boolean> {
				hooks.push({ source, request, options });
				return false;
			}
			protected override async _openForkedSession(_instantiationService: IInstantiationService, source: URI, resource: URI, options?: IForkConversationOptions): Promise<void> {
				opens.push({ source, resource, options });
			}
		};
		const first = instantiationService.invokeFunction(accessor => action.run(accessor, { element: checkpoint, toSide: true }));
		await started.p;
		const second = instantiationService.invokeFunction(accessor => action.run(accessor, checkpoint));
		await timeout(0);
		gate.complete({ resource: fork, label: 'Fork', timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined } });
		await Promise.all([first, second]);

		assert.deepStrictEqual({ calls, hooks, opens }, {
			calls: [{ resource: source, request, options: undefined }],
			hooks: [{ source, request, options: { toSide: true } }, { source, request, options: undefined }],
			opens: [{ source, resource: fork, options: { toSide: true } }],
		});
	});

	test('loads a local fork with the current session selection reason', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const sourceSessionResource = URI.parse('vscode-chat-session://source');
		const forkedSessionResource = URI.parse('vscode-chat-session://fork');
		const serializedData: ISerializableChatData = {
			version: 3,
			sessionId: 'source',
			creationDate: 0,
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'test',
			requests: [{
				requestId: 'request',
				message: 'hello',
				variableData: { variables: [] },
				response: [],
			}],
		};
		const sourceModel = upcastPartial<IChatModel>({
			sessionResource: sourceSessionResource,
			title: 'Source',
			toJSON: () => serializedData,
		});
		let loadCall: { debugOwner: string | undefined; selectionReason: SessionTypeSelectionReason | undefined } | undefined;
		let modelDisposed = false;
		const modelRef = upcastPartial<IChatModelReference>({
			object: upcastPartial<IChatModel>({ sessionResource: forkedSessionResource, sessionTypeSelectionReason: 'currentSession' }),
			dispose: () => modelDisposed = true,
		});
		instantiationService.stub(IChatService, upcastPartial<IChatService>({
			getSession: resource => resource.toString() === sourceSessionResource.toString() ? sourceModel : undefined,
			loadSessionFromData: (_data, debugOwner, selectionReason) => {
				loadCall = { debugOwner, selectionReason };
				return modelRef;
			},
		}));
		instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({
			getContentProviderSchemes: () => [],
		}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			openSession: async () => undefined,
		}));

		await instantiationService.invokeFunction(accessor => new ForkConversationAction().run(accessor, sourceSessionResource));
		await timeout(0);

		assert.deepStrictEqual({ loadCall, modelDisposed }, {
			loadCall: {
				debugOwner: 'ChatForkActions#forkCleanSession',
				selectionReason: 'currentSession',
			},
			modelDisposed: true,
		});
	});
});
