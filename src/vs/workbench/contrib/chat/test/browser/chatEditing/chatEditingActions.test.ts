/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../../../../base/common/keybindings.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EditorContextKeys } from '../../../../../../editor/common/editorContextKeys.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyValue, IContext } from '../../../../../../platform/contextkey/common/contextkey.js';
import { InputFocusedContext } from '../../../../../../platform/contextkey/common/contextkeys.js';
import { IConfirmation, IConfirmationResult, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { KeybindingsRegistry } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ChatAttachmentModel } from '../../../browser/attachments/chatAttachmentModel.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { RestoreCheckpointActionId, StartOverActionId } from '../../../browser/chatEditing/chatEditingActions.js';
import { ChatInputPart } from '../../../browser/widget/input/chatInputPart.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatRequestFileEntry, IChatRequestVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { IChatEditingSession, IModifiedFileEntry } from '../../../common/editing/chatEditingService.js';
import { IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';
import { IChatRequestViewModel, IChatViewModel } from '../../../common/model/chatViewModel.js';
import { IParsedChatRequest } from '../../../common/requestParser/chatParserTypes.js';
import { MockChatService } from '../../common/chatService/mockChatService.js';
import { MockChatWidgetService } from '../widget/mockChatWidget.js';

suite('Chat editing actions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Enter edits a focused transcript request but not controls in an editor hover', () => {
		const enterHash = decodeKeybinding(KeyCode.Enter, OperatingSystem.Windows)!.getHashCode();
		const rule = KeybindingsRegistry.getDefaultKeybindingsForOS(OperatingSystem.Windows)
			.find(rule => rule.keybinding?.getHashCode() === enterHash && rule.command === 'workbench.action.chat.editRequests');
		assert.ok(rule?.when);
		const context = (hoverFocused: boolean): IContext => ({
			getValue: <T extends ContextKeyValue>(key: string) => ({
				[ChatContextKeys.inChatSession.key]: true,
				[EditorContextKeys.textInputFocus.key]: false,
				[EditorContextKeys.hoverFocused.key]: hoverFocused,
				[ChatContextKeys.readOnly.key]: false,
			})[key] as T | undefined
		});
		assert.deepStrictEqual({
			transcript: rule.when.evaluate(context(false)),
			hover: rule.when.evaluate(context(true)),
		}, { transcript: true, hover: false });
	});

	test('Delete actions do not run while a native input is focused', () => {
		const deleteHash = decodeKeybinding(KeyCode.Delete, OperatingSystem.Windows)!.getHashCode();
		const rules = KeybindingsRegistry.getDefaultKeybindingsForOS(OperatingSystem.Windows)
			.filter(rule => rule.keybinding?.getHashCode() === deleteHash && (
				rule.command === 'workbench.action.chat.undoEdits'
				|| rule.command === RestoreCheckpointActionId
			));
		const context = (inputFocused: boolean): IContext => ({
			getValue: <T extends ContextKeyValue>(key: string) => ({
				[ChatContextKeys.inChatSession.key]: true,
				[InputFocusedContext.key]: inputFocused,
			})[key] as T | undefined
		});

		assert.deepStrictEqual(rules.map(rule => ({
			command: rule.command,
			inTranscript: rule.when?.evaluate(context(false)),
			inNativeInput: rule.when?.evaluate(context(true)),
		})).sort((a, b) => (a.command ?? '').localeCompare(b.command ?? '')), [
			{
				command: RestoreCheckpointActionId,
				inTranscript: true,
				inNativeInput: false,
			},
			{
				command: 'workbench.action.chat.undoEdits',
				inTranscript: true,
				inNativeInput: false,
			},
		]);
	});

	interface ICheckpointActionOptions {
		/** Whether the requests to remove made no file edits. Only relevant when `confirmRestore` is set. */
		readonly textOnly?: boolean;
		/** Whether the request made edits that are not in the working set, like in agent host sessions. */
		readonly editsOutsideWorkingSet?: boolean;
		/**
		 * How the command is invoked: by its keybinding on the focused transcript item (default is with
		 * the item as argument, like a toolbar click), or by the transcript control after it confirmed
		 * discarding edits in place.
		 */
		readonly invocation?: 'keyboard' | 'confirmedInTranscript';
		/** Adds a request after the target one, either still in the transcript or rolled back as the active checkpoint. */
		readonly laterRequest?: 'visible' | 'activeCheckpoint';
	}

	async function runCheckpointAction(actionId: string, initialInput: string, confirmRestore?: boolean, options?: ICheckpointActionOptions) {
		const instantiationService = store.add(new TestInstantiationService());
		const sessionResource = URI.parse('test://session');
		const requestId = 'request-1';
		const attachment: IChatRequestFileEntry = {
			id: 'attachment-1',
			kind: 'file',
			name: 'file.ts',
			value: URI.parse('test://file.ts'),
		};
		const requestItem = new class extends mock<IChatRequestViewModel>() {
			override readonly id = requestId;
			override readonly sessionResource = sessionResource;
			override readonly message = new class extends mock<IParsedChatRequest>() { };
			override readonly messageText = 'original request';
			override readonly attachedContext = [attachment];
		};
		const requestModels: IChatRequestModel[] = [new class extends mock<IChatRequestModel>() {
			override readonly id = requestId;
			override readonly shouldBeRemovedOnSend = undefined;
		}];
		const laterRequest = options?.laterRequest;
		if (laterRequest) {
			requestModels.push(new class extends mock<IChatRequestModel>() {
				override readonly id = 'request-2';
				override readonly shouldBeRemovedOnSend = laterRequest === 'activeCheckpoint' ? { requestId: 'request-2' } : undefined;
			});
		}

		let checkpoint: string | undefined = laterRequest === 'activeCheckpoint' ? 'request-2' : undefined;
		let dialog: { title: string | undefined; message: string } | undefined;
		let restoredSnapshot: string | undefined;
		let inputValue = initialInput;
		let mainInputFocusCount = 0;
		let activeInputSetCount = 0;
		let restoredAttachmentIds: string[] = [];

		const modifiedEntry = new class extends mock<IModifiedFileEntry>() {
			override readonly modifiedURI = URI.parse('test://workspace/file.ts');
			override readonly lastModifyingRequestId = requestId;
		};
		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly entries = observableValue<readonly IModifiedFileEntry[]>('entries', confirmRestore === undefined || options?.textOnly || options?.editsOutsideWorkingSet ? [] : [modifiedEntry]);
			override hasEditsInRequest(): boolean {
				return !options?.textOnly;
			}
			override async restoreSnapshot(snapshotRequestId: string, _stopId: string | undefined): Promise<void> {
				restoredSnapshot = snapshotRequestId;
			}
		};
		const chatModel = new class extends mock<IChatModel>() {
			override readonly editingSession = editingSession;
			override get checkpoint() {
				return requestModels.find(request => request.id === checkpoint);
			}
			override getRequests() {
				return requestModels;
			}
			override setCheckpoint(value: string | undefined): void {
				checkpoint = value;
			}
		};
		const inputEditor = new class extends mock<CodeEditorWidget>() {
			override getValue(): string {
				return inputValue;
			}
		};
		const attachmentModel = new class extends mock<ChatAttachmentModel>() {
			override get attachments(): readonly IChatRequestVariableEntry[] {
				return [];
			}
		};
		const mainInput = new class extends mock<ChatInputPart>() {
			override get inputEditor(): CodeEditorWidget {
				return inputEditor;
			}
			override get attachmentModel(): ChatAttachmentModel {
				return attachmentModel;
			}
			override focus(): void {
				mainInputFocusCount++;
			}
			override setValue(value: string, _transient: boolean): void {
				inputValue = value;
			}
			override async restoreAttachments(attachments: readonly IChatRequestVariableEntry[]): Promise<void> {
				restoredAttachmentIds = attachments.map(attachment => attachment.id);
			}
		};
		const activeInput = new class extends mock<ChatInputPart>() {
			override setValue(_value: string, _transient: boolean): void {
				activeInputSetCount++;
			}
		};
		const viewModel = new class extends mock<IChatViewModel>() {
			override readonly model = chatModel;
		};
		const widget = new class extends mock<IChatWidget>() {
			override readonly viewModel = viewModel;
			override readonly input = activeInput;
			override readonly inputPart = mainInput;
			override getFocus() {
				return requestItem;
			}
		};

		instantiationService.set(IChatWidgetService, new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget;
			override getWidgetBySessionResource() {
				return widget;
			}
		});
		instantiationService.set(IChatService, new class extends MockChatService {
			override getSession() {
				return chatModel;
			}
		});
		const configurationService = new TestConfigurationService();
		await configurationService.setUserConfiguration('chat.editing.confirmEditRequestRemoval', confirmRestore !== undefined);
		instantiationService.set(IConfigurationService, configurationService);
		instantiationService.set(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(confirmation: IConfirmation): Promise<IConfirmationResult> {
				dialog = { title: confirmation.title, message: confirmation.message };
				return { confirmed: confirmRestore ?? true };
			}
		});

		const commandHandler = CommandsRegistry.getCommand(actionId)?.handler;
		assert.ok(commandHandler);
		if (options?.invocation === 'keyboard') {
			await commandHandler(instantiationService);
		} else {
			await commandHandler(instantiationService, options?.invocation === 'confirmedInTranscript' ? { item: requestItem, discardEditsConfirmed: true } : requestItem);
		}

		return {
			inputValue,
			mainInputFocusCount,
			activeInputSetCount,
			checkpoint,
			restoredSnapshot,
			restoredAttachmentIds,
			...(dialog ? { dialog } : {}),
		};
	}

	test('Start Over restores the first request to an empty main input', async () => {
		assert.deepStrictEqual(await runCheckpointAction(StartOverActionId, ''), {
			inputValue: 'original request',
			mainInputFocusCount: 1,
			activeInputSetCount: 0,
			checkpoint: 'request-1',
			restoredSnapshot: 'request-1',
			restoredAttachmentIds: ['attachment-1'],
		});
	});

	test('Start Over preserves existing main input content', async () => {
		assert.deepStrictEqual(await runCheckpointAction(StartOverActionId, 'existing draft'), {
			inputValue: 'existing draft',
			mainInputFocusCount: 0,
			activeInputSetCount: 0,
			checkpoint: 'request-1',
			restoredSnapshot: 'request-1',
			restoredAttachmentIds: [],
		});
	});

	test('checkpoint actions do not change the input when restore is canceled', async () => {
		const expected = {
			inputValue: '',
			mainInputFocusCount: 0,
			activeInputSetCount: 0,
			checkpoint: undefined,
			restoredSnapshot: undefined,
			restoredAttachmentIds: [],
			dialog: {
				title: 'Do you want to undo your last edit?',
				message: 'This will remove your last request and undo the edits made to file.ts. Do you want to proceed?',
			},
		};
		assert.deepStrictEqual({
			restoreCheckpoint: await runCheckpointAction(RestoreCheckpointActionId, '', false),
			startOver: await runCheckpointAction(StartOverActionId, '', false),
		}, {
			restoreCheckpoint: expected,
			startOver: expected,
		});
	});

	test('removing text-only requests asks for confirmation and cancel keeps the conversation', async () => {
		const canceled = {
			inputValue: 'draft',
			mainInputFocusCount: 0,
			activeInputSetCount: 0,
			checkpoint: 'request-2',
			restoredSnapshot: undefined,
			restoredAttachmentIds: [],
			dialog: {
				title: 'Do you want to remove your last request?',
				message: 'This will remove your last request and its response from the conversation. Do you want to proceed?',
			},
		};
		const options: ICheckpointActionOptions = { textOnly: true, laterRequest: 'activeCheckpoint' };
		assert.deepStrictEqual({
			undoRequestsCanceled: await runCheckpointAction('workbench.action.chat.undoEdits', 'draft', false, options),
			restoreCheckpointCanceled: await runCheckpointAction(RestoreCheckpointActionId, 'draft', false, options),
			startOverCanceled: await runCheckpointAction(StartOverActionId, 'draft', false, options),
			undoRequestsConfirmed: await runCheckpointAction('workbench.action.chat.undoEdits', 'draft', true, { textOnly: true, laterRequest: 'visible' }),
			undoRequestsWithoutConfirmation: await runCheckpointAction('workbench.action.chat.undoEdits', 'draft', undefined, { textOnly: true, laterRequest: 'visible' }),
		}, {
			undoRequestsCanceled: canceled,
			restoreCheckpointCanceled: canceled,
			startOverCanceled: canceled,
			undoRequestsConfirmed: {
				inputValue: 'draft',
				mainInputFocusCount: 0,
				activeInputSetCount: 0,
				checkpoint: undefined,
				restoredSnapshot: 'request-1',
				restoredAttachmentIds: [],
				dialog: {
					title: 'Do you want to remove this and all subsequent requests?',
					message: 'This will remove this request, all subsequent requests, and their responses from the conversation. Do you want to proceed?',
				},
			},
			undoRequestsWithoutConfirmation: {
				inputValue: 'draft',
				mainInputFocusCount: 0,
				activeInputSetCount: 0,
				checkpoint: undefined,
				restoredSnapshot: 'request-1',
				restoredAttachmentIds: [],
			},
		});
	});

	test('Delete on a focused request with edits outside the working set asks for confirmation', async () => {
		const canceled = {
			inputValue: 'draft',
			mainInputFocusCount: 0,
			activeInputSetCount: 0,
			checkpoint: undefined,
			restoredSnapshot: undefined,
			restoredAttachmentIds: [],
			dialog: {
				title: 'Do you want to remove your last request?',
				message: 'This will remove your last request and undo its file edits. Do you want to proceed?',
			},
		};
		const restored = {
			inputValue: 'draft',
			mainInputFocusCount: 0,
			activeInputSetCount: 0,
			checkpoint: 'request-1',
			restoredSnapshot: 'request-1',
			restoredAttachmentIds: [],
		};
		assert.deepStrictEqual({
			undoRequestsCanceled: await runCheckpointAction('workbench.action.chat.undoEdits', 'draft', false, { editsOutsideWorkingSet: true, invocation: 'keyboard' }),
			restoreCheckpointCanceled: await runCheckpointAction(RestoreCheckpointActionId, 'draft', false, { editsOutsideWorkingSet: true, invocation: 'keyboard' }),
			restoreCheckpointConfirmed: await runCheckpointAction(RestoreCheckpointActionId, 'draft', true, { editsOutsideWorkingSet: true, invocation: 'keyboard', laterRequest: 'visible' }),
			restoreCheckpointWithoutConfirmation: await runCheckpointAction(RestoreCheckpointActionId, 'draft', undefined, { invocation: 'keyboard' }),
			confirmedInTranscript: await runCheckpointAction(RestoreCheckpointActionId, 'draft', true, { editsOutsideWorkingSet: true, invocation: 'confirmedInTranscript' }),
			confirmedInTranscriptTextOnly: await runCheckpointAction(RestoreCheckpointActionId, 'draft', false, { textOnly: true, invocation: 'confirmedInTranscript' }),
		}, {
			undoRequestsCanceled: canceled,
			restoreCheckpointCanceled: canceled,
			restoreCheckpointConfirmed: {
				...restored,
				dialog: {
					title: 'Do you want to remove this and all subsequent requests?',
					message: 'This will remove this request and all subsequent requests, and undo their file edits. Do you want to proceed?',
				},
			},
			restoreCheckpointWithoutConfirmation: restored,
			confirmedInTranscript: restored,
			confirmedInTranscriptTextOnly: {
				...canceled,
				dialog: {
					title: 'Do you want to remove your last request?',
					message: 'This will remove your last request and its response from the conversation. Do you want to proceed?',
				},
			},
		});
	});

	interface IRestoreLastCheckpointOptions {
		readonly requestCount: number;
		/** Index of the request selected as checkpoint by an earlier restore in this window. */
		readonly activeCheckpointIndex?: number;
		/** Requests from this index on are already rolled back by the editing session, e.g. after a reload. */
		readonly rolledBackFromIndex?: number;
		readonly requestsWithoutAttachments?: number[];
		readonly initialInput?: string;
		readonly inputAttachmentIds?: string[];
		readonly confirmRestore?: boolean;
		/** Whether the requests to remove made no file edits. Only relevant when `confirmRestore` is set. */
		readonly textOnly?: boolean;
		/** Whether the requests that are already rolled back made file edits. */
		readonly rolledBackEdits?: boolean;
		/** A request is being edited when the command runs: the user keeps its unsent changes, or the widget switches to another session meanwhile. */
		readonly requestEdit?: 'kept' | 'sessionReplaced';
		readonly readOnly?: boolean;
		readonly hidden?: boolean;
		readonly restoreError?: Error;
		/** Whether the failing restore still moved the files to the target, like a partial write failure. */
		readonly restoreErrorAfterWrites?: boolean;
	}

	async function runRestoreLastCheckpoint(options: IRestoreLastCheckpointOptions) {
		const instantiationService = store.add(new TestInstantiationService());
		const sessionResource = URI.parse('test://session');
		const requests = Array.from({ length: options.requestCount }, (_, index) => new class extends mock<IChatRequestModel>() {
			override readonly id = `request-${index + 1}`;
			override readonly message = new class extends mock<IParsedChatRequest>() {
				override readonly text = `prompt ${index + 1}`;
			};
			override readonly attachedContext: IChatRequestVariableEntry[] = options.requestsWithoutAttachments?.includes(index) ? [] : [{ id: `attachment-${index + 1}`, kind: 'file', name: 'file.ts', value: URI.parse('test://file.ts') }];
			override shouldBeRemovedOnSend = options.rolledBackFromIndex !== undefined && index >= options.rolledBackFromIndex ? { requestId: `request-${index + 1}` } : undefined;
		});
		const rollBackFrom = (requestId: string) => {
			const index = requests.findIndex(request => request.id === requestId);
			requests.forEach((request, i) => request.shouldBeRemovedOnSend = i >= index ? { requestId: request.id } : undefined);
		};

		let checkpoint = options.activeCheckpointIndex === undefined ? undefined : requests[options.activeCheckpointIndex];
		let restoredSnapshot: string | undefined;
		let inputValue = options.initialInput ?? '';
		let restoredAttachmentIds: string[] | undefined;
		let revealed = false;
		let sessionReplaced = false;

		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly entries = observableValue<readonly IModifiedFileEntry[]>('entries', options.confirmRestore === undefined || options.textOnly ? [] : [new class extends mock<IModifiedFileEntry>() {
				override readonly modifiedURI = URI.parse('test://file.ts');
				override readonly lastModifyingRequestId = requests[requests.length - 1].id;
			}]);
			override hasEditsInRequest(requestId: string): boolean {
				return !options.textOnly || (!!options.rolledBackEdits && !!requests.find(request => request.id === requestId)?.shouldBeRemovedOnSend);
			}
			override async restoreSnapshot(snapshotRequestId: string): Promise<void> {
				if (options.restoreError) {
					if (options.restoreErrorAfterWrites) {
						rollBackFrom(snapshotRequestId);
					}
					throw options.restoreError;
				}
				restoredSnapshot = snapshotRequestId;
				rollBackFrom(snapshotRequestId);
			}
		};
		const chatModel = new class extends mock<IChatModel>() {
			override readonly editingSession = editingSession;
			override get checkpoint() {
				return checkpoint;
			}
			override getRequests() {
				return requests;
			}
			override setCheckpoint(value: string | undefined): void {
				checkpoint = requests.find(request => request.id === value);
			}
		};
		const mainInput = new class extends mock<ChatInputPart>() {
			override get inputEditor(): CodeEditorWidget {
				return new class extends mock<CodeEditorWidget>() {
					override getValue() { return inputValue; }
				};
			}
			override get attachmentModel(): ChatAttachmentModel {
				return new class extends mock<ChatAttachmentModel>() {
					override get attachments(): IChatRequestVariableEntry[] {
						return (options.inputAttachmentIds ?? []).map(id => ({ id, kind: 'file', name: 'file.ts', value: URI.parse('test://file.ts') }));
					}
				};
			}
			override focus(): void { }
			override setValue(value: string): void {
				inputValue = value;
			}
			override async restoreAttachments(attachments: readonly IChatRequestVariableEntry[]): Promise<void> {
				restoredAttachmentIds = attachments.map(attachment => attachment.id);
			}
		};
		const widget = new class extends mock<IChatWidget>() {
			override readonly viewModel = new class extends mock<IChatViewModel>() {
				override get sessionResource() {
					return sessionReplaced ? URI.parse('test://other-session') : sessionResource;
				}
				override readonly model = chatModel;
				override get editing() {
					return options.requestEdit && !sessionReplaced ? new class extends mock<IChatRequestViewModel>() { } : undefined;
				}
			};
			override async cancelEditing(): Promise<void> {
				sessionReplaced = options.requestEdit === 'sessionReplaced';
			}
			override readonly inputPart = mainInput;
			override readonly visible = !options.hidden;
			override readonly isReadOnly = options.readOnly ?? false;
			override readonly isLockedToCodingAgent = false;
		};

		instantiationService.set(IChatWidgetService, new class extends MockChatWidgetService {
			override readonly lastFocusedWidget = widget;
			override getWidgetBySessionResource() {
				return widget;
			}
			override async reveal(): Promise<boolean> {
				revealed = true;
				return true;
			}
		});
		instantiationService.set(IChatService, new class extends MockChatService {
			override getSession() {
				return chatModel;
			}
		});
		const configurationService = new TestConfigurationService();
		if (options.confirmRestore !== undefined) {
			await configurationService.setUserConfiguration('chat.editing.confirmEditRequestRemoval', true);
		}
		instantiationService.set(IConfigurationService, configurationService);
		instantiationService.set(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(): Promise<IConfirmationResult> {
				return { confirmed: options.confirmRestore ?? true };
			}
		});

		const commandHandler = CommandsRegistry.getCommand('workbench.action.chat.restoreLastCheckpoint')?.handler;
		assert.ok(commandHandler);
		let failed = false;
		try {
			await commandHandler(instantiationService);
		} catch (error) {
			assert.strictEqual(error, options.restoreError);
			failed = true;
		}

		return { checkpoint: checkpoint?.id, restoredSnapshot, inputValue, restoredAttachmentIds, ...(failed ? { failed } : {}), ...(revealed ? { revealed } : {}) };
	}

	test('Restore to Last Checkpoint walks back one request at a time', async () => {
		assert.deepStrictEqual({
			noRequests: await runRestoreLastCheckpoint({ requestCount: 0 }),
			latest: await runRestoreLastCheckpoint({ requestCount: 2 }),
			preservesDraft: await runRestoreLastCheckpoint({ requestCount: 2, initialInput: 'draft' }),
			previous: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', inputAttachmentIds: ['attachment-2'] }),
			afterReload: await runRestoreLastCheckpoint({ requestCount: 3, rolledBackFromIndex: 1 }),
			clearsAttachmentsOfReplacedPrompt: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, requestsWithoutAttachments: [0], initialInput: 'prompt 2', inputAttachmentIds: ['attachment-2'] }),
			preservesEditedRestoredPrompt: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'edited', inputAttachmentIds: ['attachment-2'] }),
			preservesRestoredPromptWithAddedAttachment: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', inputAttachmentIds: ['attachment-2', 'added'] }),
			firstAlreadyRestored: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 0, rolledBackFromIndex: 0, initialInput: 'prompt 1' }),
			canceled: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', confirmRestore: false }),
			canceledTextOnly: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', confirmRestore: false, textOnly: true }),
			canceledTextOnlyAfterRolledBackEdits: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', confirmRestore: false, textOnly: true, rolledBackEdits: true }),
			failedKeepsPreviousCheckpoint: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', restoreError: new Error('unsaved changes') }),
			failedWithoutCheckpoint: await runRestoreLastCheckpoint({ requestCount: 1, restoreError: new Error('unsaved changes') }),
			failedAfterWritesKeepsNewCheckpoint: await runRestoreLastCheckpoint({ requestCount: 1, restoreError: new Error('write failed'), restoreErrorAfterWrites: true }),
			hiddenWidgetIsRevealed: await runRestoreLastCheckpoint({ requestCount: 1, hidden: true }),
			keepsRequestEdit: await runRestoreLastCheckpoint({ requestCount: 2, requestEdit: 'kept' }),
			sessionReplacedDuringRequestEdit: await runRestoreLastCheckpoint({ requestCount: 2, requestEdit: 'sessionReplaced' }),
			readOnly: await runRestoreLastCheckpoint({ requestCount: 2, readOnly: true }),
		}, {
			noRequests: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined },
			latest: { checkpoint: 'request-2', restoredSnapshot: 'request-2', inputValue: 'prompt 2', restoredAttachmentIds: ['attachment-2'] },
			preservesDraft: { checkpoint: 'request-2', restoredSnapshot: 'request-2', inputValue: 'draft', restoredAttachmentIds: undefined },
			previous: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'prompt 1', restoredAttachmentIds: ['attachment-1'] },
			afterReload: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'prompt 1', restoredAttachmentIds: ['attachment-1'] },
			clearsAttachmentsOfReplacedPrompt: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'prompt 1', restoredAttachmentIds: [] },
			preservesEditedRestoredPrompt: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'edited', restoredAttachmentIds: undefined },
			preservesRestoredPromptWithAddedAttachment: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'prompt 2', restoredAttachmentIds: undefined },
			firstAlreadyRestored: { checkpoint: 'request-1', restoredSnapshot: undefined, inputValue: 'prompt 1', restoredAttachmentIds: undefined },
			canceled: { checkpoint: 'request-2', restoredSnapshot: undefined, inputValue: 'prompt 2', restoredAttachmentIds: undefined },
			canceledTextOnly: { checkpoint: 'request-2', restoredSnapshot: undefined, inputValue: 'prompt 2', restoredAttachmentIds: undefined },
			canceledTextOnlyAfterRolledBackEdits: { checkpoint: 'request-2', restoredSnapshot: undefined, inputValue: 'prompt 2', restoredAttachmentIds: undefined },
			failedKeepsPreviousCheckpoint: { checkpoint: 'request-2', restoredSnapshot: undefined, inputValue: 'prompt 2', restoredAttachmentIds: undefined, failed: true },
			failedWithoutCheckpoint: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined, failed: true },
			failedAfterWritesKeepsNewCheckpoint: { checkpoint: 'request-1', restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined, failed: true },
			hiddenWidgetIsRevealed: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'prompt 1', restoredAttachmentIds: ['attachment-1'], revealed: true },
			keepsRequestEdit: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined },
			sessionReplacedDuringRequestEdit: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined },
			readOnly: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined },
		});
	});
});
