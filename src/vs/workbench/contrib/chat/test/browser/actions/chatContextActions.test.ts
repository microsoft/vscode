/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { Selection } from '../../../../../../editor/common/core/selection.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { TestFileEditorInput } from '../../../../../test/browser/workbenchTestServices.js';
import { registerChatContextActions } from '../../../browser/actions/chatContextActions.js';
import { IChatExecuteActionContext } from '../../../browser/actions/chatExecuteActions.js';
import { ChatAttachmentModel } from '../../../browser/attachments/chatAttachmentModel.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { CHAT_ATTACH_CONTEXT_ACTION_ID, ChatAgentLocation } from '../../../common/constants.js';

suite('ChatContextActions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const revealEffect of ['switch editor', 'change selection'] as const) {
		test(`Add Selection to Chat preserves the source when revealing chat can ${revealEffect}`, async () => {
			store.add(registerChatContextActions());
			const log: string[] = [];
			let selection = new Selection(2, 3, 4, 5);
			let activeEditor: EditorInput | undefined = store.add(new TestFileEditorInput(URI.file('/workspace/file.ts'), 'testFile'));
			let activeTextEditorControl: ICodeEditor | undefined = upcastPartial<ICodeEditor>({
				getSelection: () => selection,
			});
			const widget = upcastPartial<IChatWidget>({
				focusInput: () => { log.push('focus chat'); },
				attachmentModel: upcastPartial<ChatAttachmentModel>({
					addFile: async (uri, range) => { log.push(`attach ${uri.path}:${range?.startLineNumber},${range?.startColumn}-${range?.endLineNumber},${range?.endColumn}`); },
				}),
			});
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				get activeEditor() { return activeEditor; },
				get activeTextEditorControl() { return activeTextEditorControl; },
			}));
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				lastFocusedWidget: undefined,
				revealWidget: async () => {
					log.push('reveal chat');
					if (revealEffect === 'switch editor') {
						activeEditor = undefined;
						activeTextEditorControl = undefined;
					} else {
						selection = new Selection(8, 1, 8, 1);
					}
					return widget;
				},
			}));

			const attachSelection = CommandsRegistry.getCommand('workbench.action.chat.attachSelection')!.handler;
			await instantiationService.invokeFunction(attachSelection);

			assert.deepStrictEqual(log, ['reveal chat', 'focus chat', 'attach /workspace/file.ts:2,3-4,5']);
		});
	}

	for (const visible of [false, true]) {
		test(`Add Selection to Chat ${visible ? 'reuses a visible' : 'replaces a hidden'} inline widget`, async () => {
			store.add(registerChatContextActions());
			const log: string[] = [];
			const createWidget = (name: string) => upcastPartial<IChatWidget>({
				visible: name === 'revealed' || visible,
				location: name === 'inline' ? ChatAgentLocation.EditorInline : ChatAgentLocation.Chat,
				focusInput: () => { log.push(`focus ${name}`); },
				attachmentModel: upcastPartial<ChatAttachmentModel>({
					addFile: async uri => { log.push(`attach ${uri.path} to ${name}`); },
				}),
			});
			const inlineWidget = createWidget('inline');
			const revealedWidget = createWidget('revealed');
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				activeEditor: store.add(new TestFileEditorInput(URI.file('/workspace/file.ts'), 'testFile')),
				activeTextEditorControl: upcastPartial<ICodeEditor>({ getSelection: () => new Selection(2, 3, 4, 5) }),
			}));
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				lastFocusedWidget: inlineWidget,
				revealWidget: async () => { log.push('reveal chat'); return revealedWidget; },
			}));

			const attachSelection = CommandsRegistry.getCommand('workbench.action.chat.attachSelection')!.handler;
			await instantiationService.invokeFunction(attachSelection);

			assert.deepStrictEqual(log, visible
				? ['focus inline', 'attach /workspace/file.ts to inline']
				: ['reveal chat', 'focus revealed', 'attach /workspace/file.ts to revealed']);
		});
	}

	test('Add File to Chat attaches the given file, and replaces any open quick input with the context picker when there is no file to attach', async () => {
		store.add(registerChatContextActions());

		const log: string[] = [];
		const widget = upcastPartial<IChatWidget>({
			focusInput: () => { },
			attachmentModel: upcastPartial<ChatAttachmentModel>({
				addFile: async uri => { log.push(`attach ${uri.path}`); },
			}),
		});

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: undefined,
			revealWidget: async () => widget,
		}));
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
			activeTextEditorControl: undefined,
			activeEditor: undefined,
		}));
		instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({
			cancel: async () => { log.push('cancel the open quick input'); },
		}));
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
			executeCommand: async (id: string, context: IChatExecuteActionContext) => {
				log.push(`run ${id} for ${context.widget === widget ? 'the revealed widget' : 'another widget'}`);
				return undefined;
			},
		}));

		const attachFile = CommandsRegistry.getCommand('workbench.action.chat.attachFile')!.handler;
		await instantiationService.invokeFunction(attachFile, URI.file('/workspace/file.ts'));
		await instantiationService.invokeFunction(attachFile);

		assert.deepStrictEqual(log, [
			'attach /workspace/file.ts',
			'cancel the open quick input',
			`run ${CHAT_ATTACH_CONTEXT_ACTION_ID} for the revealed widget`,
		]);
	});
});
