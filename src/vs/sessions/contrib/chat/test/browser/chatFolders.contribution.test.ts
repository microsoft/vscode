/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatAttachmentModel, IChatAttachmentChangeEvent } from '../../../../../workbench/contrib/chat/browser/attachments/chatAttachmentModel.js';
import { IChatContextPickService, IChatContextValueItem } from '../../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { ChatInputPart } from '../../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { IChatRequestVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatInteractivity, IChat, ISession, ISessionCapabilities, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ChatFoldersContribution } from '../../browser/chatFolders.contribution.js';

suite('ChatFoldersContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const chatResource = URI.parse('agent-host-copilot:/chat-1');
	const otherChatResource = URI.parse('agent-host-copilot:/chat-2');
	const primary = URI.file('/work/primary');
	const alpha = URI.file('/work/alpha');
	const beta = URI.file('/work/beta');
	const gamma = URI.file('/work/gamma');

	interface IOptions {
		readonly sessionStatus?: SessionStatus;
		readonly chatStatus?: SessionStatus;
		readonly isQuickChat?: boolean;
		readonly isChatArchived?: boolean;
		readonly interactivity?: ChatInteractivity;
		readonly supportsChatFolders?: boolean;
		readonly folders?: URI[];
		/** The folders of the session's other chat, chat-2. */
		readonly otherFolders?: URI[];
		readonly attachments?: IChatRequestVariableEntry[];
		readonly picked?: URI[];
		/** Holds the folder dialog until the test completes it with the picked folders. */
		readonly dialog?: DeferredPromise<URI[] | undefined>;
		/** Holds the trust prompt until the test completes it. */
		readonly trust?: DeferredPromise<boolean>;
		readonly untrusted?: URI[];
		readonly refused?: URI[];
		/** Holds the removal of a folder until the test completes it. */
		readonly removal?: DeferredPromise<void>;
	}

	function setup(options: IOptions = {}) {
		const calls: string[] = [];
		const errors: string[] = [];
		const createChat = (resource: URI, folders: readonly URI[]) => upcastPartial<IChat>({
			resource,
			status: observableValue('chatStatus', options.chatStatus ?? SessionStatus.Completed),
			isArchived: observableValue('chatArchived', options.isChatArchived ?? false),
			interactivity: observableValue('interactivity', options.interactivity ?? ChatInteractivity.Full),
			ownWorkingDirectories: observableValue<readonly URI[] | undefined>('ownWorkingDirectories', [primary, ...folders]),
		});
		const chats = [createChat(chatResource, options.folders ?? []), createChat(otherChatResource, options.otherFolders ?? [])];
		const folderSetter = (chat: URI) => chats.find(candidate => isEqual(candidate.resource, chat))!.ownWorkingDirectories as ISettableObservable<readonly URI[] | undefined>;
		const session = upcastPartial<ISession>({
			status: observableValue('status', options.sessionStatus ?? SessionStatus.Completed),
			isArchived: observableValue('isArchived', false),
			isQuickChat: observableValue('isQuickChat', options.isQuickChat ?? false),
			capabilities: observableValue('capabilities', upcastPartial<ISessionCapabilities>({ supportsChatFolders: options.supportsChatFolders ?? true })),
			chats: observableValue('chats', chats),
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
		const onDidChangeViewModel = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		let shownChat = chatResource;
		const widget = upcastPartial<IChatWidget>({
			get viewModel() { return upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: shownChat }); },
			onDidChangeViewModel: onDidChangeViewModel.event,
			inputPart: upcastPartial<ChatInputPart>({ attachmentModel, onDidChangeContext: onDidChangeContext.event }),
		});
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const onDidRemoveWidget = store.add(new Emitter<IChatWidget>());
		let lookups = 0;

		let item: IChatContextValueItem | undefined;
		store.add(new ChatFoldersContribution(
			upcastPartial<IChatContextPickService>({
				registerChatContextItem: (registered): IDisposable => {
					item = registered as IChatContextValueItem;
					return toDisposable(() => item = undefined);
				},
			}),
			upcastPartial<IChatWidgetService>({ getAllWidgets: () => [widget], onDidAddWidget: Event.None, onDidRemoveWidget: onDidRemoveWidget.event }),
			upcastPartial<ISessionsManagementService>({
				onDidChangeSessions: onDidChangeSessions.event,
				getSessionForChatResource: resource => {
					lookups++;
					const chat = chats.find(candidate => isEqual(candidate.resource, resource));
					return chat && { session, chat };
				},
				addChatFolder: async (_session, chat, folder) => {
					calls.push(`add ${chat.path} ${folder.path}`);
					if (options.refused?.some(refused => isEqual(refused, folder))) {
						throw new Error('The folder could not be changed');
					}
					const folders = folderSetter(chat);
					folders.set([...folders.get() ?? [], folder], undefined);
				},
				removeChatFolder: async (_session, chat, folder) => {
					calls.push(`remove ${chat.path} ${folder.path}`);
					await options.removal?.p;
					if (options.refused?.some(refused => isEqual(refused, folder))) {
						throw new Error('The folder could not be changed');
					}
					const folders = folderSetter(chat);
					folders.set(folders.get()?.filter(candidate => !isEqual(candidate, folder)), undefined);
				},
			}),
			upcastPartial<IFileDialogService>({ showOpenDialog: async () => options.dialog ? options.dialog.p : options.picked }),
			upcastPartial<IWorkspaceTrustRequestService>({
				requestResourcesTrust: async ({ uri }) => (options.trust ? await options.trust.p : true) && !options.untrusted?.some(untrusted => isEqual(untrusted, uri)),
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
		/** The widget shows another chat, with that chat's input. */
		const showChat = (resource: URI) => {
			const previousSessionResource = shownChat;
			shownChat = resource;
			onDidChangeViewModel.fire({ previousSessionResource, currentSessionResource: resource });
		};
		/** The user closes the widget; it keeps its view model. */
		const closeWidget = () => onDidRemoveWidget.fire(widget);
		const changeSessions = (event: Partial<ISessionsChangeEvent>) => onDidChangeSessions.fire({ added: [], removed: [], changed: [], ...event });
		return { item: () => item!, widget, session, attachmentModel, calls, errors, pills, removePill, showChat, closeWidget, changeSessions, lookups: () => lookups };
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
			archivedChat: await enabled({ isChatArchived: true }),
			readOnlyChat: await enabled({ interactivity: ChatInteractivity.ReadOnly }),
			withoutCapability: await enabled({ supportsChatFolders: false }),
		}, {
			running: true,
			untitledSession: false,
			newChatInRunningSession: false,
			quickChat: false,
			archivedChat: false,
			readOnlyChat: false,
			withoutCapability: false,
		});
	});

	test('adds the picked folders to the chat, which then show as pills; a folder that is not trusted or is refused does not', async () => {
		const { item, widget, calls, errors, pills } = setup({ picked: [alpha, beta, gamma], untrusted: [beta], refused: [gamma] });
		const attached = await item().asAttachment(widget);
		assert.deepStrictEqual({ attached, calls, pills: pills(), errors }, {
			attached: undefined,
			calls: ['add /chat-1 /work/alpha', 'add /chat-1 /work/gamma'],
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
			calls: ['remove /chat-1 /work/alpha'],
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
	test('adds no folders when the user switches chats while picking or trusting them', async () => {
		const dialog = new DeferredPromise<URI[] | undefined>();
		const picking = setup({ dialog });
		const pickingAdd = picking.item().asAttachment(picking.widget);
		picking.showChat(otherChatResource);
		dialog.complete([alpha]);
		await pickingAdd;

		const trust = new DeferredPromise<boolean>();
		const trusting = setup({ picked: [alpha, beta], trust });
		const trustingAdd = trusting.item().asAttachment(trusting.widget);
		await timeout(0);
		trusting.showChat(otherChatResource);
		trust.complete(true);
		await trustingAdd;

		assert.deepStrictEqual({ picking: picking.calls, trusting: trusting.calls }, { picking: [], trusting: [] });
	});

	test('adds no folders when the user closes the widget while picking or trusting them', async () => {
		const dialog = new DeferredPromise<URI[] | undefined>();
		const picking = setup({ dialog });
		const pickingAdd = picking.item().asAttachment(picking.widget);
		picking.closeWidget();
		dialog.complete([alpha]);
		await pickingAdd;

		const trust = new DeferredPromise<boolean>();
		const trusting = setup({ picked: [alpha, beta], trust });
		const trustingAdd = trusting.item().asAttachment(trusting.widget);
		await timeout(0);
		trusting.closeWidget();
		trust.complete(true);
		await trustingAdd;

		assert.deepStrictEqual({ picking: picking.calls, trusting: trusting.calls }, { picking: [], trusting: [] });
	});

	test('a pending removal in one chat does not hide the same folder in another', async () => {
		const removal = new DeferredPromise<void>();
		const { calls, pills, removePill, showChat } = setup({ folders: [alpha], otherFolders: [alpha], removal });
		removePill(pillId(alpha));
		showChat(otherChatResource);
		await timeout(0);
		const otherChatWhileRemoving = pills();
		removal.complete();
		await timeout(0);
		assert.deepStrictEqual({ calls, otherChatWhileRemoving, after: pills() }, {
			calls: ['remove /chat-1 /work/alpha'],
			otherChatWhileRemoving: [pillId(alpha)],
			after: [pillId(alpha)],
		});
	});

	test('looks up the shown chat again only for session changes that can concern it', () => {
		const { session, changeSessions, lookups } = setup({ folders: [alpha] });
		const before = lookups();
		changeSessions({ changed: [upcastPartial<ISession>({})] });
		changeSessions({ changed: [session] });
		const afterUnrelatedChanges = lookups() - before;
		changeSessions({ removed: [session] });
		assert.deepStrictEqual({ afterUnrelatedChanges, afterRemoval: lookups() - before }, { afterUnrelatedChanges: 0, afterRemoval: 1 });
	});
});
