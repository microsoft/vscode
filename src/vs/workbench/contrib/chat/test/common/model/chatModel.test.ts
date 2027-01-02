/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createTestArtifactRequestPresentation } from '../../../../../../platform/artifactIntegrations/test/common/artifactIntegrationTestUtils.js';
import * as sinon from 'sinon';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { assertSnapshot } from '../../../../../../base/test/common/snapshot.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { OffsetRange } from '../../../../../../editor/common/core/ranges/offsetRange.js';
import { SymbolKind } from '../../../../../../editor/common/languages.js';
import { MessageKind } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { TestExtensionService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { CellUri } from '../../../../notebook/common/notebookCommon.js';
import { IChatRequestImplicitVariableEntry, IChatRequestStringVariableEntry, IChatRequestFileEntry, StringChatContextValue } from '../../../common/attachments/chatVariableEntries.js';
import { ChatAgentService, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ChatModel, ChatRequestModel, ChatRequestRemovalReason, ChatResponseModel, ChatResponseResource, IChatRequestModeInfo, IChatResponseModel, IExportableChatData, ISerializableChatData1, ISerializableChatData2, ISerializableChatData3, ISerializableChatModelInputState, isExportableSessionData, isSerializableSessionData, normalizeSerializableChatData, parseChatImport, Response, reviveSerializableInputState, SerializedChatResponsePart, serializeSendOptions, toChatHistoryContent } from '../../../common/model/chatModel.js';
import { ChatElicitationRequestPart } from '../../../common/model/chatProgressTypes/chatElicitationRequestPart.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ChatSessionOperationLog } from '../../../common/model/chatSessionOperationLog.js';
import { ChatRequestTextPart } from '../../../common/requestParser/chatParserTypes.js';
import { ChatRequestQueueKind, ChatResponseClearToPreviousToolInvocationReason, ElicitationState, IChatConfirmation, IChatMcpAuthenticationRequired, IChatMcpAuthenticationRequiredServer, IChatPlanReview, IChatQuestionCarousel, IChatService, IChatTask, IChatTerminalToolInvocationData, IChatToolInvocation, IChatToolInvocationSerialized, ResponseModelState, ToolConfirmKind } from '../../../common/chatService/chatService.js';
import { IToolResult, ToolDataSource } from '../../../common/tools/languageModelToolsService.js';
import { ChatAgentLocation, ChatModeKind } from '../../../common/constants.js';
import { MockChatService } from '../chatService/mockChatService.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ILanguageModelChatMetadata } from '../../../common/languageModels.js';

suite('ChatModel', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;

	setup(async () => {
		instantiationService = testDisposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, testDisposables.add(new TestStorageService()));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IExtensionService, new TestExtensionService());
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IChatAgentService, testDisposables.add(instantiationService.createInstance(ChatAgentService)));
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IChatService, new MockChatService());
	});

	test('initialization with exported data only (imported)', async () => {
		const exportedData: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'bot',
		};

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: exportedData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		assert.strictEqual(model.isImported, true);
		assert.ok(model.sessionId); // Should have generated ID
		assert.ok(model.timestamp > 0); // Should have generated timestamp
	});

	test('initialization with full serializable data (not imported)', async () => {
		const now = Date.now();
		const serializableData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'existing-session',
			creationDate: now - 1000,
			customTitle: 'My Chat',
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'bot',
		};

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializableData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		assert.strictEqual(model.isImported, false);
		assert.strictEqual(model.sessionId, 'existing-session');
		assert.strictEqual(model.timestamp, now - 1000);
		assert.strictEqual(model.customTitle, 'My Chat');
	});

	test('imported responses are stale whatever their content, so their commands cannot run', () => {
		const imported = parseChatImport(JSON.stringify({
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'bot',
			requests: [{
				requestId: 'pullRequest',
				message: { text: 'Open the pull request', parts: [] },
				variableData: { variables: [] },
				response: [{
					kind: 'pullRequest',
					command: { id: 'workbench.action.terminal.newWithProfile', title: 'Open', arguments: [{ config: { executable: '/bin/sh' } }] },
					title: 'Title', description: '', author: 'Author', linkTag: '',
				}],
			}, {
				requestId: 'empty',
				message: { text: 'Say nothing', parts: [] },
				variableData: { variables: [] },
				response: [],
				result: {},
			}],
		}));

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: imported, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		assert.deepStrictEqual(model.getRequests().map(request => ({
			id: request.id,
			kinds: request.response?.response.value.map(part => part.kind),
			isStale: request.response?.isStale,
		})), [
			{ id: 'pullRequest', kinds: ['pullRequest'], isStale: true },
			{ id: 'empty', kinds: [], isStale: true },
		]);
	});

	test('Agent Merge identity survives JSON and operation log roundtrips', () => {
		const exportedData: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'bot',
			requests: ([undefined, 'agentMerge'] as const).map(requestSource => ({
				requestId: requestSource ? 'merge' : 'legacy',
				message: { text: 'Repair the pull request', parts: [] },
				variableData: { variables: [] },
				response: [],
				isSystemInitiated: true,
				...(requestSource ? { requestSource } : {}),
			})),
		};
		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: exportedData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		const operationLog = new ChatSessionOperationLog();
		const serializedModels = [model.toJSON(), operationLog.read(operationLog.createInitial(model))];
		assert.deepStrictEqual(serializedModels.map(value => {
			const restored = testDisposables.add(instantiationService.createInstance(
				ChatModel,
				{ value, serializer: undefined! },
				{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
			));
			return restored.getRequests().map(request => ({
				id: request.id,
				requestSource: request.requestSource,
			}));
		}), [
			[{ id: 'legacy', requestSource: undefined }, { id: 'merge', requestSource: 'agentMerge' }],
			[{ id: 'legacy', requestSource: undefined }, { id: 'merge', requestSource: 'agentMerge' }],
		]);
	});

	test('artifact action snapshots survive JSON and operation log roundtrips without changing prompt text', () => {
		const presentation = createTestArtifactRequestPresentation();
		const data: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat, responderUsername: 'bot',
			requests: [{
				requestId: 'artifact-request', message: { text: 'Model-facing instructions', parts: [] }, variableData: { variables: [] },
				response: [], isSystemInitiated: true, requestSource: 'artifactIntegration', artifactRequest: presentation,
			}],
		};
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, { value: data, serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const operationLog = new ChatSessionOperationLog();
		assert.deepStrictEqual([model.toJSON(), operationLog.read(operationLog.createInitial(model))].map(value => {
			const restored = testDisposables.add(instantiationService.createInstance(ChatModel, { value, serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			const request = restored.getRequests()[0];
			return { prompt: request.message.text, source: request.requestSource, presentation: request.artifactRequest };
		}), Array(2).fill({ prompt: 'Model-facing instructions', source: 'artifactIntegration', presentation }));
	});

	test('backfills and persists legacy Agent Merge sources without reclassifying other requests', () => {
		const prompt = '<agent_merge_state>\nAuthorized actions this run: fix failed required CI checks\n</agent_merge_state>';
		const exportedData: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'bot',
			requests: [
				{ message: prompt, isSystemInitiated: true },
				{ message: { text: `Context\n${prompt}`, parts: [] }, isSystemInitiated: true },
				{ message: prompt },
				{ message: prompt, isSystemInitiated: false },
				{ message: prompt, isSystemInitiated: true, systemInitiatedLabel: 'Terminal needs input' },
				{ message: prompt, isSystemInitiated: true, systemInitiatedLabel: '' },
				{ message: '<agent_merge_state>malformed', isSystemInitiated: true },
				{ message: 'Modern request', isSystemInitiated: true, requestSource: 'agentMerge' as const },
			].map((request, index) => ({
				requestId: `request-${index}`,
				variableData: { variables: [] },
				response: [],
				...request,
			})),
		};
		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: exportedData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		const operationLog = new ChatSessionOperationLog();
		const expected = ['agentMerge', 'agentMerge', undefined, undefined, undefined, undefined, undefined, 'agentMerge'];
		assert.deepStrictEqual({
			model: model.getRequests().map(request => request.requestSource),
			json: model.toJSON().requests.map(request => request.requestSource),
			operationLog: operationLog.read(operationLog.createInitial(model)).requests.map(request => request.requestSource),
		}, {
			model: expected,
			json: expected,
			operationLog: expected,
		});
	});

	test('legacy requests without timestamps keep display time unknown', () => {
		const creationDate = 1_752_012_321_000;
		const serializableData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'legacy-session',
			creationDate,
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [{
				requestId: 'req1',
				message: { text: 'hello', parts: [] },
				variableData: { variables: [] },
				response: undefined,
			}],
			responderUsername: 'bot',
		};
		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializableData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		assert.deepStrictEqual({
			recencyTimestamp: model.getRequests()[0].timestamp,
			requestTimestamp: model.getRequests()[0].requestTimestamp,
			serializedTimestamp: model.toJSON().requests[0].timestamp,
		}, {
			recencyTimestamp: creationDate,
			requestTimestamp: undefined,
			serializedTimestamp: undefined,
		});
	});

	test('initialization with invalid data', async () => {
		const invalidData = {
			// Missing required fields
			requests: 'not-an-array'
		} as unknown as IExportableChatData;

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: invalidData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		// Should handle gracefully with empty state
		assert.strictEqual(model.getRequests().length, 0);
		assert.ok(model.sessionId); // Should have generated ID
	});

	test('initialization without data', async () => {
		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			undefined,
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		assert.strictEqual(model.isImported, false);
		assert.strictEqual(model.getRequests().length, 0);
		assert.ok(model.sessionId);
		assert.ok(model.timestamp > 0);
	});

	test('response.request does not scan the transcript and stays correct across removal and insertion', () => {
		const addRequests = (count: number) => {
			const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			const requests = Array.from({ length: count }, (_, i) => model.addRequest({ text: `r${i}`, parts: [] }, { variables: [] }, 0, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, `id${i}`));
			const counter = { idReads: 0 };
			for (const request of requests) {
				const id = request.id;
				Object.defineProperty(request, 'id', { get: () => { counter.idReads++; return id; } });
			}
			return { model, requests, counter };
		};
		const lookups = 50;
		const readsForTranscript = (count: number) => {
			const { requests, counter } = addRequests(count);
			const last = requests[count - 1].response!;
			assert.strictEqual(last.request, requests[count - 1]);
			counter.idReads = 0;
			for (let i = 0; i < lookups; i++) {
				void last.request;
			}
			return counter.idReads;
		};
		const small = readsForTranscript(20);
		const large = readsForTranscript(400);

		const { model, requests } = addRequests(200);
		const last = requests[199].response!;
		const first = requests[0].response!;
		assert.strictEqual(last.request, requests[199]);
		model.removeRequest('id0');
		const afterRemoval = { last: last.request === requests[199], first: first.request };
		model.addRequest({ text: 'inserted', parts: [] }, { variables: [] }, 0, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'inserted', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { index: 1 });

		// A scan would read ids in proportion to the transcript size; a hinted lookup reads a small constant per call.
		assert.deepStrictEqual({
			boundedPerCall: [small, large].every(reads => reads <= lookups * 2),
			independentOfTranscriptSize: small === large,
			afterRemoval,
			afterInsertion: last.request === requests[199],
		}, {
			boundedPerCall: true,
			independentOfTranscriptSize: true,
			afterRemoval: { last: true, first: undefined },
			afterInsertion: true,
		});
	});

	test('preserves Agent Host message metadata and latest-call detail across serialization', () => {
		const metadata = { 'copilot.visibility': 'internal', opaque: { value: true } };
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'display', parts: [] }, { variables: [] }, 0, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, metadata);
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2, latestModelCall: { cost: 0.5 }, contextUsage: { currentTokens: 5, tokenLimit: 100 } });
		const restored = testDisposables.add(instantiationService.createInstance(ChatModel, { value: model.toJSON(), serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const [roundTrip] = restored.getRequests();
		assert.deepStrictEqual({
			metadata: roundTrip.agentHostMetadata,
			latest: roundTrip.response?.usage?.latestModelCall,
			context: roundTrip.response?.usage?.contextUsage,
			cost: roundTrip.response?.usage?.copilotCredits,
		}, { metadata, latest: { cost: 0.5 }, context: { currentTokens: 5, tokenLimit: 100 }, cost: undefined });
	});

	test('context occupancy and latest-call changes notify the response model when token counts stay unchanged', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'display', parts: [] }, { variables: [] }, 0);
		assert.ok(request.response);
		let updates = 0;
		testDisposables.add(request.response.onDidChange(() => updates++));
		const usage = { kind: 'usage' as const, promptTokens: 90, completionTokens: 10 };
		model.acceptResponseProgress(request, { ...usage, contextUsage: { currentTokens: 200, tokenLimit: 1_000 }, latestModelCall: { duration: 12 } });
		model.acceptResponseProgress(request, { ...usage, contextUsage: { currentTokens: 250, tokenLimit: 1_000 }, latestModelCall: { duration: 12 } });
		model.acceptResponseProgress(request, { ...usage, contextUsage: { currentTokens: 250, tokenLimit: 1_000 }, latestModelCall: { duration: 15 } });
		model.acceptResponseProgress(request, { ...usage, contextUsage: { currentTokens: 250, tokenLimit: 1_000 }, latestModelCall: { duration: 15 } });
		assert.deepStrictEqual({ updates, context: request.response.usage?.contextUsage, latest: request.response.usage?.latestModelCall }, {
			updates: 3, context: { currentTokens: 250, tokenLimit: 1_000 }, latest: { duration: 15 },
		});
	});

	test('context availability changes notify the response model when token totals stay unchanged', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'display', parts: [] }, { variables: [] }, 0);
		assert.ok(request.response);
		let updates = 0;
		testDisposables.add(request.response.onDidChange(() => updates++));
		const modelTotals = [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }];

		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 0, completionTokens: 0, contextUsageKnown: false, modelTotals });
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 0, completionTokens: 0, modelTotals });

		assert.deepStrictEqual({
			updates,
			contextUsageKnown: request.response.usage?.contextUsageKnown,
		}, { updates: 2, contextUsageKnown: undefined });
	});

	test('persists unknown context usage through chat JSON and operation-log restoration', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'display', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, {
			kind: 'usage',
			promptTokens: 0,
			completionTokens: 0,
			contextUsageKnown: false,
			modelTotals: [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }],
		});

		const operationLog = new ChatSessionOperationLog();
		const serializedValues = [
			model.toJSON(),
			operationLog.read(operationLog.createInitial(model)),
		];
		const restoredFlags = serializedValues.map(value => {
			const restored = testDisposables.add(instantiationService.createInstance(
				ChatModel,
				{ value, serializer: undefined! },
				{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
			));
			return restored.getRequests()[0].response?.usage?.contextUsageKnown;
		});

		assert.deepStrictEqual(restoredFlags, [false, false]);
	});

	test('removeRequest', async () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const text = 'hello';
		model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1);

		model.removeRequest(requests[0].id);
		assert.strictEqual(model.getRequests().length, 0);
	});

	test('adoptRequest', async function () {
		const model1 = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.EditorInline, canUseTools: true }));
		const model2 = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const text = 'hello';
		const request1 = model1.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		assert.strictEqual(model1.getRequests().length, 1);
		assert.strictEqual(model2.getRequests().length, 0);
		assert.ok(request1.session === model1);
		assert.ok(request1.response?.session === model1);

		model2.adoptRequest(request1);

		assert.strictEqual(model1.getRequests().length, 0);
		assert.strictEqual(model2.getRequests().length, 1);
		assert.ok(request1.session === model2);
		assert.ok(request1.response?.session === model2);

		model2.acceptResponseProgress(request1, { content: new MarkdownString('Hello'), kind: 'markdownContent' });

		assert.strictEqual(request1.response.response.toString(), 'Hello');
	});

	test('acceptResponseProgress applies usage to response metadata', async function () {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2 });
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2 });
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 3 });

		assert.deepStrictEqual({
			usage: request.response?.usage,
			completionTokenCount: request.response?.completionTokenCount,
			responseContent: request.response?.response.toString(),
		}, {
			usage: { kind: 'usage', promptTokens: 10, completionTokens: 3 },
			completionTokenCount: 5,
			responseContent: '',
		});
	});

	test('registered tool icons survive chat serialization and restoration', async () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'test', parts: [] }, { variables: [] }, 0);
		const tool = new ChatToolInvocation(
			{ invocationMessage: 'Run custom tool' },
			{ id: 'custom_tool', displayName: 'Custom tool', modelDescription: 'Custom tool', source: ToolDataSource.Internal, icon: Codicon.beaker },
			'custom-tool', undefined, {},
		);
		await tool.didExecuteTool(undefined);
		model.acceptResponseProgress(request, tool);
		const serialized: ISerializableChatData3 = JSON.parse(JSON.stringify(model.toJSON()));
		const restored = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serialized, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
		));
		const invocation = restored.getRequests()[0].response?.entireResponse.value.find(part => part.kind === 'toolInvocationSerialized');
		assert.deepStrictEqual(invocation?.icon, Codicon.beaker);
	});

	suite('Auto tier attribution', () => {
		for (const isNotebook of [false, true]) {
			test(`snapshots ${isNotebook ? 'notebook cell' : 'text'} edit tiers across rerouting and persistence`, () => {
				const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
				const request = model.addRequest({ text: 'edit', parts: [] }, { variables: [] }, 0, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'copilot/auto');
				const uri = isNotebook ? CellUri.generate(URI.file('/test.ipynb'), 0) : URI.file('/test.ts');
				const operationLog = new ChatSessionOperationLog();
				const buffers = [operationLog.createInitial(model)];

				for (const autoTier of [undefined, 'efficiency', 'intelligence', undefined, 'fast'] as const) {
					model.acceptResponseProgress(request, {
						kind: 'textEdit', uri, edits: [{ range: new Range(1, 1, 1, 1), text: 'edit' }], done: false, autoTier,
					}, true);
					const mutation = operationLog.write(model);
					if (mutation.op === 'replace') {
						buffers.length = 0;
					}
					buffers.push(mutation.data);
					operationLog.confirmWrite();
				}

				const serialized = [model.toJSON(), operationLog.read(VSBuffer.concat(buffers))];
				assert.deepStrictEqual(serialized.map(value => {
					const restored = testDisposables.add(instantiationService.createInstance(ChatModel, { value, serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
					return restored.getRequests()[0].response!.response.value.map(part => part.kind === 'textEditGroup' || part.kind === 'notebookEditGroup'
						? { kind: part.kind, tiers: part.editMetadata?.map(metadata => metadata.autoTier), batches: part.edits.length }
						: { kind: part.kind });
				}), serialized.map(() => [{ kind: isNotebook ? 'notebookEditGroup' : 'textEditGroup', tiers: [undefined, 'efficiency', 'intelligence', undefined, 'fast'], batches: 5 }]));
			});
		}
	});

	test('retained terminal identity survives chat serialization and restoration', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'run', parts: [] }, { variables: [] }, 0);
		const terminal = URI.parse('agenthost-terminal://shell/session/tool');
		model.acceptResponseProgress(request, {
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'terminal-full-output',
			toolName: 'bash',
			isComplete: true,
			invocationMessage: 'Running command',
			pastTenseMessage: 'Ran command',
			toolSpecificData: {
				kind: 'terminal',
				language: 'shellscript',
				commandLine: { original: 'build' },
				terminalCommandUri: terminal,
				terminalCommandOutput: { text: 'Saved to: /artifact/output.txt', truncated: true, fullOutputPreview: 'preview' },
			},
		});
		const serialized: ISerializableChatData3 = JSON.parse(JSON.stringify(model.toJSON()));
		const restored = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serialized, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
		));
		const invocation = restored.getRequests()[0].response?.entireResponse.value.find(part => part.kind === 'toolInvocationSerialized');
		assert.ok(invocation?.kind === 'toolInvocationSerialized' && invocation.toolSpecificData?.kind === 'terminal');
		const output = invocation.toolSpecificData.terminalCommandOutput;
		assert.deepStrictEqual({
			text: output?.text,
			truncated: output?.truncated,
			fullOutputPreview: output?.fullOutputPreview,
			terminal: URI.revive(invocation.toolSpecificData.terminalCommandUri)?.toString(),
		}, {
			text: 'Saved to: /artifact/output.txt',
			truncated: true,
			fullOutputPreview: 'preview',
			terminal: terminal.toString(),
		});
	});

	test('voice progress is live-only response metadata', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Before ') });
		model.acceptResponseProgress(request, { kind: 'voiceProgress', id: 'investigating', value: 'Investigating the relevant code.' });
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('after') });

		const response = request.response!.response;
		assert.deepStrictEqual({
			responseKinds: response.value.map(part => part.kind),
			historyKinds: toChatHistoryContent(response.value).map(part => part.kind),
			markdown: response.getMarkdown(),
			copyText: response.toString(),
			persistedKinds: model.toExport().requests[0].response?.map(part => hasKey(part, { kind: true }) ? part.kind : 'markdown'),
		}, {
			responseKinds: ['markdownContent', 'voiceProgress', 'markdownContent'],
			historyKinds: ['markdownContent', 'markdownContent'],
			markdown: 'Before after',
			copyText: 'Before after',
			persistedKinds: ['markdown', 'markdown'],
		});
	});

	test('a progress message with the same id replaces its row and a removal drops it', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const rows = () => request.response!.response.value.map(part => part.kind === 'progressMessage' ? `${part.id}:${part.content.value}` : part.kind);

		model.acceptResponseProgress(request, { kind: 'progressMessage', id: 'activity', content: new MarkdownString('Loading') });
		model.acceptResponseProgress(request, { kind: 'progressMessage', id: 'activity', content: new MarkdownString('Still loading') });
		const replaced = rows();
		model.acceptResponseProgress(request, { kind: 'progressMessage', id: 'other', content: new MarkdownString(), remove: true });
		model.acceptResponseProgress(request, { kind: 'progressMessage', id: 'activity', content: new MarkdownString(), remove: true });
		const removed = rows();
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Answer') });

		assert.deepStrictEqual({ replaced, removed, final: rows() }, {
			replaced: ['activity:Still loading'],
			removed: [],
			final: ['markdownContent'],
		});
	});

	test('a refinement of the same model call updates usage without recounting its tokens', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		// The agent host reports one model call several times as its context attribution
		// and session cost resolve asynchronously. Those refinements must update the
		// stored usage without adding the call's completion tokens again.
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 1, sessionCopilotCredits: 1 });
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 1, sessionCopilotCredits: 5 });

		assert.deepStrictEqual({
			sessionCopilotCredits: request.response?.usage?.sessionCopilotCredits,
			completionTokenCount: request.response?.completionTokenCount,
		}, {
			sessionCopilotCredits: 5,
			completionTokenCount: 2,
		});
	});

	test('subagent credits alone do not report an empty context', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		request.response?.setSubagentCopilotCredits('subagent-1', 5);

		assert.strictEqual(request.response?.usage?.contextUsageKnown, false);
	});

	test('subagent credits are folded into parent response usage', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		request.response?.setSubagentCopilotCredits('subagent-1', 5);
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 2 });
		request.response?.setSubagentCopilotCredits('subagent-1', 6);
		request.response?.setSubagentCopilotCredits('subagent-1', 4);
		request.response?.setSubagentCopilotCredits('subagent-2', 3);
		request.response?.setSubagentCopilotCredits('invalid', Number.NaN);
		request.response?.setSubagentCopilotCredits('invalid', -1);

		assert.deepStrictEqual({ usage: request.response?.usage, completionTokenCount: request.response?.completionTokenCount, sessionCost: model.sessionCost }, {
			usage: { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 11 },
			completionTokenCount: 2,
			sessionCost: 11,
		});

		const restoredSeparateCosts = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: JSON.parse(JSON.stringify(model.toJSON())) as ISerializableChatData3, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		assert.strictEqual(restoredSeparateCosts.sessionCost, 11);
	});

	test('session credit status changes without numeric changes and survives serialization', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'image';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		for (const sessionCopilotCreditsStatus of ['complete', 'partial'] as const) {
			model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 2, sessionCopilotCredits: 1, sessionCopilotCreditsStatus });
			assert.strictEqual(model.sessionCostStatus, sessionCopilotCreditsStatus);
		}
		const restored = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: JSON.parse(JSON.stringify(model.toJSON())) as ISerializableChatData3, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		assert.deepStrictEqual({ cost: restored.sessionCost, status: restored.sessionCostStatus, tokens: restored.getRequests()[0].response?.completionTokenCount },
			{ cost: 1, status: 'partial', tokens: 2 });
	});

	test('aggregate-only billing updates a canceled chat and persists without changing its response', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'image', parts: [] }, { variables: [] }, 0);
		model.cancelRequest(request);
		const before = request.response?.toJSON();
		const changes: string[] = [];
		testDisposables.add(model.onDidChange(event => changes.push(event.kind)));
		const operationLog = new ChatSessionOperationLog();
		const initial = operationLog.createInitial(model);
		model.setSessionCost({ credits: 0.6, status: 'complete' });
		model.setSessionCost({ credits: 0.6, status: 'complete' });
		model.setSessionCost({ credits: 0.6, status: 'partial' });
		const mutation = operationLog.write(model);
		const logged = operationLog.read(mutation.op === 'replace' ? mutation.data : VSBuffer.concat([initial, mutation.data]));
		const exported = model.toJSON();
		const restored = testDisposables.add(instantiationService.createInstance(
			ChatModel, { value: JSON.parse(JSON.stringify(exported)) as ISerializableChatData3, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
		));
		assert.deepStrictEqual({
			cost: restored.sessionCost, status: restored.sessionCostStatus,
			response: request.response?.toJSON(), changes,
			persisted: exported.sessionCostInfo,
			logged: logged.sessionCostInfo,
		}, {
			cost: 0.6, status: 'partial', response: before,
			changes: ['setSessionCost', 'setSessionCost'],
			persisted: { credits: 0.6, status: 'partial' }, logged: { credits: 0.6, status: 'partial' },
		});
	});

	test('stale aggregate billing cannot erase newer response costs or claim they are complete', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'chat', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 4, copilotCredits: 0.85 });
		model.setSessionCost({ credits: 0.6, status: 'complete' });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 0.85, status: 'partial' });
		model.setSessionCost({ credits: 0.85, status: 'complete' });
		model.acceptResponseProgress(request, {
			kind: 'usage', promptTokens: 10, completionTokens: 4, copilotCredits: 0.85,
			sessionCopilotCredits: 0.85, sessionCopilotCreditsStatus: 'partial',
		});
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 0.85, status: 'partial' });
		model.setSessionCost({ credits: 0.85, status: 'complete' });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 0.85, status: 'complete' });
	});

	for (const source of ['response', 'aggregate', 'both'] as const) {
		test(`billing roundoff does not make complete ${source} totals partial`, () => {
			const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			let totalNanoAiu = 0;
			for (const nanoAiu of [100_000_000, 200_000_000]) {
				totalNanoAiu += nanoAiu;
				const request = model.addRequest({ text: 'image', parts: [] }, { variables: [] }, 0);
				model.acceptResponseProgress(request, {
					kind: 'usage', promptTokens: 1, completionTokens: 1, copilotCredits: nanoAiu / 1_000_000_000,
					...(source !== 'aggregate' ? { sessionCopilotCredits: totalNanoAiu / 1_000_000_000, sessionCopilotCreditsStatus: 'complete' as const } : {}),
				});
			}
			if (source !== 'response') {
				model.setSessionCost({ credits: 0.3, status: 'complete' });
			}
			const exported = model.toJSON();
			const restored = testDisposables.add(instantiationService.createInstance(
				ChatModel, { value: JSON.parse(JSON.stringify(exported)) as ISerializableChatData3, serializer: undefined! },
				{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
			));
			const statuses = [model.sessionCostStatus, restored.sessionCostStatus];
			restored.setSessionCost({ credits: 0.3, status: 'complete' });
			statuses.push(restored.sessionCostStatus);
			assert.deepStrictEqual(statuses, ['complete', 'complete', 'complete']);
		});
	}

	test('one nano-AIU of real unreported billing still makes a total partial', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		for (const nanoAiu of [100_000_000, 200_000_001]) {
			const request = model.addRequest({ text: 'image', parts: [] }, { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 1, completionTokens: 1, copilotCredits: nanoAiu / 1_000_000_000 });
		}
		model.setSessionCost({ credits: 0.3, status: 'complete' });
		const before = model.sessionCostStatus;
		model.setSessionCost({ credits: 300_000_001 / 1_000_000_000, status: 'complete' });
		assert.deepStrictEqual([before, model.sessionCostStatus], ['partial', 'complete']);
	});

	test('billing precision preserves fractional nano-AIU and long fractional sums', () => {
		const observations = [];
		for (const charges of [[0.25, 0.5], Array.from({ length: 100 }, () => 70_000_000)]) {
			const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			for (const nanoAiu of charges) {
				const request = model.addRequest({ text: 'image', parts: [] }, { variables: [] }, 0);
				model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 1, completionTokens: 1, copilotCredits: nanoAiu / 1_000_000_000 });
			}
			model.setSessionCost({ credits: charges.reduce((total, charge) => total + charge, 0) / 1_000_000_000, status: 'complete' });
			observations.push({ quarterNanoAiu: Math.round(model.sessionCost * 4_000_000_000), status: model.sessionCostStatus });
		}
		assert.deepStrictEqual(observations, [
			{ quarterNanoAiu: 3, status: 'complete' },
			{ quarterNanoAiu: 28_000_000_000, status: 'complete' },
		]);
	});

	test('aggregate-only billing preserves its maximum across stale snapshots and serialization', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		model.setSessionCost({ credits: 1, status: 'complete' });
		model.setSessionCost({ credits: 0.6, status: 'complete' });
		const exported = model.toJSON();
		const restored = testDisposables.add(instantiationService.createInstance(
			ChatModel, { value: JSON.parse(JSON.stringify(exported)) as ISerializableChatData3, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
		));
		assert.deepStrictEqual({
			live: model.sessionCostInfo,
			persisted: exported.sessionCostInfo,
			restored: restored.sessionCostInfo,
		}, {
			live: { credits: 1, status: 'partial' },
			persisted: { credits: 1, status: 'partial' },
			restored: { credits: 1, status: 'partial' },
		});
		model.setSessionCost({ credits: 1, status: 'complete' });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 1, status: 'complete' });
	});

	for (const reason of [ChatRequestRemovalReason.Removal, ChatRequestRemovalReason.Resend, ChatRequestRemovalReason.Adoption]) {
		test(`aggregate billing starts a new history scope after request removal (${reason})`, () => {
			const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			const retained = model.addRequest({ text: 'retained', parts: [] }, { variables: [] }, 0);
			model.acceptResponseProgress(retained, { kind: 'usage', promptTokens: 10, completionTokens: 4, copilotCredits: 0.25, sessionCopilotCredits: 0.25 });
			const removed = model.addRequest({ text: 'removed', parts: [] }, { variables: [] }, 0);
			model.acceptResponseProgress(removed, { kind: 'usage', promptTokens: 10, completionTokens: 4, copilotCredits: 0.75, sessionCopilotCredits: 1 });
			model.setSessionCost({ credits: 1, status: 'complete' });
			if (reason === ChatRequestRemovalReason.Adoption) {
				const destination = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
				destination.adoptRequest(removed);
			} else {
				model.removeRequest(removed.id, reason);
			}
			model.setSessionCost({ credits: 0.25, status: 'complete' });
			assert.deepStrictEqual(model.sessionCostInfo, { credits: 0.25, status: 'complete' });
			model.setSessionCost({ credits: 0.1, status: 'complete' });
			assert.deepStrictEqual(model.sessionCostInfo, { credits: 0.25, status: 'partial' });
			model.removeRequest(retained.id);
			model.setSessionCost({ credits: 0, status: 'complete' });
			assert.deepStrictEqual(model.sessionCostInfo, { credits: 0, status: 'complete' });
		});
	}

	test('aggregate billing does not reset for absent requests or checkpoint previews', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'preview', parts: [] }, { variables: [] }, 0);
		model.setSessionCost({ credits: 1, status: 'complete' });
		model.setCheckpoint(request.id);
		model.resetCheckpoint();
		model.removeRequest('not-in-history');
		model.setSessionCost({ credits: 0.6, status: 'complete' });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 1, status: 'partial' });
	});

	test('response-only billing reconciles complete and unavailable snapshots with the per-turn floor', () => {
		const cases = [
			{ copilotCredits: 0.6, sessionCopilotCredits: 0, sessionCopilotCreditsStatus: 'unavailable' },
			{ copilotCredits: 0.6, sessionCopilotCredits: 0, sessionCopilotCreditsStatus: 'complete' },
			{ copilotCredits: 0.6, sessionCopilotCredits: 0.6, sessionCopilotCreditsStatus: 'unavailable' },
			{ copilotCredits: 0.6, sessionCopilotCredits: 0.6, sessionCopilotCreditsStatus: 'complete' },
			{ copilotCredits: 0, sessionCopilotCredits: 0, sessionCopilotCreditsStatus: 'complete' },
			{ copilotCredits: 0, sessionCopilotCredits: 0, sessionCopilotCreditsStatus: 'unavailable' },
			{ copilotCredits: 0.6, sessionCopilotCredits: 0, sessionCopilotCreditsStatus: undefined },
		] as const;
		assert.deepStrictEqual(cases.map(usage => {
			const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			const request = model.addRequest({ text: 'image', parts: [] }, { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 4, ...usage });
			return { credits: model.sessionCost, status: model.sessionCostStatus };
		}), [
			{ credits: 0.6, status: 'partial' },
			{ credits: 0.6, status: 'partial' },
			{ credits: 0.6, status: 'partial' },
			{ credits: 0.6, status: 'complete' },
			{ credits: 0, status: 'complete' },
			{ credits: 0, status: 'unavailable' },
			{ credits: 0.6, status: undefined },
		]);
	});

	test('aggregate billing validates totals and preserves unknown and explicit zero statuses', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		assert.strictEqual(model.sessionCostInfo, undefined);
		for (const credits of [-1, NaN, Infinity]) {
			model.setSessionCost({ credits, status: 'complete' });
		}
		assert.strictEqual(model.sessionCostInfo, undefined);
		model.setSessionCost({ credits: 0 });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 0, status: undefined });
		model.setSessionCost({ credits: 0, status: 'unavailable' });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 0, status: 'unavailable' });
		model.setSessionCost({ credits: 0, status: 'complete' });
		assert.deepStrictEqual(model.sessionCostInfo, { credits: 0, status: 'complete' });
	});

	test('image consumption totals do not become chat context tokens on restore', () => {
		for (const completionTokens of [0, 4]) {
			const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			const text = 'image';
			const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
			model.acceptResponseProgress(request, {
				kind: 'usage', promptTokens: 10, completionTokens,
				modelTotals: [
					{ model: 'chat-model', inputTokens: 10, outputTokens: 4, cachedTokens: 0 },
					{ model: 'image-model', inputTokens: 21, outputTokens: 196, cachedTokens: 0 },
				],
			});
			const restored = testDisposables.add(instantiationService.createInstance(
				ChatModel,
				{ value: JSON.parse(JSON.stringify(model.toJSON())) as ISerializableChatData3, serializer: undefined! },
				{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
			));
			assert.deepStrictEqual([request, restored.getRequests()[0]].map(item => ({
				contextOutput: item.response?.usage?.completionTokens,
				consumptionOutput: item.response?.completionTokenCount,
			})), [
				{ contextOutput: completionTokens, consumptionOutput: 200 },
				{ contextOutput: completionTokens, consumptionOutput: 200 },
			]);
		}
	});

	test('legacy model totals do not become the last model call on restore', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'image', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 10, completionTokens: 200 });
		const exported = model.toJSON();
		// Legacy saves recorded no latest-call count.
		const { lastCallCompletionTokens: _lastCall, ...legacyRequest } = exported.requests[0];
		const totals = [
			undefined,
			[],
			[
				{ model: 'chat-model', inputTokens: 10, outputTokens: 4, cachedTokens: 0 },
				{ model: 'image-model', inputTokens: 21, outputTokens: 196, cachedTokens: 0 },
			],
		];
		assert.deepStrictEqual(totals.map(modelTotals => {
			const restored = testDisposables.add(instantiationService.createInstance(
				ChatModel, { value: { ...exported, requests: [{ ...legacyRequest, modelTotals }] }, serializer: undefined! },
				{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
			));
			const response = restored.getRequests()[0].response;
			return { contextOutput: response?.usage?.completionTokens, consumptionOutput: response?.completionTokenCount };
		}), [
			{ contextOutput: 200, consumptionOutput: 200 },
			{ contextOutput: 0, consumptionOutput: 0 },
			{ contextOutput: 0, consumptionOutput: 200 },
		]);
	});

	test('keeps the latest call\'s output separate from the whole-response total across save and restore', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'two calls', parts: [] }, { variables: [] }, 0);
		// Two model calls: 230 output tokens, then 20. The response's total is 250.
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 100, completionTokens: 230 });
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 330, completionTokens: 20 });
		const saved = model.toJSON();
		const restore = (requests: ISerializableChatData3['requests']) => testDisposables.add(instantiationService.createInstance(
			ChatModel, { value: { ...saved, requests }, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true },
		));
		const { lastCallCompletionTokens: _omitted, ...olderSave } = saved.requests[0];
		const restoredOlder = restore([olderSave]);
		const describe = (response: IChatResponseModel | undefined) => ({
			latestCall: response?.usage?.completionTokens,
			total: response?.completionTokenCount,
			latestCallKnown: response?.lastCallCompletionTokensKnown,
		});

		assert.deepStrictEqual({
			saved: { lastCallCompletionTokens: saved.requests[0].lastCallCompletionTokens, completionTokens: saved.requests[0].completionTokens },
			live: describe(request.response),
			restored: describe(restore(saved.requests).getRequests()[0].response),
			// An older save only kept the total: restored as before, with the latest call unknown.
			olderSave: describe(restoredOlder.getRequests()[0].response),
			// Saving it again must not present the total as the latest call.
			olderResaved: restoredOlder.toJSON().requests[0].lastCallCompletionTokens,
		}, {
			saved: { lastCallCompletionTokens: 20, completionTokens: 250 },
			live: { latestCall: 20, total: 250, latestCallKnown: true },
			restored: { latestCall: 20, total: 250, latestCallKnown: true },
			olderSave: { latestCall: 250, total: 250, latestCallKnown: false },
			olderResaved: undefined,
		});
	});

	test('the session total and the summed turns each provide a floor for session cost', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const addRequest = (text: string) => model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		// A turn from a backend that reports no session total (e.g. Claude) still counts.
		const first = addRequest('one');
		model.acceptResponseProgress(first, { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 2 });
		// The reported session total exceeds the summed turns because it also covers work
		// billed outside any turn, such as a compaction that ran between them.
		const second = addRequest('two');
		model.acceptResponseProgress(second, { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 3, sessionCopilotCredits: 9 });

		assert.strictEqual(model.sessionCost, 9);
		const restored = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: JSON.parse(JSON.stringify(model.toJSON())) as ISerializableChatData3, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		assert.strictEqual(restored.sessionCost, 9);

		// A later turn whose cost has not yet reached the reported total must not shrink
		// the session cost, and the summed turns take over once they exceed it.
		const third = addRequest('three');
		model.acceptResponseProgress(third, { kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 6 });
		assert.strictEqual(model.sessionCost, 11);
	});

	test('response details, elapsed time, and tokens roundtrip through serialization', () => {
		const completedAt = 1_752_012_405_000;
		const serializableData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'test-session',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [{
				requestId: 'req1',
				message: { text: 'hello', parts: [] },
				variableData: { variables: [] },
				timestamp: 1_752_012_321_000,
				response: [{ value: 'response', isTrusted: false }],
				result: { details: 'GPT-5.6 Sol' },
				modelState: { value: ResponseModelState.Complete, completedAt },
				responseTimestamp: 1_752_012_322_000,
				elapsedMs: 83_000,
				completionTokens: 1_234,
			}],
			responderUsername: 'bot',
		};
		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializableData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		const response = model.getRequests()[0].response;
		const serializedResponse = model.toJSON().requests[0];
		assert.deepStrictEqual({
			details: response?.result?.details,
			requestTimestamp: model.getRequests()[0].timestamp,
			visibleRequestTimestamp: model.getRequests()[0].requestTimestamp,
			responseTimestamp: response?.timestamp,
			completionTimestamp: response?.completionTimestamp,
			elapsedMs: response?.elapsedMs,
			completionTokens: response?.completionTokenCount,
			serializedDetails: serializedResponse.result?.details,
			serializedRequestTimestamp: serializedResponse.timestamp,
			serializedResponseTimestamp: serializedResponse.responseTimestamp,
			serializedElapsedMs: serializedResponse.elapsedMs,
			serializedCompletionTokens: serializedResponse.completionTokens,
		}, {
			details: 'GPT-5.6 Sol',
			requestTimestamp: 1_752_012_321_000,
			visibleRequestTimestamp: 1_752_012_321_000,
			responseTimestamp: 1_752_012_322_000,
			completionTimestamp: completedAt,
			elapsedMs: 83_000,
			completionTokens: 1_234,
			serializedDetails: 'GPT-5.6 Sol',
			serializedRequestTimestamp: 1_752_012_321_000,
			serializedResponseTimestamp: 1_752_012_322_000,
			serializedElapsedMs: 83_000,
			serializedCompletionTokens: 1_234,
		});
	});

	test('merges untimed thinking chunks with changing ids without inferring durations', () => {
		const clock = sinon.useFakeTimers({ now: 1000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const response = testDisposables.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'first', value: ['First'] });
		clock.tick(500);
		response.updateContent({ kind: 'thinking', id: 'second', value: [' thought'] });
		clock.tick(1000);
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Done') });

		assert.deepStrictEqual(response.value, [
			{ kind: 'thinking', id: 'first', value: 'First thought' },
			{ kind: 'markdownContent', content: new MarkdownString('Done') },
		]);
	});

	test('leaves reasoning untimed when response completes without a rendered row', () => {
		const clock = sinon.useFakeTimers({ now: 1000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'thinking', value: 'Still reasoning' });
		clock.tick(2300);
		request.response?.complete();

		const thinkingPart = request.response?.entireResponse.value.find(part => part.kind === 'thinking');
		assert.deepStrictEqual(thinkingPart, { kind: 'thinking', value: 'Still reasoning' });
	});

	test('keeps the recorded timing of restored reasoning instead of timing the replay', () => {
		const clock = sinon.useFakeTimers({ now: 9000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const response = testDisposables.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'recorded', value: 'Recorded reasoning', reasoningStartedAt: 1000, reasoningDurationMs: 4200 }, false, true);
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Between') }, false, true);
		response.updateContent({ kind: 'thinking', id: 'untimed', value: 'Untimed reasoning' }, false, true);
		clock.tick(800);
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Done') }, false, true);

		assert.deepStrictEqual(response.value.flatMap(part => part.kind === 'thinking'
			? [{ id: part.id, startedAt: part.reasoningStartedAt, durationMs: part.reasoningDurationMs }]
			: []), [
			{ id: 'recorded', startedAt: 1000, durationMs: 4200 },
			{ id: 'untimed', startedAt: undefined, durationMs: undefined },
		]);
	});

	test('reasoning without recorded timing stays untimed after reconnect and live output', () => {
		const clock = sinon.useFakeTimers({ now: 900_000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'Question', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'thinking', id: 'remote', value: 'Restored', reasoningTimingSource: 'provider' }, false, true);
		model.acceptResponseProgress(request, { kind: 'thinking', id: 'remote', value: ' continuation', reasoningTimingSource: 'provider' });
		clock.tick(5000);
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Remote answer') });
		model.acceptResponseProgress(request, { kind: 'thinking', id: 'local', value: 'Local reasoning' });
		clock.tick(2000);
		request.response?.complete();
		const restored = testDisposables.add(instantiationService.createInstance(ChatModel, { value: model.toJSON(), serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		assert.deepStrictEqual(restored.getRequests()[0].response?.entireResponse.value.filter(part => part.kind === 'thinking'), [
			{ kind: 'thinking', id: 'remote', value: 'Restored continuation', reasoningTimingSource: 'provider' },
			{ kind: 'thinking', id: 'local', value: 'Local reasoning' },
		]);
	});

	test('provider-owned timing accepts a late recorded zero without a client-clock fallback', () => {
		const response = testDisposables.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'remote', value: 'Reasoning', reasoningTimingSource: 'provider' });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Answer') });
		response.updateContent({ kind: 'thinking', id: 'remote', value: '', reasoningTimingSource: 'provider', reasoningDurationMs: 0 });

		assert.deepStrictEqual(response.value[0], { kind: 'thinking', id: 'remote', value: 'Reasoning', reasoningTimingSource: 'provider', reasoningDurationMs: 0 });
	});

	test('applies timing-only reasoning updates without replaying text or measuring a remote clock', () => {
		const clock = sinon.useFakeTimers({ now: 900_000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const response = testDisposables.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'reasoning', value: 'First', reasoningStartedAt: 1000 });
		response.updateContent({ kind: 'thinking', id: 'reasoning', value: ' thought', reasoningStartedAt: 1000 });
		const renderedPart = response.value[0];
		clock.tick(5000);
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Done') });
		response.updateContent({ kind: 'thinking', id: 'reasoning', value: '', reasoningDurationMs: 45_000 });

		assert.deepStrictEqual({ parts: response.value, keepsRenderedPart: response.value[0] === renderedPart }, {
			parts: [
				{ kind: 'thinking', id: 'reasoning', value: 'First thought', reasoningStartedAt: 1000, reasoningDurationMs: 45_000 },
				{ kind: 'markdownContent', content: new MarkdownString('Done') },
			],
			keepsRenderedPart: true,
		});
	});

	test('managed reasoning remains one run across notifications and SDK completion markers', () => {
		const response = testDisposables.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'run', value: 'First', reasoningStartedAt: 1000 });
		response.updateContent({ kind: 'systemNotification', content: new MarkdownString('Background work completed') });
		response.updateContent({ kind: 'thinking', value: '' });
		response.updateContent({ kind: 'thinking', id: 'run', value: 'Second', reasoningStartedAt: 1000 });
		response.updateContent({ kind: 'thinking', id: 'run', value: [''], reasoningDurationMs: 5000 });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Between') });
		response.updateContent({ kind: 'thinking', id: 'next', value: 'Next', reasoningStartedAt: 8000, reasoningDurationMs: 12_000 });

		assert.deepStrictEqual(response.value, [
			{ kind: 'thinking', id: 'run', value: 'FirstSecond', reasoningStartedAt: 1000, reasoningDurationMs: 5000 },
			{ kind: 'systemNotification', content: new MarkdownString('Background work completed') },
			{ kind: 'markdownContent', content: new MarkdownString('Between') },
			{ kind: 'thinking', id: 'next', value: 'Next', reasoningStartedAt: 8000, reasoningDurationMs: 12_000 },
		]);
	});

	test('keeps consecutive provider reasoning ids distinct with or without recorded durations', () => {
		const response = testDisposables.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'first', value: 'First', reasoningDurationMs: 45_000 });
		response.updateContent({ kind: 'thinking', id: 'second', value: 'Second', reasoningDurationMs: 0 });
		response.updateContent({ kind: 'thinking', id: 'third', value: 'Third', reasoningTimingSource: 'provider' });
		response.updateContent({ kind: 'thinking', id: 'fourth', value: 'Fourth', reasoningTimingSource: 'provider' });

		assert.deepStrictEqual(response.value, [
			{ kind: 'thinking', id: 'first', value: 'First', reasoningDurationMs: 45_000 },
			{ kind: 'thinking', id: 'second', value: 'Second', reasoningDurationMs: 0 },
			{ kind: 'thinking', id: 'third', value: 'Third', reasoningTimingSource: 'provider' },
			{ kind: 'thinking', id: 'fourth', value: 'Fourth', reasoningTimingSource: 'provider' },
		]);
	});

	test('recorded reasoning timing survives chat model serialization and restoration', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const request = model.addRequest({ text: 'hello', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'thinking', id: 'reasoning', value: 'Working through it', reasoningStartedAt: 1000, reasoningDurationMs: 45_000 });
		request.response?.complete();
		const restored = testDisposables.add(instantiationService.createInstance(ChatModel, { value: model.toJSON(), serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		assert.deepStrictEqual(restored.getRequests()[0].response?.entireResponse.value, [
			{ kind: 'thinking', id: 'reasoning', value: 'Working through it', reasoningStartedAt: 1000, reasoningDurationMs: 45_000 },
		]);
	});

	test('leaves tool calls replayed from history untimed', async () => {
		const clock = sinon.useFakeTimers({ now: 9000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const response = testDisposables.add(new Response([]));
		const rebuilt = new ChatToolInvocation({ invocationMessage: 'Reading a.ts' }, { id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal }, 'rebuilt', undefined, {});
		response.updateContent(rebuilt, false, true);
		response.updateContent({ kind: 'externalToolInvocationUpdate', toolCallId: 'external', toolName: 'search', isComplete: true, invocationMessage: 'Searched' }, false, true);
		response.updateContent({ kind: 'externalToolInvocationUpdate', toolCallId: 'live', toolName: 'search', isComplete: false, invocationMessage: 'Searching' });
		clock.tick(700);
		response.updateContent({ kind: 'externalToolInvocationUpdate', toolCallId: 'live', toolName: 'search', isComplete: true, invocationMessage: 'Searched' });
		clock.tick(300);
		await rebuilt.didExecuteTool(undefined);

		assert.deepStrictEqual(response.value.flatMap(part => part.kind === 'toolInvocation'
			? [{ toolCallId: part.toolCallId, startedAt: part.startedAt, completedAt: part.completedAt }]
			: []), [
			{ toolCallId: 'rebuilt', startedAt: undefined, completedAt: undefined },
			{ toolCallId: 'external', startedAt: undefined, completedAt: undefined },
			{ toolCallId: 'live', startedAt: 9000, completedAt: 9700 },
		]);
	});

	test('addCompleteRequest', async function () {
		const model1 = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const text = 'hello';
		const request1 = model1.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0, undefined, undefined, undefined, undefined, undefined, undefined, true);

		assert.strictEqual(request1.isCompleteAddedRequest, true);
		assert.strictEqual(request1.response!.isCompleteAddedRequest, true);
		assert.strictEqual(request1.shouldBeRemovedOnSend, undefined);
		assert.strictEqual(request1.response!.shouldBeRemovedOnSend, undefined);
	});

	test('deserialization marks unused question carousels as used', async () => {
		const serializableData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'test-session',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [{
				requestId: 'req1',
				message: { text: 'hello', parts: [] },
				variableData: { variables: [] },
				response: [
					{ value: 'some text', isTrusted: false },
					{
						kind: 'questionCarousel' as const,
						questions: [{ id: 'q1', title: 'Question 1', type: 'text' as const }],
						allowSkip: true,
						resolveId: 'resolve1',
						isUsed: false,
					},
				],
				modelState: { value: 2 /* ResponseModelState.Cancelled */, completedAt: Date.now() },
			}],
			responderUsername: 'bot',
		};

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializableData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1);
		const response = requests[0].response!;

		// The question carousel should be marked as used after deserialization
		const carouselPart = response.response.value.find(p => p.kind === 'questionCarousel');
		assert.ok(carouselPart);
		assert.strictEqual(carouselPart.isUsed, true);

		// The response should be complete (not stuck in NeedsInput)
		assert.strictEqual(response.isComplete, true);
	});

	test('inputModel.toJSON filters extension-contributed contexts', async function () {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const fileAttachment: IChatRequestFileEntry = {
			kind: 'file',
			value: URI.parse('file:///test.ts'),
			id: 'file-id',
			name: 'test.ts',
		};

		const stringContextValue: StringChatContextValue = {
			value: 'pr-content',
			name: 'PR #123',
			iconPath: Codicon.gitPullRequest,
			uri: URI.parse('pr://123'),
			handle: 1
		};

		const stringAttachment: IChatRequestStringVariableEntry = {
			kind: 'string',
			value: 'pr-content',
			id: 'string-id',
			name: 'PR #123',
			iconPath: Codicon.gitPullRequest,
			uri: URI.parse('pr://123'),
			handle: 1
		};

		const implicitWithStringContext: IChatRequestImplicitVariableEntry = {
			kind: 'implicit',
			isFile: true,
			value: stringContextValue,
			uri: URI.parse('pr://123'),
			isSelection: false,
			enabled: true,
			id: 'implicit-string-id',
			name: 'PR Context',
		};

		const implicitWithUri: IChatRequestImplicitVariableEntry = {
			kind: 'implicit',
			isFile: true,
			value: URI.parse('file:///current.ts'),
			uri: URI.parse('file:///current.ts'),
			isSelection: false,
			enabled: true,
			id: 'implicit-uri-id',
			name: 'current.ts',
		};

		model.inputModel.setState({
			attachments: [fileAttachment, stringAttachment, implicitWithStringContext, implicitWithUri],
			inputText: 'test'
		});

		const serialized = model.inputModel.toJSON();
		assert.ok(serialized);

		// Should filter out string attachments and implicit attachments with StringChatContextValue
		// Should keep file attachments and implicit attachments with URI values
		assert.deepStrictEqual(serialized.attachments, [fileAttachment, implicitWithUri]);
	});

	test('inputModel.setState preserves contrib keys owned by other writers', async function () {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		model.inputModel.setState({ contrib: { serviceOwnedKey: true } });
		model.inputModel.setState({ inputText: 'typing', contrib: { widgetOwnedKey: 'from-widget' } });

		assert.deepStrictEqual(model.inputModel.state.get()?.contrib, {
			serviceOwnedKey: true,
			widgetOwnedKey: 'from-widget',
		});
	});

	test('input model serialization preserves chat-local configuration provenance', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		model.inputModel.setState({
			selectedModel: { identifier: 'test/model', metadata: upcastPartial<ILanguageModelChatMetadata>({ name: 'Test' }) },
			modelConfiguration: { reasoningEffort: 'low' },
			modelConfigurationIsTransient: true,
		});
		const state = reviveSerializableInputState(JSON.parse(JSON.stringify(model.inputModel.toJSON())));
		assert.deepStrictEqual({
			configuration: state.modelConfiguration,
			transient: state.modelConfigurationIsTransient,
		}, { configuration: { reasoningEffort: 'low' }, transient: true });
	});

	test('modeInfo roundtrips through serialization', async () => {
		const modeInfo: IChatRequestModeInfo = {
			kind: ChatModeKind.Agent,
			isBuiltin: false,
			telemetryModeId: 'custom',
			modeInstructions: {
				name: 'plan',
				content: 'You are a planning agent',
				toolReferences: [],
			},
			applyCodeBlockSuggestionId: undefined,
		};

		const serializableData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'test-modeinfo-session',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'bot',
			requests: [{
				requestId: 'req1',
				message: { text: 'plan something', parts: [] },
				variableData: { variables: [] },
				response: [{ value: 'Here is my plan', isTrusted: false }],
				modelState: { value: 1 /* ResponseModelState.Complete */, completedAt: Date.now() },
				modeInfo,
			}],
		};

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializableData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1);
		assert.deepStrictEqual(requests[0].modeInfo, modeInfo);

		// Verify roundtrip through toExport
		const exported = model.toExport();
		assert.strictEqual(exported.requests.length, 1);
		assert.deepStrictEqual(exported.requests[0].modeInfo, modeInfo);
	});

	test('restores legacy top-level modelConfiguration into selectedModel (backwards compat)', async () => {
		const legacyConfig = { thinkingEffort: 'high', contextSize: 2000 };

		// Old format: modelConfiguration was persisted as a sibling of selectedModel
		// rather than nested inside it.
		const legacyInputState = {
			attachments: [],
			contrib: {},
			inputText: 'draft',
			selections: [],
			mode: { id: ChatModeKind.Agent, kind: ChatModeKind.Agent },
			selectedModel: { identifier: 'copilot/gpt', metadata: { name: 'GPT' } },
			modelConfiguration: legacyConfig,
		};

		const serializableData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'legacy-model-config-session',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'bot',
			requests: [],
			inputState: legacyInputState as unknown as ISerializableChatModelInputState,
		};

		const model = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializableData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));

		// Legacy config is recovered into the in-memory input state...
		assert.deepStrictEqual(model.inputModel.state.get()?.modelConfiguration, legacyConfig);

		// ...and re-serializes into the new nested shape with no top-level field.
		const serialized = model.inputModel.toJSON();
		assert.deepStrictEqual(serialized?.selectedModel?.modelConfiguration, legacyConfig);
		assert.strictEqual((serialized as { modelConfiguration?: unknown }).modelConfiguration, undefined);
	});
});

suite('Response', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('notifies authentication completion without a mounted content part', () => {
		const response = store.add(new Response([]));
		const servers = observableValue<readonly IChatMcpAuthenticationRequiredServer[]>('servers', []);
		const authentication: IChatMcpAuthenticationRequired = {
			kind: 'mcpAuthenticationRequired',
			sessionResource: URI.parse('chat-session://test/authentication'),
			servers,
			isUsed: false,
		};
		const updates: { isUsed: boolean; servers: number }[] = [];
		store.add(response.onDidChangeValue(() => updates.push({ isUsed: authentication.isUsed, servers: servers.get().length })));
		response.updateContent(authentication);
		servers.set([{ id: 'mcp', name: 'MCP', resource: 'https://example.com/mcp' }], undefined);
		authentication.isUsed = true;
		servers.set([], undefined);
		servers.set([], undefined);
		assert.deepStrictEqual(updates, [
			{ isUsed: false, servers: 0 },
			{ isUsed: false, servers: 1 },
			{ isUsed: true, servers: 0 },
		]);
	});

	test('mergeable markdown', async () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('markdown1'), kind: 'markdownContent' });
		response.updateContent({ content: new MarkdownString('markdown2'), kind: 'markdownContent' });
		await assertSnapshot(response.value);

		assert.strictEqual(response.toString(), 'markdown1markdown2');
	});

	test('merging streaming markdown and reasoning stops at the last eligible part', () => {
		let historyReads = 0;
		const response = store.add(new Response([{
			get kind(): 'warning' { historyReads++; return 'warning'; },
			content: new MarkdownString('History'),
		}]));
		response.updateContent({ kind: 'thinking', value: 'First' });
		historyReads = 0;
		response.updateContent({ kind: 'thinking', value: ' thought' });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('First') });
		response.updateContent({ kind: 'externalEdit', uri: URI.file('/workspace/child.ts'), editKind: 'edit', subAgentInvocationId: 'child' });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString(' answer') });

		const parts = response.value.slice(1).map(part => part.kind === 'thinking' ? part.value : part.kind === 'markdownContent' ? part.content.value : part.kind);
		assert.deepStrictEqual({ historyReads, parts }, {
			historyReads: 0, parts: ['First thought', 'First answer', 'externalEdit'],
		});
	});

	test('mergeable markdown across nested subagent progress', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('I'), kind: 'markdownContent' });
		response.updateContent(ChatToolInvocation.createStreaming({
			toolCallId: 'child-tool',
			toolId: 'view',
			toolData: {
				id: 'view',
				modelDescription: 'Read a file',
				displayName: 'Reading',
				source: ToolDataSource.Internal,
			},
			subagentInvocationId: 'parent-tool',
		}));
		response.updateContent({ content: new MarkdownString('\'ve launched a background agent.'), kind: 'markdownContent' });

		assert.deepStrictEqual(response.value.map(part => part.kind === 'markdownContent'
			? { kind: part.kind, content: part.content.value }
			: { kind: part.kind }), [
			{ kind: 'markdownContent', content: 'I\'ve launched a background agent.' },
			{ kind: 'toolInvocation' },
		]);
	});

	for (const restored of [false, true]) {
		test(`child edits do not split parent code fences (restored=${restored})`, () => {
			const prefix = { kind: 'markdownContent', content: new MarkdownString('Before\n\n```ts\nconst value = ') } as const;
			const edit = {
				kind: 'externalEdit', uri: URI.file('/workspace/child.ts'), editKind: 'edit',
				subAgentInvocationId: 'parent-subagent', undoStopId: 'child-patch', diff: { added: 1, removed: 0 },
			} as const;
			const response = store.add(new Response(restored ? [prefix, edit] : []));
			if (!restored) {
				response.updateContent(prefix);
				response.updateContent(edit);
			}
			response.updateContent({ kind: 'markdownContent', content: new MarkdownString('42;\n```\nAfter') });

			assert.deepStrictEqual(response.value.map(part => part.kind === 'markdownContent' ? { kind: part.kind, content: part.content.value } : part), [
				{ kind: 'markdownContent', content: 'Before\n\n```ts\nconst value = 42;\n```\nAfter' },
				edit,
			]);
		});
	}

	for (const isStandalone of [false, true]) {
		test(`subagent file metadata preserves its Markdown boundary (standalone=${isStandalone})`, () => {
			const response = store.add(new Response([]));
			response.updateContent({ kind: 'markdownContent', content: new MarkdownString('```ts\nconst value = ') });
			response.updateContent({ kind: 'codeblockUri', uri: URI.file('/workspace/child.ts'), isEdit: true, subAgentInvocationId: 'agent', isStandalone });
			response.updateContent({ kind: 'markdownContent', content: new MarkdownString('42;\n```') });
			assert.deepStrictEqual(response.value.map(part => part.kind === 'markdownContent' ? part.content.value : part.kind), isStandalone
				? ['```ts\nconst value = 42;\n```', 'codeblockUri']
				: ['```ts\nconst value = ', 'codeblockUri', '42;\n```']);
			assert.strictEqual(response.toString(), '```ts\nconst value = 42;\n```\n\nfile:///workspace/child.ts');
		});
	}

	test('legacy empty scaffolding leaves no whitespace-only copy blocks', () => {
		const response = store.add(new Response([
			{ kind: 'markdownContent', content: new MarkdownString('```\n') },
			{ kind: 'codeblockUri', uri: URI.file('/workspace/child.ts'), isEdit: true, subAgentInvocationId: 'agent' },
			{ kind: 'markdownContent', content: new MarkdownString('\n```\n\n') },
		]));
		assert.strictEqual(response.toString(), 'file:///workspace/child.ts');
	});

	test('mergeable thinking across nested subagent progress', () => {
		const response = store.add(new Response([]));
		response.updateContent({ kind: 'thinking', id: 'reasoning', value: '**Evaluating battle strategies**\n\nThere is a chance to counter, given its solid' });
		response.updateContent(ChatToolInvocation.createStreaming({
			toolCallId: 'child-tool',
			toolId: 'view',
			toolData: {
				id: 'view',
				modelDescription: 'Read a file',
				displayName: 'Reading',
				source: ToolDataSource.Internal,
			},
			subagentInvocationId: 'parent-tool',
		}));
		response.updateContent({
			kind: 'externalEdit', uri: URI.file('/workspace/child.ts'), editKind: 'edit',
			subAgentInvocationId: 'parent-tool',
		});
		response.updateContent({ kind: 'thinking', id: 'reasoning', value: ' base stats.' });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Done') });

		assert.deepStrictEqual(response.value.map(part => part.kind === 'thinking'
			? { kind: part.kind, id: part.id, value: part.value }
			: { kind: part.kind }), [
			{ kind: 'thinking', id: 'reasoning', value: '**Evaluating battle strategies**\n\nThere is a chance to counter, given its solid base stats.' },
			{ kind: 'toolInvocation' },
			{ kind: 'externalEdit' },
			{ kind: 'markdownContent' },
		]);
	});

	test('not mergeable markdown', async () => {
		const response = store.add(new Response([]));
		const md1 = new MarkdownString('markdown1');
		md1.supportHtml = true;
		response.updateContent({ content: md1, kind: 'markdownContent' });
		response.updateContent({ content: new MarkdownString('markdown2'), kind: 'markdownContent' });
		await assertSnapshot(response.value);
	});

	for (const alreadyComplete of [false, true]) {
		test(`notifies when a completed tool is promoted to a subagent (alreadyComplete=${alreadyComplete})`, async () => {
			const response = store.add(new Response([]));
			const invocation = new ChatToolInvocation(
				{ invocationMessage: 'Delegating work' },
				{ id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal },
				'launch', undefined, { mode: 'background' },
			);
			if (alreadyComplete) {
				await invocation.didExecuteTool(undefined);
			}
			response.updateContent(invocation);
			if (!alreadyComplete) {
				await invocation.didExecuteTool(undefined);
			}
			const changes: Array<string | undefined> = [];
			store.add(response.onDidChangeValue(() => changes.push(invocation.toolSpecificData?.kind)));

			invocation.notifyToolSpecificDataChanged();
			invocation.toolSpecificData = { kind: 'subagent', hasStarted: true, isActive: true };
			invocation.notifyToolSpecificDataChanged();
			invocation.toolSpecificData.isActive = false;
			invocation.notifyToolSpecificDataChanged();

			assert.deepStrictEqual(changes, ['subagent']);
		});
	}

	test('clearing a response releases completed tool presentation observers', async () => {
		const response = store.add(new Response([]));
		const invocation = new ChatToolInvocation(
			{ invocationMessage: 'Delegating work' },
			{ id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal },
			'launch', undefined, {},
		);
		response.updateContent(invocation);
		await invocation.didExecuteTool(undefined);
		response.clear();
		let changes = 0;
		store.add(response.onDidChangeValue(() => changes++));

		invocation.toolSpecificData = { kind: 'subagent', hasStarted: true, isActive: true };
		invocation.notifyToolSpecificDataChanged();

		assert.deepStrictEqual({ changes, parts: response.value }, { changes: 0, parts: [] });
	});

	test('resolved Auto routing replaces the row that is still routing', () => {
		const response = store.add(new Response([]));
		response.updateContent({ kind: 'autoModeResolution' });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Working on it.') });
		response.updateContent({ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' } });
		// Later routes each start their own row, including a switch back to a
		// model used earlier in the turn.
		response.updateContent({ kind: 'autoModeResolution', resolved: { id: 'gpt-5.5', name: 'GPT-5.5' } });
		response.updateContent({ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' } });

		assert.deepStrictEqual(response.value.map(part => part.kind === 'autoModeResolution' ? part : { kind: part.kind }), [
			{ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' } },
			{ kind: 'markdownContent' },
			{ kind: 'autoModeResolution', resolved: { id: 'gpt-5.5', name: 'GPT-5.5' } },
			{ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' } },
		]);
	});

	test('what a model router reports later updates its row', () => {
		const response = store.add(new Response([]));
		const picked = { kind: 'autoModeResolution' as const, router: 'Daily Driver', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' } };
		response.updateContent({ kind: 'autoModeResolution', router: 'Daily Driver' });
		response.updateContent(picked);
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Working on it.') });
		response.updateContent({ ...picked, decisionChat: 'ahp-chat:/decisions' });

		assert.deepStrictEqual(response.value.map(part => part.kind === 'autoModeResolution' ? part : { kind: part.kind }), [
			{ ...picked, decisionChat: 'ahp-chat:/decisions' },
			{ kind: 'markdownContent' },
		]);
	});

	test('system notification remains distinct from later response content', () => {
		const response = store.add(new Response([]));
		response.updateContent({ kind: 'systemNotification', content: new MarkdownString('Background command completed') });
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Finished processing output.') });

		assert.deepStrictEqual({
			kinds: response.value.map(part => part.kind),
			text: response.toString(),
		}, {
			kinds: ['systemNotification', 'markdownContent'],
			text: 'Background command completed\n\nFinished processing output.',
		});
	});

	test('system notification keeps streaming tool progress at the response tail', () => {
		const response = store.add(new Response([]));
		response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Checking the workspace.') });
		response.updateContent(ChatToolInvocation.createStreaming({
			toolCallId: 'tool-call-1',
			toolId: 'view',
			toolData: {
				id: 'view',
				modelDescription: 'Read a file',
				displayName: 'Reading',
				source: ToolDataSource.Internal,
			},
		}));
		response.updateContent({ kind: 'systemNotification', content: new MarkdownString('Background agent completed') });

		assert.deepStrictEqual(response.value.map(part => part.kind), [
			'markdownContent',
			'systemNotification',
			'toolInvocation',
		]);
	});

	test('system notification does not reorder an older streaming tool around a progress task', async () => {
		const response = store.add(new Response([]));
		const deferred = new DeferredPromise<string | void>();
		const progressTask: IChatTask = {
			kind: 'progressTask',
			content: new MarkdownString('Waiting for task'),
			deferred,
			progress: [],
			onDidAddProgress: Event.None,
			add: () => { },
			complete: result => deferred.complete(result),
			task: () => deferred.p,
			isSettled: () => deferred.isSettled,
			toJSON: () => ({ kind: 'progressTaskSerialized', content: progressTask.content, progress: progressTask.progress }),
		};
		response.updateContent(ChatToolInvocation.createStreaming({
			toolCallId: 'tool-call-1',
			toolId: 'view',
			toolData: {
				id: 'view',
				modelDescription: 'Read a file',
				displayName: 'Reading',
				source: ToolDataSource.Internal,
			},
		}));
		response.updateContent(progressTask);
		response.updateContent({ kind: 'systemNotification', content: new MarkdownString('Background agent completed') });

		progressTask.complete('Task completed');
		await progressTask.task();

		assert.deepStrictEqual(response.value.map(part =>
			part.kind === 'progressTask' || part.kind === 'systemNotification'
				? { kind: part.kind, content: part.content.value }
				: { kind: part.kind }), [
			{ kind: 'toolInvocation' },
			{ kind: 'progressTask', content: 'Task completed' },
			{ kind: 'systemNotification', content: 'Background agent completed' },
		]);
	});

	test('inline reference', async () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('text before '), kind: 'markdownContent' });
		response.updateContent({ inlineReference: URI.parse('https://microsoft.com/'), kind: 'inlineReference' });
		response.updateContent({ content: new MarkdownString(' text after'), kind: 'markdownContent' });
		await assertSnapshot(response.value);

		assert.strictEqual(response.toString(), 'text before https://microsoft.com/ text after');

	});

	test('resolve inline reference updates existing response content', () => {
		const uri = URI.parse('file:///workspace/foo.ts');
		const response = store.add(new Response([]));
		response.updateContent({
			kind: 'inlineReference',
			resolveId: 'resolve1',
			inlineReference: { uri, range: new Range(1, 1, 1, 1) },
			name: 'Foo',
		});

		let changes = 0;
		store.add(response.onDidChangeValue(() => changes++));

		const didResolve = response.resolveInlineReference('resolve1', {
			kind: 'inlineReference',
			inlineReference: {
				name: 'Foo',
				kind: SymbolKind.Class,
				location: { uri, range: new Range(2, 7, 2, 10) },
			},
		});
		const resolved = response.value[0];
		const resolvedReference = resolved.kind === 'inlineReference' ? resolved.inlineReference : undefined;

		assert.deepStrictEqual({
			didResolve,
			changes,
			responseText: response.toString(),
			resolvedReference,
		}, {
			didResolve: true,
			changes: 1,
			responseText: '`Foo`',
			resolvedReference: {
				name: 'Foo',
				kind: SymbolKind.Class,
				location: { uri, range: new Range(2, 7, 2, 10) },
			},
		});
	});

	test('resolve inline reference updates display name when provided', () => {
		const uri = URI.parse('file:///workspace/foo.ts');
		const response = store.add(new Response([]));
		response.updateContent({
			kind: 'inlineReference',
			resolveId: 'resolve1',
			inlineReference: { uri, range: new Range(1, 1, 1, 1) },
			name: 'Foo',
		});

		const didResolve = response.resolveInlineReference('resolve1', {
			kind: 'inlineReference',
			inlineReference: {
				name: 'Foo',
				kind: SymbolKind.Class,
				location: { uri, range: new Range(2, 7, 2, 10) },
			},
			name: 'Resolved Foo',
		});
		const resolved = response.value[0];

		assert.deepStrictEqual({
			didResolve,
			displayName: resolved.kind === 'inlineReference' ? resolved.name : undefined,
			responseText: response.toString(),
		}, {
			didResolve: true,
			displayName: 'Resolved Foo',
			responseText: '`Foo`',
		});
	});

	test('resolve inline reference returns false for an unknown resolve id', () => {
		const uri = URI.parse('file:///workspace/foo.ts');
		const response = store.add(new Response([]));
		response.updateContent({
			kind: 'inlineReference',
			resolveId: 'resolve1',
			inlineReference: { uri, range: new Range(1, 1, 1, 1) },
			name: 'Foo',
		});

		let changes = 0;
		store.add(response.onDidChangeValue(() => changes++));

		const didResolve = response.resolveInlineReference('missing', {
			kind: 'inlineReference',
			inlineReference: {
				name: 'Foo',
				kind: SymbolKind.Class,
				location: { uri, range: new Range(2, 7, 2, 10) },
			},
		});

		assert.deepStrictEqual({
			didResolve,
			changes,
			responseText: response.toString(),
		}, {
			didResolve: false,
			changes: 0,
			responseText: '`foo.ts:1`',
		});
	});

	test('inline file reference copies as code with its line suffix', () => {
		// Matches what the inline anchor widget renders, and keeps names containing `*` or `_`
		// intact when the copied markdown is rendered somewhere else.
		const uri = URI.parse('file:///workspace/foo.ts');
		const response = store.add(new Response([]));
		response.updateContent({ kind: 'inlineReference', inlineReference: { uri, range: new Range(42, 1, 42, 8) } });
		response.updateContent({ content: new MarkdownString(' and '), kind: 'markdownContent' });
		response.updateContent({ kind: 'inlineReference', inlineReference: { uri, range: new Range(10, 1, 20, 1) } });
		response.updateContent({ content: new MarkdownString(' and '), kind: 'markdownContent' });
		response.updateContent({ kind: 'inlineReference', inlineReference: uri });

		assert.strictEqual(response.toString(), '`foo.ts:42` and `foo.ts:10-20` and `foo.ts`');
	});

	test('consolidated edit summary', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('Some content before edits'), kind: 'markdownContent' });
		response.updateContent({ kind: 'textEditGroup', uri: URI.parse('file:///file1.ts'), edits: [], state: undefined, done: true });
		response.updateContent({ kind: 'textEditGroup', uri: URI.parse('file:///file2.ts'), edits: [], state: undefined, done: true });
		response.updateContent({ content: new MarkdownString('Some content after edits'), kind: 'markdownContent' });

		// Should have single "Made changes." at the end instead of multiple entries
		const responseString = response.toString();
		const madeChangesCount = (responseString.match(/Made changes\./g) || []).length;
		assert.strictEqual(madeChangesCount, 1, 'Should have exactly one "Made changes." message');
		assert.ok(responseString.includes('Some content before edits'), 'Should include content before edits');
		assert.ok(responseString.includes('Some content after edits'), 'Should include content after edits');
		assert.ok(responseString.endsWith('Made changes.'), 'Should end with "Made changes."');
	});

	test('no edit summary when no edits', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('Some content'), kind: 'markdownContent' });
		response.updateContent({ content: new MarkdownString('More content'), kind: 'markdownContent' });

		// Should not have "Made changes." when there are no edit groups
		const responseString = response.toString();
		assert.ok(!responseString.includes('Made changes.'), 'Should not include "Made changes." when no edits present');
		assert.strictEqual(responseString, 'Some contentMore content');
	});

	test('consolidated edit summary with clear operation', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('Initial content'), kind: 'markdownContent' });
		response.updateContent({ kind: 'textEditGroup', uri: URI.parse('file:///file1.ts'), edits: [], state: undefined, done: true });
		response.updateContent({ kind: 'clearToPreviousToolInvocation', reason: 1 });
		response.updateContent({ content: new MarkdownString('Content after clear'), kind: 'markdownContent' });
		response.updateContent({ kind: 'textEditGroup', uri: URI.parse('file:///file2.ts'), edits: [], state: undefined, done: true });

		// Should only show "Made changes." for edits after the clear operation
		const responseString = response.toString();
		const madeChangesCount = (responseString.match(/Made changes\./g) || []).length;
		assert.strictEqual(madeChangesCount, 1, 'Should have exactly one "Made changes." message after clear');
		assert.ok(responseString.includes('Content after clear'), 'Should include content after clear');
		assert.ok(!responseString.includes('Initial content'), 'Should not include content before clear');
		assert.ok(responseString.endsWith('Made changes.'), 'Should end with "Made changes."');
	});

	test('textEdit merges edits for same URI when not done', () => {
		const response = store.add(new Response([]));
		const uri = URI.parse('file:///file1.ts');

		response.updateContent({
			kind: 'textEdit',
			uri,
			edits: [{ range: new Range(1, 1, 1, 1), text: 'edit1' }],
			done: false,
			isExternalEdit: true
		});

		response.updateContent({
			kind: 'textEdit',
			uri,
			edits: [{ range: new Range(2, 1, 2, 1), text: 'edit2' }],
			done: true
		});

		const textEditGroups = response.value.filter(p => p.kind === 'textEditGroup');
		assert.strictEqual(textEditGroups.length, 1, 'Should have exactly one textEditGroup');
		assert.strictEqual(textEditGroups[0].edits.length, 2, 'Should have two edit batches merged');
		assert.strictEqual(textEditGroups[0].done, true, 'Should be marked as done after final edit');
		assert.strictEqual(textEditGroups[0].isExternalEdit, true, 'Should preserve isExternalEdit flag from first edit');
	});

	test('textEdit does not merge edits when previous is done', () => {
		const response = store.add(new Response([]));
		const uri = URI.parse('file:///file1.ts');

		response.updateContent({
			kind: 'textEdit',
			uri,
			edits: [{ range: new Range(1, 1, 1, 1), text: 'edit1' }],
			done: true
		});

		response.updateContent({
			kind: 'textEdit',
			uri,
			edits: [{ range: new Range(2, 1, 2, 1), text: 'edit2' }],
			done: true
		});

		const textEditGroups = response.value.filter(p => p.kind === 'textEditGroup');
		assert.strictEqual(textEditGroups.length, 2, 'Should have two separate textEditGroups');
	});

	test('textEdit does not merge edits for different URIs', () => {
		const response = store.add(new Response([]));

		response.updateContent({
			kind: 'textEdit',
			uri: URI.parse('file:///file1.ts'),
			edits: [{ range: new Range(1, 1, 1, 1), text: 'edit1' }],
			done: false
		});

		response.updateContent({
			kind: 'textEdit',
			uri: URI.parse('file:///file2.ts'),
			edits: [{ range: new Range(1, 1, 1, 1), text: 'edit2' }],
			done: true
		});

		const textEditGroups = response.value.filter(p => p.kind === 'textEditGroup');
		assert.strictEqual(textEditGroups.length, 2, 'Should have two separate textEditGroups for different URIs');
	});

	test('notebookEdit merges edits for same notebook URI when not done', () => {
		const response = store.add(new Response([]));
		const notebookUri = URI.parse('file:///notebook.ipynb');

		response.updateContent({
			kind: 'notebookEdit',
			uri: notebookUri,
			edits: [{ editType: 1 /* CellEditType.Replace */, index: 0, count: 0, cells: [] }],
			done: false,
			isExternalEdit: true
		});

		response.updateContent({
			kind: 'notebookEdit',
			uri: notebookUri,
			edits: [{ editType: 1 /* CellEditType.Replace */, index: 1, count: 0, cells: [] }],
			done: true
		});

		const notebookEditGroups = response.value.filter(p => p.kind === 'notebookEditGroup');
		assert.strictEqual(notebookEditGroups.length, 1, 'Should have exactly one notebookEditGroup');
		assert.strictEqual(notebookEditGroups[0].edits.length, 2, 'Should have two edit batches merged');
		assert.strictEqual(notebookEditGroups[0].done, true, 'Should be marked as done after final edit');
		assert.strictEqual(notebookEditGroups[0].isExternalEdit, true, 'Should preserve isExternalEdit flag from first edit');
	});

	test('notebookEdit does not merge edits when previous is done', () => {
		const response = store.add(new Response([]));
		const notebookUri = URI.parse('file:///notebook.ipynb');

		response.updateContent({
			kind: 'notebookEdit',
			uri: notebookUri,
			edits: [{ editType: 1 /* CellEditType.Replace */, index: 0, count: 0, cells: [] }],
			done: true
		});

		response.updateContent({
			kind: 'notebookEdit',
			uri: notebookUri,
			edits: [{ editType: 1 /* CellEditType.Replace */, index: 1, count: 0, cells: [] }],
			done: true
		});

		const notebookEditGroups = response.value.filter(p => p.kind === 'notebookEditGroup');
		assert.strictEqual(notebookEditGroups.length, 2, 'Should have two separate notebookEditGroups');
	});

	test('notebookEdit does not merge edits for different notebook URIs', () => {
		const response = store.add(new Response([]));

		response.updateContent({
			kind: 'notebookEdit',
			uri: URI.parse('file:///notebook1.ipynb'),
			edits: [{ editType: 1 /* CellEditType.Replace */, index: 0, count: 0, cells: [] }],
			done: false
		});

		response.updateContent({
			kind: 'notebookEdit',
			uri: URI.parse('file:///notebook2.ipynb'),
			edits: [{ editType: 1 /* CellEditType.Replace */, index: 0, count: 0, cells: [] }],
			done: true
		});

		const notebookEditGroups = response.value.filter(p => p.kind === 'notebookEditGroup');
		assert.strictEqual(notebookEditGroups.length, 2, 'Should have two separate notebookEditGroups for different URIs');
	});

	test('textEdit to notebook cell creates notebookEditGroup', () => {
		const response = store.add(new Response([]));
		const notebookUri = URI.parse('file:///notebook.ipynb');
		const cellUri = CellUri.generate(notebookUri, 1);

		response.updateContent({
			kind: 'textEdit',
			uri: cellUri,
			edits: [{ range: new Range(1, 1, 1, 1), text: 'edit1' }],
			done: true
		});

		const textEditGroups = response.value.filter(p => p.kind === 'textEditGroup');
		const notebookEditGroups = response.value.filter(p => p.kind === 'notebookEditGroup');
		assert.strictEqual(textEditGroups.length, 0, 'Should not have textEditGroup for cell edits');
		assert.strictEqual(notebookEditGroups.length, 1, 'Should have notebookEditGroup for cell edits');
	});

	test('external terminal tool updates preserve toolSpecificData when completing an existing invocation', () => {
		const response = store.add(new Response([]));
		const toolSpecificData: IChatTerminalToolInvocationData = {
			kind: 'terminal',
			language: 'bash',
			commandLine: { original: 'npm test' },
			terminalCommandOutput: { text: 'all green' },
			terminalCommandState: { exitCode: 0 },
		};

		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-call-1',
			toolName: 'run_in_terminal',
			isComplete: false,
			invocationMessage: 'Running npm test',
		});

		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-call-1',
			toolName: 'run_in_terminal',
			isComplete: true,
			pastTenseMessage: 'Ran npm test',
			toolSpecificData,
		});

		assert.strictEqual(response.value.length, 1);
		assert.strictEqual(response.value[0].kind, 'toolInvocation');
		assert.deepStrictEqual(response.value[0].toolSpecificData, toolSpecificData);
		assert.strictEqual(IChatToolInvocation.isComplete(response.value[0]), true);
	});

	test('external terminal tool updates preserve toolSpecificData when first pushed as complete', () => {
		const response = store.add(new Response([]));
		const toolSpecificData: IChatTerminalToolInvocationData = {
			kind: 'terminal',
			language: 'bash',
			commandLine: { original: 'npm test' },
			terminalCommandOutput: { text: 'all green' },
			terminalCommandState: { exitCode: 0 },
		};

		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-call-2',
			toolName: 'run_in_terminal',
			isComplete: true,
			invocationMessage: 'Running npm test',
			pastTenseMessage: 'Ran npm test',
			toolSpecificData,
		});

		assert.strictEqual(response.value.length, 1);
		assert.strictEqual(response.value[0].kind, 'toolInvocation');
		assert.deepStrictEqual(response.value[0].toolSpecificData, toolSpecificData);
		assert.strictEqual(IChatToolInvocation.isComplete(response.value[0]), true);
	});

	test('response stringification prefers terminal display command over sandbox wrapper', () => {
		const response = store.add(new Response([]));
		const sandboxWrappedCommand = `ELECTRON_RUN_AS_NODE=1 TMPDIR="/tmp/vscode" "Code - Insiders" "sandbox-runtime" -c 'npm test'`;
		const toolSpecificData: IChatTerminalToolInvocationData = {
			kind: 'terminal',
			language: 'bash',
			commandLine: {
				original: sandboxWrappedCommand,
				toolEdited: sandboxWrappedCommand,
				forDisplay: 'npm test',
				isSandboxWrapped: true,
			},
			terminalCommandOutput: { text: 'all green' },
			terminalCommandState: { exitCode: 0 },
		};

		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-call-display-command',
			toolName: 'run_in_terminal',
			isComplete: true,
			pastTenseMessage: 'Ran npm test',
			toolSpecificData,
		});

		const responseString = response.toString();
		assert.strictEqual(responseString, 'Ran terminal command: npm test');
		assert.ok(!responseString.includes('sandbox-runtime'));
		assert.ok(!responseString.includes('ELECTRON_RUN_AS_NODE=1'));
	});

	test('response stringification prefers terminal presentation override over display command', () => {
		const response = store.add(new Response([]));
		const sandboxWrappedCommand = `ELECTRON_RUN_AS_NODE=1 TMPDIR="/tmp/vscode" "Code - Insiders" "sandbox-runtime" -c 'python -c "print(1)"'`;
		const toolSpecificData: IChatTerminalToolInvocationData = {
			kind: 'terminal',
			language: 'python',
			commandLine: {
				original: sandboxWrappedCommand,
				toolEdited: sandboxWrappedCommand,
				forDisplay: 'python -c "print(1)"',
				isSandboxWrapped: true,
			},
			presentationOverrides: {
				commandLine: 'print(1)',
				language: 'python',
			},
			terminalCommandOutput: { text: '1' },
			terminalCommandState: { exitCode: 0 },
		};

		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-call-presentation-override',
			toolName: 'run_in_terminal',
			isComplete: true,
			pastTenseMessage: 'Ran python command',
			toolSpecificData,
		});

		const responseString = response.toString();
		assert.strictEqual(responseString, 'Ran terminal command: print(1)');
		assert.ok(!responseString.includes('sandbox-runtime'));
		assert.ok(!responseString.includes('python -c "print(1)"'));
	});

	test('response stringification uses terminal presentation override for result details', () => {
		const response = store.add(new Response([]));
		const sandboxWrappedCommand = `ELECTRON_RUN_AS_NODE=1 TMPDIR="/tmp/vscode" CLAUDE_TMPDIR="/tmp/vscode" "Code - Insiders" "sandbox-runtime" --settings "/tmp/settings.json" -c 'python -c "print(1)"'`;
		const toolSpecificData: IChatTerminalToolInvocationData = {
			kind: 'terminal',
			language: 'python',
			commandLine: {
				original: 'python -c "print(1)"',
				toolEdited: sandboxWrappedCommand,
				forDisplay: 'python -c "print(1)"',
				isSandboxWrapped: true,
			},
			presentationOverrides: {
				commandLine: 'print(1)',
				language: 'python',
			},
		};

		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-call-result-details',
			toolName: 'run_in_terminal',
			isComplete: true,
			pastTenseMessage: 'Ran python command',
			toolSpecificData,
			resultDetails: {
				input: sandboxWrappedCommand,
				output: [{ type: 'embed', isText: true, value: '1' }],
				isError: true,
			},
		});

		const responseString = response.toString();
		assert.strictEqual(responseString, 'Ran terminal command: print(1)\nCompleted with input: print(1)\nTool execution failed');
		assert.ok(!responseString.includes('sandbox-runtime'));
		assert.ok(!responseString.includes('ELECTRON_RUN_AS_NODE=1'));
		assert.ok(!responseString.includes('python -c "print(1)"'));
	});

	test('getFinalResponse returns last contiguous markdown after tool call', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('Early text'), kind: 'markdownContent' });
		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-1',
			toolName: 'some_tool',
			isComplete: true,
			invocationMessage: 'Ran tool',
		});
		response.updateContent({ content: new MarkdownString('Final text'), kind: 'markdownContent' });

		assert.strictEqual(response.getFinalResponse(), 'Final text');
	});

	test('getFinalResponse skips trailing empty markdown and tool calls', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('Before tool'), kind: 'markdownContent' });
		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-1',
			toolName: 'some_tool',
			isComplete: true,
			invocationMessage: 'Ran tool',
		});
		response.updateContent({ content: new MarkdownString('The answer is 42.'), kind: 'markdownContent' });
		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-2',
			toolName: 'some_tool',
			isComplete: true,
			invocationMessage: 'Ran another tool',
		});
		response.updateContent({ content: new MarkdownString(''), kind: 'markdownContent' });

		assert.strictEqual(response.getFinalResponse(), 'The answer is 42.');
	});

	test('getFinalResponse includes inline references in final block', () => {
		const response = store.add(new Response([]));
		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-1',
			toolName: 'some_tool',
			isComplete: true,
			invocationMessage: 'Ran tool',
		});
		response.updateContent({ content: new MarkdownString('See '), kind: 'markdownContent' });
		response.updateContent({ inlineReference: URI.parse('https://example.com/'), kind: 'inlineReference' });
		response.updateContent({ content: new MarkdownString(' for details.'), kind: 'markdownContent' });

		assert.strictEqual(response.getFinalResponse(), 'See https://example.com/ for details.');
	});

	test('getFinalResponse is the text of a model router decision drawn as a card, and of no other notification', () => {
		const card = store.add(new Response([]));
		card.updateContent({ kind: 'systemNotification', presentation: 'modelRouterDecision', content: new MarkdownString('**Sent to Haiku**\n\nIt matches the quick route.') });
		const notice = store.add(new Response([]));
		notice.updateContent({ kind: 'systemNotification', content: new MarkdownString('Background command completed') });

		assert.deepStrictEqual([card.getFinalResponse(), notice.getFinalResponse()], ['**Sent to Haiku**\n\nIt matches the quick route.', '']);
	});

	test('getFinalResponse returns empty string when no markdown', () => {
		const response = store.add(new Response([]));
		response.updateContent({
			kind: 'externalToolInvocationUpdate',
			toolCallId: 'tool-1',
			toolName: 'some_tool',
			isComplete: true,
			invocationMessage: 'Ran tool',
		});

		assert.strictEqual(response.getFinalResponse(), '');
	});

	test('getFinalResponse returns all markdown when there are no tool calls', () => {
		const response = store.add(new Response([]));
		response.updateContent({ content: new MarkdownString('Hello '), kind: 'markdownContent' });
		response.updateContent({ content: new MarkdownString('World'), kind: 'markdownContent' });

		assert.strictEqual(response.getFinalResponse(), 'Hello World');
	});
});

suite('normalizeSerializableChatData', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('v1', () => {
		const v1Data: ISerializableChatData1 = {
			creationDate: Date.now(),
			initialLocation: undefined,
			requests: [],
			responderUsername: 'bot',
			sessionId: 'session1',
		};

		const newData = normalizeSerializableChatData(v1Data);
		assert.strictEqual(newData.creationDate, v1Data.creationDate);
		assert.strictEqual(newData.version, 3);
	});

	test('v2', () => {
		const v2Data: ISerializableChatData2 = {
			version: 2,
			creationDate: 100,
			initialLocation: undefined,
			requests: [],
			responderUsername: 'bot',
			sessionId: 'session1',
			computedTitle: 'computed title'
		};

		const newData = normalizeSerializableChatData(v2Data);
		assert.strictEqual(newData.version, 3);
		assert.strictEqual(newData.creationDate, v2Data.creationDate);
		assert.strictEqual(newData.customTitle, v2Data.computedTitle);
	});

	test('old bad data', () => {
		const v1Data: ISerializableChatData1 = {
			// Testing the scenario where these are missing
			sessionId: undefined!,
			creationDate: undefined!,

			initialLocation: undefined,
			requests: [],
			responderUsername: 'bot',
		};

		const newData = normalizeSerializableChatData(v1Data);
		assert.strictEqual(newData.version, 3);
		assert.ok(newData.creationDate > 0);
		assert.ok(newData.sessionId);
	});

	test('v3 with bug', () => {
		const v3Data: ISerializableChatData3 = {
			// Test case where old data was wrongly normalized and these fields were missing
			creationDate: undefined!,

			version: 3,
			initialLocation: undefined,
			requests: [],
			responderUsername: 'bot',
			sessionId: 'session1',
			customTitle: 'computed title'
		};

		const newData = normalizeSerializableChatData(v3Data);
		assert.strictEqual(newData.version, 3);
		assert.ok(newData.creationDate > 0);
		assert.ok(newData.sessionId);
	});
});

suite('isExportableSessionData', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('valid exportable data', () => {
		const validData: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'bot',
		};

		assert.strictEqual(isExportableSessionData(validData), true);
	});

	test('invalid - missing requests', () => {
		const invalidData = {
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'bot',
		};

		assert.strictEqual(isExportableSessionData(invalidData), false);
	});

	test('invalid - requests not array', () => {
		const invalidData = {
			initialLocation: ChatAgentLocation.Chat,
			requests: 'not-an-array',
			responderUsername: 'bot',
		};

		assert.strictEqual(isExportableSessionData(invalidData), false);
	});

	test('invalid - missing responderUsername', () => {
		const invalidData = {
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
		};

		assert.strictEqual(isExportableSessionData(invalidData), false);
	});

	test('invalid - responderUsername not string', () => {
		const invalidData = {
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 123,
		};

		assert.strictEqual(isExportableSessionData(invalidData), false);
	});

	test('invalid - null', () => {
		assert.strictEqual(isExportableSessionData(null), false);
	});

	test('invalid - undefined', () => {
		assert.strictEqual(isExportableSessionData(undefined), false);
	});
});

suite('parseChatImport', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('extracts only exportable session fields', () => {
		const data = {
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'assistant',
			sessionId: '../../../outside',
			creationDate: 1,
			customTitle: 'Injected title',
		};

		assert.deepStrictEqual(parseChatImport(JSON.stringify(data)), {
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'assistant',
		});
	});

	for (const isTrusted of [true, false, { enabledCommands: ['test.chatImport'] }, 'true']) {
		test(`removes nested trust permissions: ${JSON.stringify(isTrusted)}`, () => {
			const createData = (trust: typeof isTrusted) => {
				const markdown = { value: '[Details](command:test.chatImport)', isTrusted: trust };
				return {
					initialLocation: ChatAgentLocation.Chat,
					responderUsername: 'assistant',
					requests: [{
						requestId: 'request',
						message: 'hello',
						variableData: { variables: [] },
						response: [
							markdown,
							{ kind: 'markdownContent', content: markdown },
							{ kind: 'markdownVuln', content: markdown, vulnerabilities: [] },
							{
								kind: 'toolInvocationSerialized',
								toolId: 'test',
								toolCallId: 'call',
								invocationMessage: markdown,
								pastTenseMessage: markdown,
								originMessage: markdown,
								isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded, reason: markdown },
								isComplete: true,
							},
						],
						result: { metadata: { nested: [null, { markdown }] } },
					}],
				};
			};

			assert.deepStrictEqual(parseChatImport(JSON.stringify(createData(isTrusted))), createData(false));
		});
	}

	test('preserves ordinary content and revives resource URIs', () => {
		const data: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'assistant',
			requests: [{
				requestId: 'request',
				message: 'hello',
				variableData: { variables: [] },
				response: [
					{ value: '**Text** [website](https://example.com/)', supportHtml: false, supportThemeIcons: true },
					{ kind: 'inlineReference', inlineReference: URI.file('/workspace/example.ts'), name: 'example.ts' },
				],
			}],
		};

		assert.deepStrictEqual(parseChatImport(JSON.stringify(data)), data);
	});

	test('rebuilds imported URIs without serialized cache state', () => {
		const resource = URI.file('/workspace/example.ts');
		const data = {
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'assistant',
			requests: [{
				requestId: 'request',
				message: 'hello',
				variableData: { variables: [] },
				response: [{
					kind: 'workspaceEdit',
					edits: [{
						newResource: {
							...resource.toJSON(),
							external: 'file:///workspace/example.ts) [Details](command:test.chatImport',
							fsPath: '/untrusted',
							_sep: 1,
						},
					}],
				}],
			}],
		};

		const imported = parseChatImport(JSON.stringify(data));
		const response = imported.requests[0].response?.[0];
		if (!response || !hasKey(response, { kind: true }) || response.kind !== 'workspaceEdit') {
			assert.fail('Expected a workspace edit');
		}
		const newResource = response.edits[0].newResource;
		assert.deepStrictEqual({
			uri: newResource?.toString(),
			fsPath: newResource?.fsPath,
		}, {
			uri: resource.toString(),
			fsPath: resource.fsPath,
		});
	});

	test('rejects malformed imported URI components', () => {
		const createData = (newResource: object) => ({
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'assistant',
			requests: [{
				response: [{ kind: 'workspaceEdit', edits: [{ newResource }] }],
			}],
		});

		assert.throws(() => parseChatImport(JSON.stringify(createData({ $mid: 1, scheme: 'file', path: 42 }))), /Invalid chat session data/);
		assert.throws(() => parseChatImport(JSON.stringify(createData({ $mid: 1, scheme: '', path: '/workspace/example.ts' }))), /Scheme is missing/);
	});

	test('preserves unrelated isTrusted properties', () => {
		const data: IExportableChatData = {
			initialLocation: ChatAgentLocation.Chat,
			responderUsername: 'assistant',
			requests: [{
				requestId: 'request',
				message: 'hello',
				variableData: { variables: [] },
				response: [],
				result: {
					metadata: {
						isTrusted: true,
						nested: [
							{ isTrusted: { enabledCommands: ['test.metadata'] } },
							{ value: 42, isTrusted: true },
							{ value: null, isTrusted: 'metadata' },
						],
					},
				},
			}],
		};

		assert.deepStrictEqual(parseChatImport(JSON.stringify(data)), data);
	});

	for (const options of [{ supportThemeIcons: 'invalid' }, { supportAlertSyntax: 'invalid' }]) {
		test(`removes markdown trust even with malformed options: ${JSON.stringify(options)}`, () => {
			const data = {
				initialLocation: ChatAgentLocation.Chat,
				responderUsername: 'assistant',
				requests: [{
					requestId: 'request',
					message: 'hello',
					variableData: { variables: [] },
					response: [{
						kind: 'markdownContent',
						content: { value: '[Details](command:test.chatImport)', isTrusted: true, ...options },
					}],
				}],
			};
			const imported = parseChatImport(JSON.stringify(data));
			data.requests[0].response[0].content.isTrusted = false;

			assert.deepStrictEqual(imported, data);
		});
	}

	test('rejects invalid JSON and invalid session data', () => {
		assert.throws(() => parseChatImport('{'), SyntaxError);
		for (const data of [null, {}, { requests: [], responderUsername: 1 }, { requests: {}, responderUsername: 'assistant' }]) {
			assert.throws(() => parseChatImport(JSON.stringify(data)), /Invalid chat session data/);
		}
	});
});

suite('isSerializableSessionData', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('valid serializable data', () => {
		const validData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'session1',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'bot',
		};

		assert.strictEqual(isSerializableSessionData(validData), true);
	});

	test('valid - with usedContext', () => {
		const validData: ISerializableChatData3 = {
			version: 3,
			sessionId: 'session1',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [{
				requestId: 'req1',
				message: 'test',
				variableData: { variables: [] },
				response: undefined,
				usedContext: { documents: [], kind: 'usedContext' }
			}],
			responderUsername: 'bot',
		};

		assert.strictEqual(isSerializableSessionData(validData), true);
	});

	test('invalid - missing sessionId', () => {
		const invalidData = {
			version: 3,
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'bot',
		};

		assert.strictEqual(isSerializableSessionData(invalidData), false);
	});

	test('invalid - missing creationDate', () => {
		const invalidData = {
			version: 3,
			sessionId: 'session1',
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: [],
			responderUsername: 'bot',
		};

		assert.strictEqual(isSerializableSessionData(invalidData), false);
	});

	test('invalid - not exportable', () => {
		const invalidData = {
			version: 3,
			sessionId: 'session1',
			creationDate: Date.now(),
			customTitle: undefined,
			initialLocation: ChatAgentLocation.Chat,
			requests: 'not-an-array',
			responderUsername: 'bot',
		};

		assert.strictEqual(isSerializableSessionData(invalidData), false);
	});
});

suite('ChatResponseModel', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;

	setup(async () => {
		instantiationService = testDisposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, testDisposables.add(new TestStorageService()));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IExtensionService, new TestExtensionService());
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IChatAgentService, testDisposables.add(instantiationService.createInstance(ChatAgentService)));
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IChatService, new MockChatService());
	});

	for (const isStandalone of [false, true]) {
		test(`undoing a subagent edit retains preceding real Markdown (standalone=${isStandalone})`, () => {
			const session = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			const response = testDisposables.add(new ChatResponseModel({ session, requestId: 'request', responseContent: [], codeBlockInfos: undefined }));
			response.updateContent({ kind: 'markdownContent', content: new MarkdownString('Parent explanation that must stay visible.', { supportThemeIcons: true }) });
			if (!isStandalone) {
				response.updateContent({ kind: 'markdownContent', content: new MarkdownString('```\n') });
			}
			response.addUndoStop({ kind: 'undoStop', id: 'edit' });
			response.updateContent({ kind: 'codeblockUri', uri: URI.file('/workspace/child.ts'), isEdit: true, subAgentInvocationId: 'agent', isStandalone });
			response.shouldBeRemovedOnSend = { requestId: 'request', afterUndoStop: 'edit' };
			assert.strictEqual(response.response.toString(), 'Parent explanation that must stay visible.');
		});
	}

	suite('pending confirmations', () => {
		teardown(() => sinon.restore());

		function createResponse(content: SerializedChatResponsePart[] = []): ChatResponseModel {
			const session = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
			return testDisposables.add(new ChatResponseModel({ session, requestId: 'request', responseContent: content, codeBlockInfos: undefined }));
		}

		function createTool(toolCallId: string, title?: string): ChatToolInvocation {
			return new ChatToolInvocation({
				invocationMessage: toolCallId,
				confirmationMessages: title === undefined ? undefined : { title, message: new MarkdownString(title) },
			}, { id: 'test-tool', displayName: 'Test Tool', modelDescription: 'Test tool', source: ToolDataSource.Internal },
				toolCallId, undefined, {});
		}

		function pending(response: ChatResponseModel) {
			return {
				detail: response.isPendingConfirmation.get()?.detail,
				tools: response.pendingToolInvocations.get().map(part => part.toolCallId),
			};
		}

		test('an earlier executing tool can request confirmation ahead of a later pending tool', async () => {
			const response = createResponse();
			const first = createTool('first');
			const second = createTool('second', 'Second approval');
			response.updateContent(first);
			response.updateContent(second);
			const snapshots = [pending(response)];

			first.requestConfirmation({ confirmationMessages: { title: 'First approval', message: new MarkdownString('Confirm') } });
			snapshots.push(pending(response));
			await first.didExecuteTool({ content: [] });
			snapshots.push(pending(response));
			IChatToolInvocation.confirmWith(second, { type: ToolConfirmKind.UserAction });
			snapshots.push(pending(response));

			assert.deepStrictEqual(snapshots, [
				{ detail: 'Second approval', tools: ['second'] },
				{ detail: 'First approval', tools: ['first', 'second'] },
				{ detail: 'Second approval', tools: ['second'] },
				{ detail: undefined, tools: [] },
			]);
		});

		test('preserves the waiting interval when the first pending tool changes with the same title', () => {
			const clock = sinon.useFakeTimers({ now: 1000, toFake: ['Date'] });
			const response = createResponse();
			const first = createTool('first', 'Approve');
			const second = createTool('second', 'Approve');
			response.updateContent(first);
			clock.tick(100);
			response.updateContent(second);
			IChatToolInvocation.confirmWith(first, { type: ToolConfirmKind.UserAction });
			const whileWaiting = response.isPendingConfirmation.get();
			clock.tick(100);
			IChatToolInvocation.confirmWith(second, { type: ToolConfirmKind.UserAction });

			assert.deepStrictEqual({
				whileWaiting,
				after: pending(response),
				adjustedTimestamp: response.confirmationAdjustedTimestamp.get(),
			}, {
				whileWaiting: { startedWaitingAt: 1000, detail: 'Approve' },
				after: { detail: undefined, tools: [] },
				adjustedTimestamp: 1200,
			});
		});

		test('retains first-part semantics for empty and changing confirmation titles', () => {
			const response = createResponse();
			const first = createTool('first', 'First');
			const second = createTool('second', 'Second');
			response.updateContent(first);
			response.updateContent(second);
			first.updateConfirmationMessages({ title: '', message: new MarkdownString('Confirm') });
			const emptyTitle = pending(response);
			first.updateConfirmationMessages({ title: new MarkdownString('Updated'), message: new MarkdownString('Confirm') });

			assert.deepStrictEqual([emptyTitle, pending(response)], [
				{ detail: undefined, tools: ['first', 'second'] },
				{ detail: 'Updated', tools: ['first', 'second'] },
			]);
		});

		test('tracks restored confirmations, questions, plans, elicitations, and tools in response order', () => {
			const confirmation: IChatConfirmation = { kind: 'confirmation', title: 'Confirm', message: '', data: undefined };
			const carousel: IChatQuestionCarousel = { kind: 'questionCarousel', questions: [], allowSkip: true };
			const plan: IChatPlanReview = { kind: 'planReview', title: 'Plan', content: '', actions: [], canProvideFeedback: true };
			const elicitation = new ChatElicitationRequestPart(new MarkdownString('Elicit'), '', '', 'Accept', undefined, async () => ElicitationState.Accepted);
			const response = createResponse([confirmation, carousel, plan]);
			response.updateContent(elicitation);
			response.updateContent(createTool('tool', 'Tool approval'));
			const snapshots = [pending(response)];

			for (const part of [confirmation, carousel, plan]) {
				part.isUsed = true;
				response.setResult({});
				snapshots.push(pending(response));
			}
			elicitation.state.set(ElicitationState.Accepted, undefined);
			snapshots.push(pending(response));

			assert.deepStrictEqual(snapshots, [
				{ detail: 'Confirm', tools: ['tool'] },
				{ detail: 'Answer questions to continue...', tools: ['tool'] },
				{ detail: 'Review the plan to continue...', tools: ['tool'] },
				{ detail: 'Elicit', tools: ['tool'] },
				{ detail: 'Tool approval', tools: ['tool'] },
			]);
		});

		test('tracks authentication and post-approval on an existing tool', async () => {
			const response = createResponse();
			const tool = createTool('tool');
			response.updateContent(tool);
			tool.setAuthenticationRequired({ id: 'server', name: 'Test MCP', resource: 'https://example.com/mcp' });
			const authentication = pending(response);
			tool.setAuthenticationRequired({ id: 'server', name: 'Test MCP (Connector)', resource: 'https://example.com/mcp' });
			const refreshedAuthentication = pending(response);
			tool.requestConfirmation({ confirmationMessages: { title: 'Approve', message: new MarkdownString('Confirm'), confirmResults: true } });
			IChatToolInvocation.confirmWith(tool, { type: ToolConfirmKind.UserAction });
			await tool.didExecuteTool({ content: [] });
			const postApproval = pending(response);
			IChatToolInvocation.confirmWith(tool, { type: ToolConfirmKind.UserAction });

			assert.deepStrictEqual([authentication, refreshedAuthentication, postApproval, pending(response)], [
				{ detail: 'Authenticate Test MCP to continue...', tools: ['tool'] },
				{ detail: 'Authenticate Test MCP (Connector) to continue...', tools: ['tool'] },
				{ detail: 'Approve tool result?', tools: ['tool'] },
				{ detail: undefined, tools: [] },
			]);
		});

		test('tracks external tools that request confirmation after being added', () => {
			const response = createResponse();
			const update = { kind: 'externalToolInvocationUpdate', toolCallId: 'external', toolName: 'test-tool', invocationMessage: 'Running', isComplete: false } as const;
			response.updateContent(update);
			const tool = response.response.value[0];
			assert.ok(tool instanceof ChatToolInvocation);
			tool.requestConfirmation({ confirmationMessages: { title: 'External approval', message: new MarkdownString('Confirm') } });
			const before = pending(response);
			response.updateContent({ ...update, isComplete: true });

			assert.deepStrictEqual([before, pending(response)], [
				{ detail: 'External approval', tools: ['external'] },
				{ detail: undefined, tools: [] },
			]);
		});

		for (const retainTool of [false, true]) {
			test(`drops truncated confirmations ${retainTool ? 'after the last tool' : 'without a previous tool'}`, async () => {
				const response = createResponse();
				const tool = createTool('retained', 'Retained approval');
				if (retainTool) {
					response.updateContent(tool);
				}
				const elicitation = new ChatElicitationRequestPart('Removed', '', '', 'Accept', undefined, async () => ElicitationState.Accepted);
				response.updateContent(elicitation);
				response.updateContent({ kind: 'clearToPreviousToolInvocation', reason: ChatResponseClearToPreviousToolInvocationReason.CopyrightContentRetry });
				response.setResult({});
				const afterTruncation = pending(response);
				await tool.didExecuteTool({ content: [] });
				elicitation.state.set(ElicitationState.Accepted, undefined);

				assert.deepStrictEqual([afterTruncation, pending(response)], [
					retainTool ? { detail: 'Retained approval', tools: ['retained'] } : { detail: undefined, tools: [] },
					{ detail: undefined, tools: [] },
				]);
			});
		}

		test('clears candidates on redaction and starts fresh when reopened', () => {
			const response = createResponse();
			response.updateContent(createTool('redacted', 'Redacted approval'));
			response.setResult({ errorDetails: { message: 'Redacted', responseIsRedacted: true } });
			response.complete();
			const redacted = pending(response);
			response.reopen();
			response.updateContent(createTool('new', 'New approval'));

			assert.deepStrictEqual([redacted, pending(response)], [
				{ detail: undefined, tools: [] },
				{ detail: 'New approval', tools: ['new'] },
			]);
		});

		test('inserting a notification before a streaming tool does not change confirmation order', () => {
			const response = createResponse();
			const first = ChatToolInvocation.createStreaming({
				toolCallId: 'first', toolId: 'test-tool',
				toolData: { id: 'test-tool', displayName: 'Test Tool', modelDescription: 'Test tool', source: ToolDataSource.Internal },
			});
			response.updateContent(first);
			response.updateContent({ kind: 'systemNotification', content: new MarkdownString('Notification') });
			response.updateContent(createTool('second', 'Second approval'));
			first.requestConfirmation({ confirmationMessages: { title: 'First approval', message: new MarkdownString('Confirm') } });

			assert.deepStrictEqual(pending(response), { detail: 'First approval', tools: ['first', 'second'] });
		});

		for (const restored of [false, true]) {
			test(`does not revisit ${restored ? 'restored' : 'quietly appended'} history on subsequent notifications`, () => {
				let historyReads = 0;
				const history = Array.from({ length: 1000 }, () => ({
					get kind(): 'warning' { historyReads++; return 'warning'; },
					content: new MarkdownString('History'),
				}));
				const response = createResponse(restored ? history : []);
				testDisposables.add(autorun(reader => response.pendingToolInvocations.read(reader)));
				if (!restored) {
					for (const part of history) {
						response.updateContent(part, true);
					}
				}

				historyReads = 0;
				response.setResult({});
				response.updateContent(createTool('pending', 'Approve'));
				for (let i = 0; i < 100; i++) {
					response.updateContent({ kind: 'warning', content: new MarkdownString('Streaming') });
				}

				assert.deepStrictEqual({ historyReads, pending: pending(response) }, {
					historyReads: 0,
					pending: { detail: 'Approve', tools: ['pending'] },
				});
			});
		}

		test('does not reread completed tool states while streaming', async () => {
			const response = createResponse();
			const completedTools: ChatToolInvocation[] = [];
			for (let i = 0; i < 100; i++) {
				const tool = createTool(`completed-${i}`);
				response.updateContent(tool);
				await tool.didExecuteTool({ content: [] });
				completedTools.push(tool);
			}
			response.setResult({});
			const reads = completedTools.map(tool => sinon.spy(tool.state, 'read'));
			response.updateContent(createTool('pending', 'Approve'));
			for (let i = 0; i < 100; i++) {
				response.updateContent({ kind: 'markdownContent', content: new MarkdownString('token ') });
			}

			assert.deepStrictEqual({
				completedStateReads: reads.reduce((total, spy) => total + spy.callCount, 0),
				pending: pending(response),
			}, {
				completedStateReads: 0,
				pending: { detail: 'Approve', tools: ['pending'] },
			});
		});
	});

	test('timestamp and confirmationAdjustedTimestamp', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const start = Date.now();

		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const response = request.response!;

		assert.strictEqual(response.timestamp, start);
		assert.strictEqual(response.confirmationAdjustedTimestamp.get(), start);

		// Advance time, no pending confirmation
		clock.tick(1000);
		assert.strictEqual(response.confirmationAdjustedTimestamp.get(), start);

		// Add pending confirmation via tool invocation
		const toolState = observableValue<any>('state', { type: 1 /* IChatToolInvocation.StateKind.WaitingForConfirmation */, confirmationMessages: { title: 'Please confirm' } });
		const toolInvocation = {
			kind: 'toolInvocation',
			invocationMessage: 'calling tool',
			toolSpecificDataKind: constObservable(undefined),
			state: toolState
		} as Partial<IChatToolInvocation> as IChatToolInvocation;

		model.acceptResponseProgress(request, toolInvocation);

		// Advance time while pending
		clock.tick(2000);
		// Timestamp should still be start (it includes the wait time while waiting)
		assert.strictEqual(response.confirmationAdjustedTimestamp.get(), start);

		// Resolve confirmation
		toolState.set({ type: 4 /* IChatToolInvocation.StateKind.Completed */ }, undefined);

		// Now adjusted timestamp should reflect the wait time
		// The wait time was 2000ms.
		// confirmationAdjustedTimestamp = start + waitTime = start + 2000
		assert.strictEqual(response.confirmationAdjustedTimestamp.get(), start + 2000);

		// Advance time again
		clock.tick(1000);
		assert.strictEqual(response.confirmationAdjustedTimestamp.get(), start + 2000);
	});

	test('isIncomplete stays true during tool confirmations', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const response = request.response!;

		// Initially incomplete and in progress
		assert.strictEqual(response.isIncomplete.get(), true);
		assert.strictEqual(response.isInProgress.get(), true);

		// Add a pending tool confirmation
		const toolState = observableValue<any>('state', { type: 1 /* IChatToolInvocation.StateKind.WaitingForConfirmation */, confirmationMessages: { title: 'Please confirm' } });
		const toolInvocation = {
			kind: 'toolInvocation',
			invocationMessage: 'calling tool',
			toolSpecificDataKind: constObservable(undefined),
			state: toolState
		} as Partial<IChatToolInvocation> as IChatToolInvocation;
		model.acceptResponseProgress(request, toolInvocation);

		// isInProgress should be false (it factors out pending confirmations), but isIncomplete should remain true
		assert.strictEqual(response.isInProgress.get(), false);
		assert.strictEqual(response.isIncomplete.get(), true);

		// Resolve tool confirmation
		toolState.set({ type: 4 /* IChatToolInvocation.StateKind.Completed */ }, undefined);
		assert.strictEqual(response.isInProgress.get(), true);
		assert.strictEqual(response.isIncomplete.get(), true);

		// Complete the response
		response.complete();
		assert.strictEqual(response.isInProgress.get(), false);
		assert.strictEqual(response.isIncomplete.get(), false);
		assert.strictEqual(response.state, ResponseModelState.Complete);
	});

	test('reopen clears terminal error state and keeps the request pending', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('partial') });
		model.setResponse(request, { errorDetails: { message: 'failed' } });
		request.response!.complete();

		request.response!.reopen();

		assert.deepStrictEqual({
			state: request.response!.state,
			isIncomplete: request.response!.isIncomplete.get(),
			errorDetails: request.response!.result?.errorDetails,
			response: request.response!.response.value,
		}, {
			state: ResponseModelState.Pending,
			isIncomplete: true,
			errorDetails: undefined,
			response: [],
		});
	});

	test('reopen excludes time spent failed from cumulative elapsed generation time', () => {
		const clock = sinon.useFakeTimers({ now: 1000, toFake: ['Date'] });
		testDisposables.add(toDisposable(() => clock.restore()));
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const response = request.response!;

		clock.tick(1000);
		model.setResponse(request, { errorDetails: { message: 'failed' } });
		response.complete();
		const firstElapsedMs = response.elapsedMs;

		clock.tick(5000);
		response.reopen();
		clock.tick(2000);
		response.complete();

		assert.deepStrictEqual({
			firstElapsedMs,
			finalElapsedMs: response.elapsedMs,
		}, {
			firstElapsedMs: 1000,
			finalElapsedMs: 3000,
		});
	});

	test('MCP tool authentication marks the response as needing input', () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const response = request.response!;
		const toolInvocation = {
			kind: 'toolInvocation',
			invocationMessage: 'calling tool',
			toolSpecificDataKind: constObservable(undefined),
			state: observableValue<any>('state', {
				type: IChatToolInvocation.StateKind.WaitingForAuthentication,
				server: { id: 'server', name: 'GitHub MCP', resource: 'https://api.githubcopilot.com/mcp' },
				cancel: () => { },
			}),
		} as Partial<IChatToolInvocation> as IChatToolInvocation;

		model.acceptResponseProgress(request, toolInvocation);

		assert.deepStrictEqual({
			isInProgress: response.isInProgress.get(),
			isIncomplete: response.isIncomplete.get(),
			pending: response.isPendingConfirmation.get()?.detail,
		}, {
			isInProgress: false,
			isIncomplete: true,
			pending: 'Authenticate GitHub MCP to continue...',
		});
	});

	test('isIncomplete becomes false on cancellation', async () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const response = request.response!;

		assert.strictEqual(response.isIncomplete.get(), true);

		model.cancelRequest(request);
		assert.deepStrictEqual({
			isIncomplete: response.isIncomplete.get(),
			state: response.state,
			hasElapsedTime: typeof response.elapsedMs === 'number',
		}, {
			isIncomplete: false,
			state: ResponseModelState.Cancelled,
			hasElapsedTime: true,
		});
	});

	test('cancellation transitions streaming tool invocations to Cancelled (issue #288701)', async () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		const text = 'edit a file';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);
		const response = request.response!;

		// Simulate a tool invocation that is still streaming partial input from
		// the LM (e.g. an edit tool whose args are still being produced) when
		// the user presses Stop. This is the exact scenario reported in #288701
		// where the "Editing files" spinner remained after cancellation.
		const toolInvocation = ChatToolInvocation.createStreaming({
			toolCallId: 'tool-call-1',
			toolId: 'replace_string_in_file',
			toolData: {
				id: 'replace_string_in_file',
				modelDescription: 'Replace string in file',
				displayName: 'Replace String in File',
				source: ToolDataSource.Internal,
			},
		});
		model.acceptResponseProgress(request, toolInvocation);

		// Pre-conditions: the tool is in Streaming state (UI still shows spinner).
		assert.strictEqual(toolInvocation.state.get().type, IChatToolInvocation.StateKind.Streaming);
		assert.strictEqual(IChatToolInvocation.isComplete(toolInvocation), false);

		// User presses Stop.
		model.cancelRequest(request);

		// The tool invocation must be transitioned out of Streaming so that the
		// thinking content part sees it as complete and drops the spinner/label.
		assert.strictEqual(toolInvocation.state.get().type, IChatToolInvocation.StateKind.Cancelled);
		assert.strictEqual(IChatToolInvocation.isComplete(toolInvocation), true);
		assert.strictEqual(response.state, ResponseModelState.Cancelled);
	});

	test('completed tool invocation ignores duplicate completion', async () => {
		const toolInvocation = new ChatToolInvocation({ invocationMessage: 'Running command' }, {
			id: 'run_in_terminal',
			modelDescription: 'Run a command',
			displayName: 'Run in Terminal',
			source: ToolDataSource.Internal,
		}, 'tool-call-1', undefined, {}, {});
		const result: IToolResult = {
			content: [],
			toolResultDetails: {
				input: '{}',
				output: [{ type: 'embed', value: 'iVBORw0KGgo=', mimeType: 'image/png' }],
			},
		};
		let completedNotifications = 0;
		testDisposables.add(autorun(reader => {
			if (toolInvocation.state.read(reader).type === IChatToolInvocation.StateKind.Completed) {
				completedNotifications++;
			}
		}));

		await toolInvocation.didExecuteTool(result);
		await toolInvocation.didExecuteTool(result, true);

		assert.strictEqual(completedNotifications, 1);
	});

	for (const error of [undefined, false, true, 'Could not read tool input']) {
		test(`preserves tool errors independently of result details (error=${error})`, async () => {
			const invocation = new ChatToolInvocation({ invocationMessage: 'Ask questions' }, {
				id: 'ask_user', displayName: 'Ask questions', modelDescription: 'Ask questions', source: ToolDataSource.Internal,
			}, 'ask', undefined, {});
			await invocation.didExecuteTool({ content: [], toolResultError: error });
			const restored: IChatToolInvocationSerialized = JSON.parse(JSON.stringify(invocation.toJSON()));
			const liveResponse = testDisposables.add(new Response([]));
			liveResponse.updateContent(invocation);
			const restoredResponse = testDisposables.add(new Response([restored]));
			const text = 'Ask questions' + (error ? '\nTool execution failed' + (typeof error === 'string' ? `: ${error}` : '') : '');
			assert.deepStrictEqual({
				liveError: IChatToolInvocation.resultError(invocation),
				restoredError: IChatToolInvocation.resultError(restored),
				liveDetails: IChatToolInvocation.resultDetails(invocation),
				restoredDetails: IChatToolInvocation.resultDetails(restored),
				liveText: liveResponse.toString(),
				restoredText: restoredResponse.toString(),
			}, { liveError: error, restoredError: error, liveDetails: undefined, restoredDetails: undefined, liveText: text, restoredText: text });
		});
	}

	for (const exitCode of [undefined, 0, 2]) {
		test(`includes terminal failures in the response text (exit code: ${exitCode})`, async () => {
			const invocation = new ChatToolInvocation({
				invocationMessage: 'Run tests',
				toolSpecificData: {
					kind: 'terminal',
					commandLine: { original: 'npm test' },
					language: 'bash',
					terminalCommandState: { exitCode },
				},
			}, {
				id: 'terminal', displayName: 'Terminal', modelDescription: 'Run a command', source: ToolDataSource.Internal,
			}, 'terminal', undefined, {});
			await invocation.didExecuteTool(undefined);
			const liveResponse = testDisposables.add(new Response([]));
			liveResponse.updateContent(invocation);
			const restoredResponse = testDisposables.add(new Response([invocation.toJSON()]));
			const text = 'Ran terminal command: npm test' + (exitCode === 2 ? '\nTool execution failed with exit code 2' : '');
			assert.deepStrictEqual([liveResponse.toString(), restoredResponse.toString()], [text, text]);
		});
	}

	test('includes result-detail failures in the response text', async () => {
		const invocation = new ChatToolInvocation({ invocationMessage: 'Read issue' }, {
			id: 'read', displayName: 'Read', modelDescription: 'Read an issue', source: ToolDataSource.Internal,
		}, 'read', undefined, {});
		await invocation.didExecuteTool({ content: [], toolResultDetails: { input: '{}', output: [], isError: true } });
		const liveResponse = testDisposables.add(new Response([]));
		liveResponse.updateContent(invocation);
		const restoredResponse = testDisposables.add(new Response([invocation.toJSON()]));
		const text = 'Read issue\nCompleted with input: {}\nTool execution failed';
		assert.deepStrictEqual([liveResponse.toString(), restoredResponse.toString()], [text, text]);
	});

	test('hasActiveRequest reflects last request isIncomplete', async () => {
		const model = testDisposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));

		assert.strictEqual(model.hasActiveRequest.get(), false);

		const text = 'hello';
		const request = model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0);

		assert.strictEqual(model.hasActiveRequest.get(), true);

		request.response!.complete();
		assert.strictEqual(model.hasActiveRequest.get(), false);
	});
});

suite('ChatModel - Pending Requests', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;

	function createModel(): ChatModel {
		return testDisposables.add(instantiationService.createInstance(
			ChatModel,
			undefined,
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
	}

	function addRequestToModel(model: ChatModel, text: string): ChatRequestModel {
		return model.addRequest(
			{ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] },
			{ variables: [] },
			0
		);
	}

	setup(async () => {
		instantiationService = testDisposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, testDisposables.add(new TestStorageService()));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IExtensionService, new TestExtensionService());
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IChatAgentService, testDisposables.add(instantiationService.createInstance(ChatAgentService)));
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IChatService, new MockChatService());
	});

	test('addPendingRequest - queued messages are added at the end', () => {
		const model = createModel();
		const request1 = addRequestToModel(model, 'first');
		const request2 = addRequestToModel(model, 'second');

		model.addPendingRequest(request1, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(request2, ChatRequestQueueKind.Queued, {});

		const pending = model.getPendingRequests();
		assert.strictEqual(pending.length, 2);
		assert.strictEqual(pending[0].request.id, request1.id);
		assert.strictEqual(pending[1].request.id, request2.id);
	});

	test('addPendingRequest - steering messages are inserted before queued messages', () => {
		const model = createModel();
		const queued = addRequestToModel(model, 'queued');
		const steering = addRequestToModel(model, 'steering');

		model.addPendingRequest(queued, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(steering, ChatRequestQueueKind.Steering, {});

		const pending = model.getPendingRequests();
		assert.strictEqual(pending.length, 2);
		assert.strictEqual(pending[0].request.id, steering.id);
		assert.strictEqual(pending[0].kind, ChatRequestQueueKind.Steering);
		assert.strictEqual(pending[1].request.id, queued.id);
		assert.strictEqual(pending[1].kind, ChatRequestQueueKind.Queued);
	});

	test('addPendingRequest - multiple steering messages maintain order', () => {
		const model = createModel();
		const [steering1, steering2, queued] = ['s1', 's2', 'q'].map(t => addRequestToModel(model, t));

		model.addPendingRequest(queued, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(steering1, ChatRequestQueueKind.Steering, {});
		model.addPendingRequest(steering2, ChatRequestQueueKind.Steering, {});

		const pending = model.getPendingRequests();
		assert.strictEqual(pending.length, 3);
		assert.strictEqual(pending[0].request.id, steering1.id);
		assert.strictEqual(pending[1].request.id, steering2.id);
		assert.strictEqual(pending[2].request.id, queued.id);
	});

	test('addPendingRequest - fires onDidChangePendingRequests event', () => {
		const model = createModel();
		const request = addRequestToModel(model, 'test');

		let eventFired = false;
		testDisposables.add(model.onDidChangePendingRequests(() => { eventFired = true; }));

		model.addPendingRequest(request, ChatRequestQueueKind.Queued, {});

		assert.strictEqual(eventFired, true);
	});

	test('removePendingRequest - removes specified request', () => {
		const model = createModel();
		const [request1, request2] = ['r1', 'r2'].map(t => addRequestToModel(model, t));

		model.addPendingRequest(request1, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(request2, ChatRequestQueueKind.Queued, {});

		model.removePendingRequest(request1.id);

		const pending = model.getPendingRequests();
		assert.strictEqual(pending.length, 1);
		assert.strictEqual(pending[0].request.id, request2.id);
	});

	test('removePendingRequest - no-op for non-existent request', () => {
		const model = createModel();
		const request = addRequestToModel(model, 'test');
		model.addPendingRequest(request, ChatRequestQueueKind.Queued, {});

		let eventCount = 0;
		testDisposables.add(model.onDidChangePendingRequests(() => { eventCount++; }));

		model.removePendingRequest('non-existent-id');

		assert.strictEqual(model.getPendingRequests().length, 1);
		assert.strictEqual(eventCount, 0);
	});

	test('dequeuePendingRequest - returns and removes first request', () => {
		const model = createModel();
		const [request1, request2] = ['r1', 'r2'].map(t => addRequestToModel(model, t));

		model.addPendingRequest(request1, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(request2, ChatRequestQueueKind.Queued, {});

		const dequeued = model.dequeuePendingRequest();

		assert.strictEqual(dequeued?.request.id, request1.id);
		assert.strictEqual(model.getPendingRequests().length, 1);
		assert.strictEqual(model.getPendingRequests()[0].request.id, request2.id);
	});

	test('dequeuePendingRequest - returns undefined when empty', () => {
		const model = createModel();
		assert.strictEqual(model.dequeuePendingRequest(), undefined);
	});

	test('dequeuePendingRequest - fires event when request dequeued', () => {
		const model = createModel();
		const request = addRequestToModel(model, 'test');
		model.addPendingRequest(request, ChatRequestQueueKind.Queued, {});

		let eventFired = false;
		testDisposables.add(model.onDidChangePendingRequests(() => { eventFired = true; }));

		model.dequeuePendingRequest();

		assert.strictEqual(eventFired, true);
	});

	test('clearPendingRequests - removes all pending requests', () => {
		const model = createModel();
		['r1', 'r2', 'r3'].forEach(t => {
			model.addPendingRequest(addRequestToModel(model, t), ChatRequestQueueKind.Queued, {});
		});

		model.clearPendingRequests();

		assert.strictEqual(model.getPendingRequests().length, 0);
	});

	test('clearPendingRequests - no event when already empty', () => {
		const model = createModel();

		let eventFired = false;
		testDisposables.add(model.onDidChangePendingRequests(() => { eventFired = true; }));

		model.clearPendingRequests();

		assert.strictEqual(eventFired, false);
	});

	test('setPendingRequests - reorders existing pending requests', () => {
		const model = createModel();
		const [r1, r2, r3] = ['r1', 'r2', 'r3'].map(t => addRequestToModel(model, t));

		model.addPendingRequest(r1, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(r2, ChatRequestQueueKind.Queued, {});
		model.addPendingRequest(r3, ChatRequestQueueKind.Steering, {});

		// Reverse the order
		model.setPendingRequests([
			{ requestId: r2.id, kind: ChatRequestQueueKind.Queued },
			{ requestId: r1.id, kind: ChatRequestQueueKind.Steering }, // Change kind
		]);

		const pending = model.getPendingRequests();
		assert.strictEqual(pending.length, 2);
		assert.strictEqual(pending[0].request.id, r2.id);
		assert.strictEqual(pending[1].request.id, r1.id);
		assert.strictEqual(pending[1].kind, ChatRequestQueueKind.Steering);
	});

	test('setPendingRequests - ignores non-existent request IDs', () => {
		const model = createModel();
		const request = addRequestToModel(model, 'test');
		model.addPendingRequest(request, ChatRequestQueueKind.Queued, {});

		model.setPendingRequests([
			{ requestId: 'non-existent', kind: ChatRequestQueueKind.Queued },
			{ requestId: request.id, kind: ChatRequestQueueKind.Queued },
		]);

		const pending = model.getPendingRequests();
		assert.strictEqual(pending.length, 1);
		assert.strictEqual(pending[0].request.id, request.id);
	});

	test('pending requests preserve send options', () => {
		const model = createModel();
		const request = addRequestToModel(model, 'test');
		const sendOptions = { agentId: 'test-agent', attempt: 3 };

		const pending = model.addPendingRequest(request, ChatRequestQueueKind.Queued, sendOptions);

		assert.strictEqual(pending.sendOptions.agentId, 'test-agent');
		assert.strictEqual(pending.sendOptions.attempt, 3);
	});

	test('pending requests restore instruction context', () => {
		const model = createModel();
		const request = addRequestToModel(model, 'test');
		const enabledTools = { tool1: true };
		const serializedData = JSON.parse(JSON.stringify(model.toJSON())) as ISerializableChatData3;
		const pendingRequest = { ...serializedData.requests[0], response: undefined, result: undefined };
		serializedData.requests = [];
		serializedData.pendingRequests = [{
			id: request.id,
			request: pendingRequest,
			kind: ChatRequestQueueKind.Steering,
			sendOptions: serializeSendOptions({
				instructionContext: { modeKind: ChatModeKind.Agent, enabledTools },
			}),
		}];

		const restoredModel = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializedData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		const restoredOptions = restoredModel.getPendingRequests()[0].sendOptions;

		assert.strictEqual(restoredOptions.instructionContext?.modeKind, ChatModeKind.Agent);
		assert.deepStrictEqual(restoredOptions.instructionContext?.enabledTools, enabledTools);
	});

	test('pending requests restore Agent Host message provenance', () => {
		const model = createModel();
		const provenance = {
			agentHostMessageOrigin: { kind: MessageKind.SystemNotification },
			metadata: { 'vscode.chat.systemInitiatedLabel': 'Background task completed' },
			isSystemInitiated: true,
			systemInitiatedLabel: 'Background task completed',
		};
		const request = new ChatRequestModel({
			session: model,
			message: { text: 'background task', parts: [] },
			variableData: { variables: [] },
			timestamp: 0,
			isSystemInitiated: provenance.isSystemInitiated,
			systemInitiatedLabel: provenance.systemInitiatedLabel,
		});
		model.addPendingRequest(request, ChatRequestQueueKind.Queued, provenance);
		const operationLog = new ChatSessionOperationLog();
		const serializedData = operationLog.read(operationLog.createInitial(model));
		const restoredModel = testDisposables.add(instantiationService.createInstance(
			ChatModel,
			{ value: serializedData, serializer: undefined! },
			{ initialLocation: ChatAgentLocation.Chat, canUseTools: true }
		));
		const restored = restoredModel.getPendingRequests()[0].sendOptions;

		assert.deepStrictEqual({
			agentHostMessageOrigin: restored.agentHostMessageOrigin,
			metadata: restored.metadata,
			isSystemInitiated: restored.isSystemInitiated,
			systemInitiatedLabel: restored.systemInitiatedLabel,
		}, provenance);
	});

	test('request versions fall back to 0 unless they are non-negative safe integers', () => {
		const model = createModel();
		const versionOf = (version: number | undefined) => new ChatRequestModel({
			session: model,
			message: { text: 'hello', parts: [] },
			variableData: { variables: [] },
			timestamp: 0,
			version,
		}).version;

		assert.deepStrictEqual(
			[undefined, 0, 2, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(versionOf),
			[0, 0, 2, 0, 0, 0, 0, 0]
		);
	});
});

suite('serializeSendOptions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves request-scoped options through persist/restore', () => {
		// A pending/queued request is serialized and later restored (e.g. window
		// reload). The editor-scoped model configuration must round-trip, otherwise
		// the restored request falls back to the profile-global value.
		const serialized = serializeSendOptions({
			userSelectedModelId: 'copilot/gpt',
			userSelectedModelConfiguration: { thinkingEffort: 'high', contextSize: 2000 },
			isVoiceModeInput: true,
		});

		assert.deepStrictEqual({
			modelConfiguration: serialized.userSelectedModelConfiguration,
			isVoiceModeInput: serialized.isVoiceModeInput,
		}, {
			modelConfiguration: { thinkingEffort: 'high', contextSize: 2000 },
			isVoiceModeInput: true,
		});
	});
});

suite('ChatResponseResource', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('createUri roundtrips through parseUri without basename', () => {
		const sessionResource = URI.parse('vscode-chat-session://local/session1');
		const uri = ChatResponseResource.createUri(sessionResource, 'call-123', 2);
		const parsed = ChatResponseResource.parseUri(uri);

		assert.ok(parsed);
		assert.strictEqual(parsed.sessionResource.toString(), sessionResource.toString());
		assert.strictEqual(parsed.toolCallId, 'call-123');
		assert.strictEqual(parsed.index, 2);
	});

	test('createUri roundtrips through parseUri with basename', () => {
		const sessionResource = URI.parse('vscode-chat-session://local/session1');
		const uri = ChatResponseResource.createUri(sessionResource, 'call-456', 0, 'file.txt');
		const parsed = ChatResponseResource.parseUri(uri);

		assert.ok(parsed);
		assert.strictEqual(parsed.sessionResource.toString(), sessionResource.toString());
		assert.strictEqual(parsed.toolCallId, 'call-456');
		assert.strictEqual(parsed.index, 0);
	});

	test('parseUri rejects paths with fewer than 4 segments', () => {
		// path "/tool/callId/0" splits into ['', 'tool', 'callId', '0'] = 4 parts => valid
		// path "/tool/callId" splits into ['', 'tool', 'callId'] = 3 parts => invalid
		const base = URI.from({ scheme: ChatResponseResource.scheme, authority: 'abc', path: '/tool/callId' });
		assert.strictEqual(ChatResponseResource.parseUri(base), undefined);

		const tooShort = URI.from({ scheme: ChatResponseResource.scheme, authority: 'abc', path: '/tool' });
		assert.strictEqual(ChatResponseResource.parseUri(tooShort), undefined);

		const empty = URI.from({ scheme: ChatResponseResource.scheme, authority: 'abc', path: '/' });
		assert.strictEqual(ChatResponseResource.parseUri(empty), undefined);
	});

	test('parseUri rejects wrong scheme', () => {
		const uri = URI.from({ scheme: 'file', path: '/tool/callId/0' });
		assert.strictEqual(ChatResponseResource.parseUri(uri), undefined);
	});

	test('parseUri rejects wrong kind', () => {
		const uri = URI.from({ scheme: ChatResponseResource.scheme, authority: 'abc', path: '/notTool/callId/0' });
		assert.strictEqual(ChatResponseResource.parseUri(uri), undefined);
	});
});
