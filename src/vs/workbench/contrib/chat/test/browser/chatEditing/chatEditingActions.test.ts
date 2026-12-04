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
import { ContextKeyExpression, ContextKeyValue, IContext, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { InputFocusedContext } from '../../../../../../platform/contextkey/common/contextkeys.js';
import { IDialogService, IConfirmationResult } from '../../../../../../platform/dialogs/common/dialogs.js';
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

	async function runCheckpointAction(actionId: string, initialInput: string, confirmRestore?: boolean) {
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
		const requestModel = new class extends mock<IChatRequestModel>() {
			override readonly id = requestId;
		};

		let checkpoint: string | undefined;
		let restoredSnapshot: string | undefined;
		let inputValue = initialInput;
		let mainInputFocusCount = 0;
		let activeInputSetCount = 0;
		let restoredAttachmentIds: string[] = [];

		const modifiedEntry = new class extends mock<IModifiedFileEntry>() {
			override readonly modifiedURI = URI.parse('test://file.ts');
			override readonly lastModifyingRequestId = requestId;
		};
		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly entries = observableValue<readonly IModifiedFileEntry[]>('entries', confirmRestore === undefined ? [] : [modifiedEntry]);
			override async restoreSnapshot(snapshotRequestId: string, _stopId: string | undefined): Promise<void> {
				restoredSnapshot = snapshotRequestId;
			}
		};
		const chatModel = new class extends mock<IChatModel>() {
			override readonly editingSession = editingSession;
			override getRequests() {
				return [requestModel];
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
		};

		instantiationService.set(IChatWidgetService, new class extends MockChatWidgetService {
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
		if (confirmRestore !== undefined) {
			await configurationService.setUserConfiguration('chat.editing.confirmEditRequestRemoval', true);
		}
		instantiationService.set(IConfigurationService, configurationService);
		instantiationService.set(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(): Promise<IConfirmationResult> {
				return { confirmed: confirmRestore ?? true };
			}
		});

		const commandHandler = CommandsRegistry.getCommand(actionId)?.handler;
		assert.ok(commandHandler);
		await commandHandler(instantiationService, requestItem);

		return {
			inputValue,
			mainInputFocusCount,
			activeInputSetCount,
			checkpoint,
			restoredSnapshot,
			restoredAttachmentIds,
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
		};
		assert.deepStrictEqual({
			restoreCheckpoint: await runCheckpointAction(RestoreCheckpointActionId, '', false),
			startOver: await runCheckpointAction(StartOverActionId, '', false),
		}, {
			restoreCheckpoint: expected,
			startOver: expected,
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

		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly entries = observableValue<readonly IModifiedFileEntry[]>('entries', options.confirmRestore === undefined ? [] : [new class extends mock<IModifiedFileEntry>() {
				override readonly modifiedURI = URI.parse('test://file.ts');
				override readonly lastModifyingRequestId = requests[requests.length - 1].id;
			}]);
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
				override readonly sessionResource = sessionResource;
				override readonly model = chatModel;
			};
			override readonly inputPart = mainInput;
			override readonly visible = !options.hidden;
			override readonly scopedContextKeyService = new class extends mock<IContextKeyService>() {
				override contextMatchesRules(rules: ContextKeyExpression | undefined): boolean {
					return !rules || rules.evaluate({
						getValue: <T extends ContextKeyValue>(key: string) => ({ [ChatContextKeys.readOnly.key]: options.readOnly ?? false })[key] as T | undefined
					});
				}
			};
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
			failedKeepsPreviousCheckpoint: await runRestoreLastCheckpoint({ requestCount: 2, activeCheckpointIndex: 1, rolledBackFromIndex: 1, initialInput: 'prompt 2', restoreError: new Error('unsaved changes') }),
			failedWithoutCheckpoint: await runRestoreLastCheckpoint({ requestCount: 1, restoreError: new Error('unsaved changes') }),
			failedAfterWritesKeepsNewCheckpoint: await runRestoreLastCheckpoint({ requestCount: 1, restoreError: new Error('write failed'), restoreErrorAfterWrites: true }),
			hiddenWidgetIsRevealed: await runRestoreLastCheckpoint({ requestCount: 1, hidden: true }),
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
			failedKeepsPreviousCheckpoint: { checkpoint: 'request-2', restoredSnapshot: undefined, inputValue: 'prompt 2', restoredAttachmentIds: undefined, failed: true },
			failedWithoutCheckpoint: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined, failed: true },
			failedAfterWritesKeepsNewCheckpoint: { checkpoint: 'request-1', restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined, failed: true },
			hiddenWidgetIsRevealed: { checkpoint: 'request-1', restoredSnapshot: 'request-1', inputValue: 'prompt 1', restoredAttachmentIds: ['attachment-1'], revealed: true },
			readOnly: { checkpoint: undefined, restoredSnapshot: undefined, inputValue: '', restoredAttachmentIds: undefined },
		});
	});
});
