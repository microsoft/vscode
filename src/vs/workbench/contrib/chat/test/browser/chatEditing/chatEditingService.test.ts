/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, IReader, observableValue, waitForState } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { assertType } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { assertThrowsAsync, ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { EditOperation } from '../../../../../../editor/common/core/editOperation.js';
import { Position } from '../../../../../../editor/common/core/position.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { TextEdit } from '../../../../../../editor/common/languages.js';
import { IEditorWorkerService } from '../../../../../../editor/common/services/editorWorker.js';
import { computeStringDiffWithMetadata } from '../../../../../../editor/common/services/editorWebWorker.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../../editor/common/services/resolverService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { NullCommandService } from '../../../../../../platform/commands/test/common/nullCommandService.js';
import { SyncDescriptor } from '../../../../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { NullWorkbenchAssignmentService } from '../../../../../services/assignment/test/common/nullAssignmentService.js';
import { nullExtensionDescription } from '../../../../../services/extensions/common/extensions.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IWorkspaceEditingService } from '../../../../../services/workspaces/common/workspaceEditing.js';
import { IAiEditTelemetryService } from '../../../../editTelemetry/browser/telemetry/aiEditTelemetry/aiEditTelemetryService.js';
import { TestWorkerService } from '../../../../inlineChat/test/browser/testWorkerService.js';
import { IMcpService } from '../../../../mcp/common/mcpTypes.js';
import { TestMcpService } from '../../../../mcp/test/common/testMcpService.js';
import { IMultiDiffSourceResolver, IMultiDiffSourceResolverService } from '../../../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { NotebookTextModel } from '../../../../notebook/common/model/notebookTextModel.js';
import { INotebookService } from '../../../../notebook/common/notebookService.js';
import { ChatEditingModifiedDocumentEntry } from '../../../browser/chatEditing/chatEditingModifiedDocumentEntry.js';
import { ChatEditingMultiDiffSourceResolver, ChatEditingService } from '../../../browser/chatEditing/chatEditingServiceImpl.js';
import { ChatEditingModifiedDocumentEntry } from '../../../browser/chatEditing/chatEditingModifiedDocumentEntry.js';
import { ChatSessionsService } from '../../../browser/chatSessions/chatSessions.contribution.js';
import { awaitStatsForSession, getStatsForSession } from '../../../common/chat.js';
import { ChatAgentService, IChatAgentData, IChatAgentImplementation, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ChatEditKind, ChatEditingSessionState, emptySessionEntryDiff, getMultiDiffSourceUri, IChatEditReviewSession, IChatEditingService, IChatEditingSession, IEditSessionEntryDiff, IModifiedFileEntry, ISnapshotEntry, ModifiedFileEntryState } from '../../../common/editing/chatEditingService.js';
import { ChatModel, IChatResponseModel } from '../../../common/model/chatModel.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { ChatService } from '../../../common/chatService/chatServiceImpl.js';
import { ChatOpenDiagnosticsService, IChatOpenDiagnosticsService } from '../../../common/chatOpenDiagnosticsService.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { IChatSlashCommandService } from '../../../common/participants/chatSlashCommands.js';
import { ChatTransferService, IChatTransferService } from '../../../common/model/chatTransferService.js';
import { IChatVariablesService } from '../../../common/attachments/chatVariables.js';
import { ChatAgentLocation, ChatModeKind } from '../../../common/constants.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ICustomizationMigrationService } from '../../../common/promptSyntax/service/customizationMigrationService.js';
import { ICustomizationMigrationTelemetryService } from '../../../common/promptSyntax/service/customizationMigrationTelemetryService.js';
import { IPromptsService } from '../../../common/promptSyntax/service/promptsService.js';
import { NullLanguageModelsService } from '../../common/languageModels.js';
import { MockChatVariablesService } from '../../common/mockChatVariables.js';
import { MockPromptsService } from '../../common/promptSyntax/service/mockPromptsService.js';
import { IChatDebugService } from '../../../common/chatDebugService.js';
import { ChatDebugServiceImpl } from '../../../common/chatDebugServiceImpl.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';

function getAgentData(id: string): IChatAgentData {
	return {
		name: id,
		id: id,
		extensionId: nullExtensionDescription.identifier,
		extensionVersion: undefined,
		extensionPublisherId: '',
		publisherDisplayName: '',
		extensionDisplayName: '',
		locations: [ChatAgentLocation.Chat],
		modes: [ChatModeKind.Ask],
		metadata: {},
		slashCommands: [],
		disambiguation: [],
	};
}

suite('ChatEditingService', function () {

	const store = new DisposableStore();
	let editingService: ChatEditingService;
	let chatService: IChatService;
	let textModelService: ITextModelService;
	let workerService: TestWorkerService;

	setup(function () {
		const collection = new ServiceCollection();
		collection.set(ICommandService, NullCommandService);
		collection.set(IWorkbenchAssignmentService, new NullWorkbenchAssignmentService());
		collection.set(IChatAgentService, new SyncDescriptor(ChatAgentService));
		collection.set(IChatVariablesService, new MockChatVariablesService());
		collection.set(IChatSlashCommandService, new class extends mock<IChatSlashCommandService>() { });
		collection.set(IChatTransferService, new SyncDescriptor(ChatTransferService));
		collection.set(IChatSessionsService, new SyncDescriptor(ChatSessionsService));
		collection.set(IChatEditingService, new SyncDescriptor(ChatEditingService));
		collection.set(IAiEditTelemetryService, new class extends mock<IAiEditTelemetryService>() {
			override handleCodeAccepted() { }
			override handleCodeRejected() { }
		});
		collection.set(IEditorWorkerService, new SyncDescriptor(TestWorkerService));
		collection.set(IChatService, new SyncDescriptor(ChatService));
		collection.set(IChatOpenDiagnosticsService, new SyncDescriptor(ChatOpenDiagnosticsService));
		collection.set(IMcpService, new TestMcpService());
		collection.set(IPromptsService, new MockPromptsService());
		collection.set(ICustomizationMigrationService, new class extends mock<ICustomizationMigrationService>() { });
		collection.set(ICustomizationMigrationTelemetryService, new class extends mock<ICustomizationMigrationTelemetryService>() { });
		collection.set(ILanguageModelsService, new SyncDescriptor(NullLanguageModelsService));
		const contextKeyService = store.add(new MockContextKeyService());
		collection.set(IChatDebugService, store.add(new ChatDebugServiceImpl(new TestConfigurationService(), contextKeyService)));
		collection.set(IMultiDiffSourceResolverService, new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver(_resolver: IMultiDiffSourceResolver): IDisposable {
				return Disposable.None;
			}
		});

		collection.set(IWorkspaceEditingService, new class extends mock<IWorkspaceEditingService>() {
			override readonly onDidEnterWorkspace = Event.None;
		});
		collection.set(INotebookService, new class extends mock<INotebookService>() {
			override getNotebookTextModel(_uri: URI): NotebookTextModel | undefined {
				return undefined;
			}
			override hasSupportedNotebooks(_resource: URI): boolean {
				return false;
			}
		});
		const insta = store.add(store.add(workbenchInstantiationService(undefined, store)).createChild(collection));
		workerService = store.add(insta.get(IEditorWorkerService) as TestWorkerService);
		workerService.computeStringEditFromDiffWithMetadata = computeStringDiffWithMetadata;
		const value = insta.get(IChatEditingService);
		assert.ok(value instanceof ChatEditingService);
		editingService = value;

		chatService = insta.get(IChatService);

		store.add(insta.get(IChatSessionsService) as ChatSessionsService); // Needs to be disposed in between test runs to clear extensionPoint contribution
		store.add(chatService as ChatService);
		chatService.setSaveModelsEnabled(false);

		const chatAgentService = insta.get(IChatAgentService);

		const agent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				return {};
			},
		};
		store.add(chatAgentService.registerAgent('testAgent', { ...getAgentData('testAgent'), isDefault: true }));
		store.add(chatAgentService.registerAgentImplementation('testAgent', agent));

		textModelService = insta.get(ITextModelService);

		const modelService = insta.get(IModelService);

		store.add(textModelService.registerTextModelContentProvider('test', {
			async provideTextContent(resource) {
				return store.add(modelService.createModel(resource.path.repeat(10), null, resource, false));
			},
		}));
	});

	teardown(async () => {
		store.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createReviewSession(entry: IModifiedFileEntry): IChatEditReviewSession {
		return store.add(new class extends Disposable implements IChatEditReviewSession {
			private readonly onDidDisposeEmitter = this._register(new Emitter<void>());

			readonly isGlobalEditingSession = constObservable(false);
			readonly chatSessionResource = URI.parse('test://review-session');
			readonly onDidDispose = this.onDidDisposeEmitter.event;
			readonly entries = observableValue<readonly IModifiedFileEntry[]>('entries', [entry]);

			override dispose(): void {
				this.onDidDisposeEmitter.fire();
				super.dispose();
			}

			getEntry(uri: URI): IModifiedFileEntry | undefined {
				return isEqual(uri, entry.modifiedURI) ? entry : undefined;
			}

			readEntry(uri: URI, _reader: IReader): IModifiedFileEntry | undefined {
				return this.getEntry(uri);
			}

			async accept(..._uris: URI[]): Promise<void> { }

			async reject(..._uris: URI[]): Promise<void> { }
		});
	}

	function createReviewEntry(uri: URI): IModifiedFileEntry {
		return new class extends mock<IModifiedFileEntry>() {
			override readonly modifiedURI = uri;
			override readonly isCurrentlyBeingModifiedBy = observableValue<{ responseModel: IChatResponseModel; undoStopId: string | undefined } | undefined>('isCurrentlyBeingModifiedBy', undefined);
			override readonly state = observableValue('state', ModifiedFileEntryState.Modified);
		};
	}

	test('create session', async function () {
		assert.ok(editingService);

		const modelRef = chatService.startNewLocalSession(ChatAgentLocation.EditorInline);
		const model = modelRef.object as ChatModel;
		const session = editingService.createEditingSession(model, true);

		assert.strictEqual(session.chatSessionResource.toString(), model.sessionResource.toString());
		assert.strictEqual(session.isGlobalEditingSession.get(), true);

		await assertThrowsAsync(async () => {
			// DUPE not allowed
			editingService.createEditingSession(model);
		});

		session.dispose();
		modelRef.dispose();
	});

	test('register edit review session', () => {
		const entry = createReviewEntry(URI.parse('test://review-entry'));
		const session = createReviewSession(entry);
		const registration = store.add(editingService.registerEditReviewSession(session));

		assert.deepStrictEqual(editingService.editingSessionsObs.get(), [session]);

		registration.dispose();

		assert.deepStrictEqual(editingService.editingSessionsObs.get(), []);
	});

	test('registered edit review session is not returned as an editing session', () => {
		const session = createReviewSession(createReviewEntry(URI.parse('test://review-entry')));
		store.add(editingService.registerEditReviewSession(session));

		assert.strictEqual(editingService.getEditingSession(session.chatSessionResource), undefined);
	});

	test('registered edit review entries are discoverable', () => {
		const entry = createReviewEntry(URI.parse('test://review-entry'));
		store.add(editingService.registerEditReviewSession(createReviewSession(entry)));

		let discoveredEntry: IModifiedFileEntry | undefined;
		store.add(autorun(reader => {
			discoveredEntry = editingService.editingSessionsObs.read(reader)
				.find(session => session.getEntry(entry.modifiedURI))
				?.readEntry(entry.modifiedURI, reader);
		}));

		assert.strictEqual(discoveredEntry, entry);
	});

	test('create session, file entry & isCurrentlyBeingModifiedBy', async function () {
		assert.ok(editingService);

		const uri = URI.from({ scheme: 'test', path: 'HelloWorld' });

		const modelRef = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat));
		const model = modelRef.object as ChatModel;
		const session = model.editingSession;
		if (!session) {
			assert.fail('session not created');
		}

		const chatRequest = model?.addRequest({ text: '', parts: [] }, { variables: [] }, 0);
		assertType(chatRequest.response);
		chatRequest.response.updateContent({ kind: 'textEdit', uri, edits: [], done: false });
		chatRequest.response.updateContent({ kind: 'textEdit', uri, edits: [{ range: new Range(1, 1, 1, 1), text: 'FarBoo\n' }], done: false });
		chatRequest.response.updateContent({ kind: 'textEdit', uri, edits: [], done: true });

		const entry = await waitForState(session.entries.map(value => value.find(a => isEqual(a.modifiedURI, uri))));

		assert.ok(isEqual(entry.modifiedURI, uri));

		await waitForState(entry.isCurrentlyBeingModifiedBy.map(value => value === chatRequest.response));
		assert.ok(entry.isCurrentlyBeingModifiedBy.get()?.responseModel === chatRequest.response);

		const unset = waitForState(entry.isCurrentlyBeingModifiedBy.map(res => res === undefined));

		chatRequest.response.complete();

		await unset;

		await entry.reject();
	});

	async function idleAfterEdit(session: IChatEditingSession, model: ChatModel, uri: URI, edits: TextEdit[]) {
		const isStreaming = waitForState(session.state.map(s => s === ChatEditingSessionState.StreamingEdits), Boolean);

		const chatRequest = model.addRequest({ text: '', parts: [] }, { variables: [] }, 0);
		assertType(chatRequest.response);

		chatRequest.response.updateContent({ kind: 'textEdit', uri, edits, done: true });

		const entry = await waitForState(session.entries.map(value => value.find(a => isEqual(a.modifiedURI, uri))));

		assert.ok(isEqual(entry.modifiedURI, uri));

		chatRequest.response.complete();

		await isStreaming;

		const isIdle = waitForState(session.state.map(s => s === ChatEditingSessionState.Idle), Boolean);
		await isIdle;

		return entry;
	}

	test('queued edits retain their originating request and tier snapshots', async () => {
		await runWithFakedTimers({}, async () => {
			const uri = URI.from({ scheme: 'test', path: 'auto-tier' });
			const modelRef = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat));
			const model = modelRef.object as ChatModel;
			const session = model.editingSession;
			assertType(session);
			const textModel = store.add(await textModelService.createModelReference(uri)).object.textEditorModel;
			const sources: { source: string; modelId: string | undefined; requestId: string | undefined; autoTier: string | undefined }[] = [];
			store.add(textModel.onDidChangeContent(event => {
				for (const source of event.detailedReasons) {
					if (source.metadata.source === 'Chat.applyEdits') {
						sources.push({ source: source.metadata.source, modelId: source.props.$modelId, requestId: source.props.$$requestId, autoTier: source.props.$autoTier });
					}
				}
			}));
			const request = model.addRequest(
				{ text: 'edit', parts: [] }, { variables: [] }, 0, undefined, undefined, undefined, undefined,
				undefined, undefined, undefined, 'copilot/auto',
			);
			const streaming = waitForState(session.state.map(state => state === ChatEditingSessionState.StreamingEdits), Boolean);
			for (const autoTier of ['efficiency', 'fast', undefined, 'intelligence', undefined] as const) {
				model.acceptResponseProgress(request, { kind: 'textEdit', uri, edits: [{ range: new Range(1, 1, 1, 1), text: 'edit\n' }], done: false, autoTier });
			}
			request.response!.complete();
			const later = model.addRequest({ text: 'later', parts: [] }, { variables: [] }, 0, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'copilot/another-model');
			later.response!.complete();

			await streaming;
			await waitForState(session.state.map(state => state === ChatEditingSessionState.Idle), Boolean);

			assert.deepStrictEqual(sources, ['efficiency', 'fast', undefined, 'intelligence', undefined].map(autoTier => ({
				source: 'Chat.applyEdits',
				modelId: 'copilot|auto',
				requestId: request.id,
				autoTier,
			})));
		});
	});

	test('session stats keep accepted edits and drop a later edit undone in the same file', async () => {
		await runWithFakedTimers({}, async () => {
			const uri = URI.from({ scheme: 'test', path: 'abc\n' });
			const model = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat)).object as ChatModel;
			const session = model.editingSession;
			assertType(session);

			const entry = await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'kept\n' }]);
			const before = await awaitStatsForSession(model);
			await entry.accept();
			const kept = await awaitStatsForSession(model);
			await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 5), text: 'replacement\nanother' }]);
			const edited = await awaitStatsForSession(model);
			await entry.reject();
			const undone = await awaitStatsForSession(model);

			const oneLine = { fileCount: 1, added: 1, removed: 0 };
			assert.deepStrictEqual({ before, kept, edited, undone, stored: getStatsForSession(model) }, {
				before: oneLine,
				kept: oneLine,
				edited: { fileCount: 1, added: 2, removed: 0 },
				undone: oneLine,
				stored: oneLine,
			});
		});
	});

	test('restored Keep omits unresolved session stats rather than publishing zero', async () => {
		await runWithFakedTimers({}, async () => {
			const uri = URI.from({ scheme: 'test', path: 'abc\n' });
			const model = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat)).object as ChatModel;
			const session = model.editingSession;
			assertType(session);
			const entry = await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'kept\n' }]);
			assert.ok(entry instanceof ChatEditingModifiedDocumentEntry);
			const snapshot = entry.createSnapshot(model.sessionResource, undefined, undefined);
			await entry.restoreFromSnapshot({ ...snapshot, state: ModifiedFileEntryState.Accepted, original: snapshot.current }, false);

			workerService.computeStringEditFromDiffWithMetadata = async (...args) => ({ ...await computeStringDiffWithMetadata(...args), isCoarse: true });
			const unresolved = await awaitStatsForSession(model);
			workerService.computeStringEditFromDiffWithMetadata = computeStringDiffWithMetadata;
			const restored = await awaitStatsForSession(model);
			assert.deepStrictEqual({ unresolved, restored }, { unresolved: undefined, restored: { fileCount: 1, added: 1, removed: 0 } });
		});
	});

	test('session stats include a kept hunk after undoing the remaining hunk', async () => {
		await runWithFakedTimers({}, async () => {
			const uri = URI.from({ scheme: 'test', path: 'abc\n' });
			const model = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat)).object as ChatModel;
			const session = model.editingSession;
			assertType(session);
			const entry = await idleAfterEdit(session, model, uri, [
				{ range: new Range(1, 1, 1, 1), text: 'kept\n' },
				{ range: new Range(9, 1, 9, 4), text: 'undone' },
			]);
			assert.ok(entry instanceof ChatEditingModifiedDocumentEntry);
			const before = await awaitStatsForSession(model);
			const diff = entry.diffInfo.get();
			assert.ok(await diff.keep(diff.changes[0]));
			const kept = await awaitStatsForSession(model);
			const remaining = entry.diffInfo.get();
			assert.ok(await remaining.undo(remaining.changes[0]));
			const undone = await awaitStatsForSession(model);

			assert.deepStrictEqual({ before, kept, undone }, {
				before: { fileCount: 1, added: 2, removed: 1 },
				kept: { fileCount: 1, added: 2, removed: 1 },
				undone: { fileCount: 1, added: 1, removed: 0 },
			});
		});
	});

	test('mirror typing outside -> accept', async function () {
		return runWithFakedTimers({}, async () => {
			assert.ok(editingService);

			const uri = URI.from({ scheme: 'test', path: 'abc\n' });

			const modelRef = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat));
			const model = modelRef.object as ChatModel;
			const session = model.editingSession;
			assertType(session, 'session not created');

			const entry = await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'FarBoo\n' }]);
			const original = store.add(await textModelService.createModelReference(entry.originalURI)).object.textEditorModel;
			const modified = store.add(await textModelService.createModelReference(entry.modifiedURI)).object.textEditorModel;

			assert.strictEqual(entry.state.get(), ModifiedFileEntryState.Modified);

			assert.strictEqual(original.getValue(), 'abc\n'.repeat(10));
			assert.strictEqual(modified.getValue(), 'FarBoo\n' + 'abc\n'.repeat(10));

			modified.pushEditOperations(null, [EditOperation.insert(new Position(3, 1), 'USER_TYPE\n')], () => null);

			assert.ok(modified.getValue().includes('USER_TYPE'));
			assert.ok(original.getValue().includes('USER_TYPE'));

			await entry.accept();
			assert.strictEqual(modified.getValue(), original.getValue());
			assert.strictEqual(entry.state.get(), ModifiedFileEntryState.Accepted);

			assert.ok(modified.getValue().includes('FarBoo'));
			assert.ok(original.getValue().includes('FarBoo'));
		});
	});

	test('mirror typing outside -> reject', async function () {
		return runWithFakedTimers({}, async () => {
			assert.ok(editingService);

			const uri = URI.from({ scheme: 'test', path: 'abc\n' });

			const modelRef = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat));
			const model = modelRef.object as ChatModel;
			const session = model.editingSession;
			assertType(session, 'session not created');

			const entry = await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'FarBoo\n' }]);
			const original = store.add(await textModelService.createModelReference(entry.originalURI)).object.textEditorModel;
			const modified = store.add(await textModelService.createModelReference(entry.modifiedURI)).object.textEditorModel;

			assert.strictEqual(entry.state.get(), ModifiedFileEntryState.Modified);

			assert.strictEqual(original.getValue(), 'abc\n'.repeat(10));
			assert.strictEqual(modified.getValue(), 'FarBoo\n' + 'abc\n'.repeat(10));

			modified.pushEditOperations(null, [EditOperation.insert(new Position(3, 1), 'USER_TYPE\n')], () => null);

			assert.ok(modified.getValue().includes('USER_TYPE'));
			assert.ok(original.getValue().includes('USER_TYPE'));

			await entry.reject();
			assert.strictEqual(modified.getValue(), original.getValue());
			assert.strictEqual(entry.state.get(), ModifiedFileEntryState.Rejected);

			assert.ok(!modified.getValue().includes('FarBoo'));
			assert.ok(!original.getValue().includes('FarBoo'));
		});
	});

	test('NO mirror typing inside -> accept', async function () {
		return runWithFakedTimers({}, async () => {
			assert.ok(editingService);

			const uri = URI.from({ scheme: 'test', path: 'abc\n' });

			const modelRef = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat));
			const model = modelRef.object as ChatModel;
			const session = model.editingSession;
			assertType(session, 'session not created');

			const entry = await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'FarBoo\n' }]);
			const original = store.add(await textModelService.createModelReference(entry.originalURI)).object.textEditorModel;
			const modified = store.add(await textModelService.createModelReference(entry.modifiedURI)).object.textEditorModel;

			assert.strictEqual(entry.state.get(), ModifiedFileEntryState.Modified);

			assert.strictEqual(original.getValue(), 'abc\n'.repeat(10));
			assert.strictEqual(modified.getValue(), 'FarBoo\n' + 'abc\n'.repeat(10));

			modified.pushEditOperations(null, [EditOperation.replace(new Range(1, 2, 1, 7), 'ooBar')], () => null);

			assert.ok(modified.getValue().includes('FooBar'));
			assert.ok(!original.getValue().includes('FooBar')); // typed in the AI edits, DO NOT transpose

			await entry.accept();
			assert.strictEqual(modified.getValue(), original.getValue());
			assert.strictEqual(entry.state.get(), ModifiedFileEntryState.Accepted);

			assert.ok(modified.getValue().includes('FooBar'));
			assert.ok(original.getValue().includes('FooBar'));
		});
	});

	test('ChatEditingService merges text edits it shouldn\'t merge, #272679', async function () {
		return runWithFakedTimers({}, async () => {
			assert.ok(editingService);

			const uri = URI.from({ scheme: 'test', path: 'abc' });

			const modified = store.add(await textModelService.createModelReference(uri)).object.textEditorModel;

			const modelRef = store.add(chatService.startNewLocalSession(ChatAgentLocation.Chat));
			const model = modelRef.object as ChatModel;
			const session = model.editingSession;
			assertType(session, 'session not created');

			modified.setValue('');
			await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'a' }, { range: new Range(1, 1, 1, 1), text: 'b' }]);
			assert.strictEqual(modified.getValue(), 'ab');

			modified.setValue('');
			await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'a' }]);
			await idleAfterEdit(session, model, uri, [{ range: new Range(1, 1, 1, 1), text: 'b' }]);
			assert.strictEqual(modified.getValue(), 'ba');
		});
	});

});

suite('ChatEditingMultiDiffSourceResolver', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('live review takes precedence over snapshots and keeps unsupported files until their host change disappears', async () => {
		const instantiation = workbenchInstantiationService(undefined, store);
		const entry = new class extends mock<IModifiedFileEntry>() {
			override readonly entryId = 'live';
			override readonly originalURI = URI.parse('chat-editing:/original/file.ts');
			override readonly modifiedURI = URI.file('/file.ts');
		}();
		const entries = observableValue<readonly IModifiedFileEntry[]>('entries', [entry]);
		const deleted = { ...emptySessionEntryDiff(URI.parse('snapshot:/deleted.bin'), URI.file('/deleted.bin')), isDeleted: true };
		const extra = observableValue<readonly IEditSessionEntryDiff[]>('extra', [
			{ ...emptySessionEntryDiff(URI.parse('snapshot:/before/file.ts'), entry.modifiedURI), modifiedSnapshotURI: URI.parse('snapshot:/after/file.ts') },
			deleted,
		]);
		const session = new class extends mock<IChatEditingSession>() {
			override readonly chatSessionResource = URI.parse('agent-host-copilot:/session');
			override readonly entries = entries;
			override readonly additionalReviewFiles = extra;
		}();
		const resolver = instantiation.createInstance(ChatEditingMultiDiffSourceResolver, constObservable([session]), () => session);
		const source = await resolver.resolveDiffSource(getMultiDiffSourceUri(session));
		const resources = () => source.resources.value.map(item => [item.originalUri?.toString(), item.modifiedUri?.toString()]);
		const initial = resources();
		entries.set([], undefined);
		extra.set([deleted], undefined);
		const kept = resources();
		extra.set([], undefined);
		assert.deepStrictEqual({ initial, kept, empty: resources() }, {
			initial: [['chat-editing:/original/file.ts', 'file:///file.ts'], ['snapshot:/deleted.bin', undefined]],
			kept: [['snapshot:/deleted.bin', undefined]],
			empty: [],
		});
	});
});

suite('ChatEditingModifiedDocumentEntry', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('hasDiskDivergedFromSnapshot detects externally modified disk content and preserves it when restoreToDisk is false', async () => {
		const instantiation = workbenchInstantiationService(undefined, store);
		const textModelService = instantiation.get(ITextModelService);
		const modelService = instantiation.get(IModelService);

		const uri = URI.parse('test:///diverged-file.ts');
		store.add(textModelService.registerTextModelContentProvider('test', {
			async provideTextContent(resource) {
				return store.add(modelService.createModel('newer external disk content', null, resource, false));
			},
		}));

		const ref = store.add(await textModelService.createModelReference(uri));
		const entry = store.add(instantiation.createInstance(
			ChatEditingModifiedDocumentEntry,
			ref,
			{ collapse: () => { } },
			{
				agentId: 'testAgent',
				command: undefined,
				modelId: undefined,
				requestId: 'req-1',
				sessionResource: URI.parse('vscode-chat-session://local/session-1'),
				modeId: undefined,
				applyCodeBlockSuggestionId: undefined,
				feature: undefined,
			},
			ChatEditKind.Modified,
			undefined
		));

		const divergedSnapshot: ISnapshotEntry = {
			resource: uri,
			languageId: 'plaintext',
			snapshotUri: URI.parse('chat-editing-snapshot:///diverged-file.ts'),
			original: 'original content',
			current: 'stale snapshot content',
			state: ModifiedFileEntryState.Modified,
			telemetryInfo: entry.telemetryInfo,
		};

		assert.strictEqual(entry.hasDiskDivergedFromSnapshot(divergedSnapshot), true);

		const matchingCurrentSnapshot: ISnapshotEntry = {
			...divergedSnapshot,
			current: 'newer external disk content',
		};
		assert.strictEqual(entry.hasDiskDivergedFromSnapshot(matchingCurrentSnapshot), false);

		const matchingOriginalSnapshot: ISnapshotEntry = {
			...divergedSnapshot,
			original: 'newer external disk content',
		};
		assert.strictEqual(entry.hasDiskDivergedFromSnapshot(matchingOriginalSnapshot), false);

		await entry.restoreFromSnapshot(divergedSnapshot, false);
		assert.strictEqual(entry.getCurrentContents(), 'newer external disk content');
	});
});
