/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatWidget, IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatAttachmentModel, IChatAttachmentChangeEvent } from '../../../../../workbench/contrib/chat/browser/attachments/chatAttachmentModel.js';
import { IChatContextPickService, IChatContextValueItem } from '../../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { ChatInputPart } from '../../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { IChatRequestVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChat, ISession, ISessionCapabilities, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ChatFoldersContribution } from '../../browser/chatFolders.contribution.js';

suite('ChatFoldersContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const chatResource = URI.parse('agent-host-copilot:/chat-1');
	const primary = URI.file('/work/primary');
	const alpha = URI.file('/work/alpha');
	const beta = URI.file('/work/beta');
	const gamma = URI.file('/work/gamma');

	interface IOptions {
		readonly sessionStatus?: SessionStatus;
		readonly chatStatus?: SessionStatus;
		readonly isQuickChat?: boolean;
		readonly supportsChatFolders?: boolean;
		readonly folders?: URI[];
		readonly attachments?: IChatRequestVariableEntry[];
		readonly picked?: URI[];
		readonly untrusted?: URI[];
		readonly refused?: URI[];
		/** Holds the removal of a folder until the test completes it. */
		readonly removal?: DeferredPromise<void>;
	}

	function setup(options: IOptions = {}) {
		const calls: string[] = [];
		const errors: string[] = [];
		const session = upcastPartial<ISession>({
			status: observableValue('status', options.sessionStatus ?? SessionStatus.Completed),
			isArchived: observableValue('isArchived', false),
			isQuickChat: observableValue('isQuickChat', options.isQuickChat ?? false),
			capabilities: observableValue('capabilities', upcastPartial<ISessionCapabilities>({ supportsChatFolders: options.supportsChatFolders ?? true })),
		});
		const folders = observableValue<readonly URI[] | undefined>('ownWorkingDirectories', [primary, ...options.folders ?? []]);
		const chat = upcastPartial<IChat>({
			resource: chatResource,
			status: observableValue('chatStatus', options.chatStatus ?? SessionStatus.Completed),
			ownWorkingDirectories: folders,
		});

		let attachments: IChatRequestVariableEntry[] = [...options.attachments ?? []];
		const onDidChangeAttachments = store.add(new Emitter<IChatAttachmentChangeEvent>());
		const attachmentModel = upcastPartial<ChatAttachmentModel>({
			get attachments() { return attachments; },
			onDidChange: onDidChangeAttachments.event,
			delete: (...ids: string[]) => {
				attachments = attachments.filter(attachment => !ids.includes(attachment.id));
				onDidChangeAttachments.fire({ deleted: ids, added: [], updated: [] });
			},
			addContext: (...added: IChatRequestVariableEntry[]) => {
				attachments = [...attachments, ...added];
				onDidChangeAttachments.fire({ deleted: [], added, updated: [] });
			},
			clear: () => {
				const deleted = attachments.map(attachment => attachment.id);
				attachments = [];
				onDidChangeAttachments.fire({ deleted, added: [], updated: [] });
			},
		});
		const onDidChangeContext = store.add(new Emitter<{ removed?: IChatRequestVariableEntry[] }>());
		const widget = upcastPartial<IChatWidget>({
			viewModel: upcastPartial<IChatWidget['viewModel'] & object>({ sessionResource: chatResource }),
			onDidChangeViewModel: Event.None,
			inputPart: upcastPartial<ChatInputPart>({ attachmentModel, onDidChangeContext: onDidChangeContext.event }),
		});

		let item: IChatContextValueItem | undefined;
		store.add(new ChatFoldersContribution(
			upcastPartial<IChatContextPickService>({
				registerChatContextItem: (registered): IDisposable => {
					item = registered as IChatContextValueItem;
					return toDisposable(() => item = undefined);
				},
			}),
			upcastPartial<IChatWidgetService>({ getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None }),
			upcastPartial<ISessionsManagementService>({
				onDidChangeSessions: Event.None,
				getSessionForChatResource: resource => isEqual(resource, chatResource) ? { session, chat } : undefined,
				addChatFolder: async (_session, _chat, folder) => {
					calls.push(`add ${folder.path}`);
					if (options.refused?.some(refused => isEqual(refused, folder))) {
						throw new Error('The folder could not be changed');
					}
					folders.set([...folders.get() ?? [], folder], undefined);
				},
				removeChatFolder: async (_session, _chat, folder) => {
					calls.push(`remove ${folder.path}`);
					await options.removal?.p;
					if (options.refused?.some(refused => isEqual(refused, folder))) {
						throw new Error('The folder could not be changed');
					}
					folders.set(folders.get()?.filter(candidate => !isEqual(candidate, folder)), undefined);
				},
			}),
			upcastPartial<IFileDialogService>({ showOpenDialog: async () => options.picked }),
			upcastPartial<IWorkspaceTrustRequestService>({
				requestResourcesTrust: async ({ uri }) => !options.untrusted?.some(untrusted => isEqual(untrusted, uri)),
			}),
			upcastPartial<INotificationService>({ error: message => { errors.push(String(message)); return undefined!; } }),
		));

		/** What the user sees: the input's attachments, by id. */
		const pills = () => attachments.map(attachment => attachment.id);
		/** The user removes a pill with its close button. */
		const removePill = (id: string) => {
			const pill = attachments.find(attachment => attachment.id === id)!;
			attachmentModel.delete(id);
			onDidChangeContext.fire({ removed: [pill] });
		};
		return { item: () => item!, widget, attachmentModel, calls, errors, pills, removePill };
	}

	const pillId = (folder: URI) => `chat-folder:${folder.toString()}`;

	test('is offered only in a running chat whose session can work in more folders', async () => {
		const enabled = async (options: IOptions) => {
			const { item, widget } = setup(options);
			return item().isEnabled!(widget);
		};
		assert.deepStrictEqual({
			running: await enabled({}),
			untitledSession: await enabled({ sessionStatus: SessionStatus.Untitled }),
			newChatInRunningSession: await enabled({ chatStatus: SessionStatus.Untitled }),
			quickChat: await enabled({ isQuickChat: true }),
			withoutCapability: await enabled({ supportsChatFolders: false }),
		}, {
			running: true,
			untitledSession: false,
			newChatInRunningSession: false,
			quickChat: false,
			withoutCapability: false,
		});
	});

	test('adds the picked folders to the chat, which then show as pills; a folder that is not trusted or is refused does not', async () => {
		const { item, widget, calls, errors, pills } = setup({ picked: [alpha, beta, gamma], untrusted: [beta], refused: [gamma] });
		const attached = await item().asAttachment(widget);
		assert.deepStrictEqual({ attached, calls, pills: pills(), errors }, {
			attached: undefined,
			calls: ['add /work/alpha', 'add /work/gamma'],
			pills: [pillId(alpha)],
			errors: ['Could not add the folder \'gamma\' to this chat: The folder could not be changed'],
		});
	});

	test('shows the chat\'s folders besides its primary one, also after a request clears the input', async () => {
		const { attachmentModel, pills } = setup({ folders: [alpha, beta] });
		const before = pills();
		attachmentModel.clear();
		await timeout(0);
		assert.deepStrictEqual({ before, after: pills() }, { before: [pillId(alpha), pillId(beta)], after: [pillId(alpha), pillId(beta)] });
	});

	test('removing a pill removes its folder from the chat, and the pill does not come back meanwhile', async () => {
		const removal = new DeferredPromise<void>();
		const { calls, pills, removePill } = setup({ folders: [alpha, beta], removal });
		removePill(pillId(alpha));
		await timeout(0);
		const whileRemoving = pills();
		removal.complete();
		await timeout(0);
		assert.deepStrictEqual({ calls, whileRemoving, after: pills() }, {
			calls: ['remove /work/alpha'],
			whileRemoving: [pillId(beta)],
			after: [pillId(beta)],
		});
	});

	test('a pill whose folder the chat keeps comes back', async () => {
		const { errors, pills, removePill } = setup({ folders: [alpha], refused: [alpha] });
		removePill(pillId(alpha));
		await timeout(0);
		assert.deepStrictEqual({ pills: pills(), errors }, {
			pills: [pillId(alpha)],
			errors: ['Could not remove the folder \'alpha\' from this chat: The folder could not be changed'],
		});
	});

	test('a widget without a running chat that can add folders shows no folder pills and keeps its other attachments', () => {
		const composerPill: IChatRequestVariableEntry = { kind: 'directory', id: `session-folder:${gamma.toString()}`, name: 'gamma', value: gamma };
		const { pills } = setup({ isQuickChat: true, folders: [alpha], attachments: [composerPill] });
		assert.deepStrictEqual(pills(), [composerPill.id]);
	});

	test('does nothing when the user cancels the folder dialog', async () => {
		const { item, widget, calls, pills } = setup({ picked: undefined });
		assert.deepStrictEqual({ attached: await item().asAttachment(widget), calls, pills: pills() }, { attached: undefined, calls: [], pills: [] });
	});
});
