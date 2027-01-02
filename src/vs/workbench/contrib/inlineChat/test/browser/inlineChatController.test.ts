/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { constObservable, observableFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { IResourceEditorInputIdentifier } from '../../../../../platform/editor/common/editor.js';
import { isLocation } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IMarkerDecorationsService } from '../../../../../editor/common/services/markerDecorations.js';
import { createTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ISharedWebContentExtractorService } from '../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { IEditorIdentifier, IUntypedEditorInput } from '../../../../common/editor.js';
import { IEditorService, ISaveEditorsResult } from '../../../../services/editor/common/editorService.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ChatAttachmentModel } from '../../../chat/browser/attachments/chatAttachmentModel.js';
import { IChatAttachmentResolveService } from '../../../chat/browser/attachments/chatAttachmentResolveService.js';
import { ChatWidget } from '../../../chat/browser/widget/chatWidget.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatEditingService, IChatEditReviewSession, IModifiedFileEntry, ModifiedFileEntryState } from '../../../chat/common/editing/chatEditingService.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { INotebookEditorService } from '../../../notebook/browser/services/notebookEditorService.js';
import { getAgentHostAttachmentRange, InlineChatController, InlineChatUntitledSaveHandler } from '../../browser/inlineChatController.js';
import { IInlineChatSession, IInlineChatSessionService } from '../../browser/inlineChatSessionService.js';
import { InlineChatZoneWidget } from '../../browser/inlineChatZoneWidget.js';
import { InlineChatConfigKeys } from '../../common/inlineChat.js';

suite('InlineChatController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let model: ITextModel;
	let attachmentModel: ChatAttachmentModel;

	setup(() => {
		model = store.add(createTextModel('first line\nsecond line\nthird line'));
		attachmentModel = store.add(new ChatAttachmentModel(
			new class extends mock<IFileService>() { },
			new class extends mock<ISharedWebContentExtractorService>() { },
			new class extends mock<IChatAttachmentResolveService>() { },
		));
	});

	test('uses the cursor line for empty Agent Host attachment selections', () => {
		const uri = URI.file('/test/target.ts');
		const entry = attachmentModel.asFileVariableEntry(uri, getAgentHostAttachmentRange(model, new Selection(2, 10, 2, 10)));

		assert.deepStrictEqual({
			attachment: isLocation(entry.value) ? entry.value : undefined,
			noSelection: getAgentHostAttachmentRange(model, null),
		}, {
			attachment: {
				uri,
				range: new Range(2, 1, 2, 12),
			},
			noSelection: undefined,
		});
	});

	test('preserves non-empty Agent Host attachment selections', () => {
		const selection = new Selection(3, 4, 1, 2);
		const uri = URI.file('/test/target.ts');

		assert.deepStrictEqual(
			attachmentModel.asFileVariableEntry(uri, getAgentHostAttachmentRange(model, selection)).value,
			{ uri, range: selection },
		);
	});

	test('keeps an untitled prompt when saving for Agent Host is cancelled', async () => {
		const source = URI.from({ scheme: Schemas.untitled, path: '/test/untitled.ts' });
		const saves: URI[] = [];
		const disposedSessions: URI[] = [];
		const replays: { resource: URI; message: string }[] = [];
		const editor = new class extends mock<IEditorIdentifier>() { }();
		const handler = new InlineChatUntitledSaveHandler(
			() => true,
			new class extends mock<IEditorService>() {
				override findEditors(resource: URI | IResourceEditorInputIdentifier): readonly IEditorIdentifier[] {
					if (URI.isUri(resource)) {
						saves.push(resource);
					}
					return [editor];
				}

				override async save(_editor: IEditorIdentifier): Promise<ISaveEditorsResult> {
					return { success: false, editors: [] };
				}
			}(),
			async (source, target, message) => {
				disposedSessions.push(source);
				replays.push({ resource: target, message });
			},
			new class extends mock<ILogService>() { }(),
		);

		const handled = await handler.handle(source, 'Add a test');

		assert.deepStrictEqual({ handled, saves, disposedSessions, replays }, {
			handled: true,
			saves: [source],
			disposedSessions: [],
			replays: [],
		});
	});

	test('replays an untitled Agent Host prompt against the saved file', async () => {
		const source = URI.from({ scheme: Schemas.untitled, path: '/test/untitled.ts' });
		const target = URI.file('/test/saved.ts');
		const disposedSessions: URI[] = [];
		const replays: { resource: URI; message: string }[] = [];
		const editor = new class extends mock<IEditorIdentifier>() { }();
		const handler = new InlineChatUntitledSaveHandler(
			() => true,
			new class extends mock<IEditorService>() {
				override findEditors(_resource: URI | IResourceEditorInputIdentifier): readonly IEditorIdentifier[] {
					return [editor];
				}

				override async save(_editor: IEditorIdentifier): Promise<ISaveEditorsResult> {
					const savedEditor: IUntypedEditorInput = { resource: target };
					return { success: true, editors: [savedEditor] };
				}
			}(),
			async (source, target, message) => {
				disposedSessions.push(source);
				replays.push({ resource: target, message });
			},
			new class extends mock<ILogService>() { }(),
		);

		const handled = await handler.handle(source, 'Add a test');

		assert.deepStrictEqual({ handled, disposedSessions, replays }, {
			handled: true,
			disposedSessions: [source],
			replays: [{ resource: target, message: 'Add a test' }],
		});
	});

	test('leaves untitled input on the legacy path when Agent Host is disabled', async () => {
		const source = URI.from({ scheme: Schemas.untitled, path: '/test/untitled.ts' });
		const saves: URI[] = [];
		const handler = new InlineChatUntitledSaveHandler(
			() => false,
			new class extends mock<IEditorService>() {
				override findEditors(resource: URI | IResourceEditorInputIdentifier): readonly IEditorIdentifier[] {
					if (URI.isUri(resource)) {
						saves.push(resource);
					}
					return [];
				}
			}(),
			async () => { },
			new class extends mock<ILogService>() { }(),
		);

		const handled = await handler.handle(source, 'Add a test');

		assert.deepStrictEqual({ handled, saves }, { handled: false, saves: [] });
	});

	test('run finishes when the file is edited or the session is closed', async () => {
		const run = async (event: 'edited' | 'closed' | 'closedBeforeSending', resolveOnResponse = true) => {
			// Has a listener as long as the run observes the selected model
			const modelChanges = store.add(new Emitter<void>());
			const onDidDispose = store.add(new Emitter<void>());
			const entry = observableValue<IModifiedFileEntry | undefined>('entry', undefined);
			let sent = false;
			const zone = upcastPartial<InlineChatZoneWidget>({
				widget: upcastPartial<InlineChatZoneWidget['widget']>({
					chatWidget: upcastPartial<ChatWidget>({
						attachmentModel,
						input: upcastPartial<ChatWidget['input']>({
							selectedLanguageModel: observableFromEvent(modelChanges.event, () => undefined),
							switchModelByQualifiedName: () => {
								if (event === 'closedBeforeSending') {
									onDidDispose.fire();
								}
								return true;
							},
						}),
						setInput: () => { },
						acceptInput: async () => {
							sent = true;
							return undefined;
						},
					}),
					focus: () => { },
				}),
				domNode: mainWindow.document.createElement('div'),
				show: () => { },
				dispose: () => { },
			});
			const controller = store.add(new InlineChatController(
				store.add(createTestCodeEditor(model)),
				upcastPartial<IInstantiationService>({ createInstance: (ctor: unknown) => ctor === InlineChatZoneWidget ? zone : Disposable.None }),
				upcastPartial<INotebookEditorService>({ getNotebookForPossibleCell: () => undefined }),
				upcastPartial<IInlineChatSessionService>({
					onDidChangeSessions: Event.None,
					getSessionByTextModel: () => undefined,
					createSession: async () => upcastPartial<IInlineChatSession>({
						editingSession: upcastPartial<IChatEditReviewSession>({ onDidDispose: onDidDispose.event, getEntry: () => entry.get(), readEntry: (_uri, reader) => entry.read(reader) }),
					}),
				}),
				upcastPartial<ICodeEditorService>({}),
				store.add(new MockContextKeyService()),
				new TestConfigurationService({ [InlineChatConfigKeys.DefaultModel]: 'test-model' }),
				upcastPartial<IEditorService>({ visibleEditorPanes: [] }),
				upcastPartial<IMarkerDecorationsService>({}),
				upcastPartial<ILanguageModelsService>({}),
				upcastPartial<ILogService>({}),
				upcastPartial<IChatEditingService>({ editingSessionsObs: constObservable([]) }),
				upcastPartial<IChatService>({}),
			));
			let result: boolean | undefined;
			void controller.run({ message: 'question', autoSend: true, resolveOnResponse, attachDiagnostics: false }).then(value => result = value);
			await timeout(0);
			const waiting = modelChanges.hasListeners();
			if (event === 'edited') {
				entry.set(upcastPartial<IModifiedFileEntry>({ state: constObservable(ModifiedFileEntryState.Modified), isCurrentlyBeingModifiedBy: constObservable(undefined) }), undefined);
			} else if (event === 'closed') {
				onDidDispose.fire();
			}
			await timeout(0);
			return { sent, waiting, result, listening: modelChanges.hasListeners() };
		};

		assert.deepStrictEqual({
			edited: await run('edited'),
			closed: await run('closed'),
			closedBeforeSending: await run('closedBeforeSending'),
			closedByDefault: await run('closed', false),
			closedBeforeSendingByDefault: await run('closedBeforeSending', false),
		}, {
			edited: { sent: true, waiting: true, result: true, listening: false },
			closed: { sent: true, waiting: true, result: false, listening: false },
			closedBeforeSending: { sent: false, waiting: false, result: false, listening: false },
			closedByDefault: { sent: true, waiting: true, result: true, listening: false },
			closedBeforeSendingByDefault: { sent: false, waiting: false, result: true, listening: false },
		});
	});
});
