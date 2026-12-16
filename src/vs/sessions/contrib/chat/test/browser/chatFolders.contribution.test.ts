/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, getActiveElement } from '../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatAttachmentModel } from '../../../../../workbench/contrib/chat/browser/attachments/chatAttachmentModel.js';
import { IChatContextPickService, IChatContextValueItem } from '../../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { ChatInputPart } from '../../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { IChatRequestVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { ILanguageModelsService } from '../../../../../workbench/contrib/chat/common/languageModels.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatInteractivity, IChat, ISession, ISessionCapabilities, ISessionFolder, ISessionWorkspace, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { ChatFoldersContribution } from '../../browser/chatFolders.contribution.js';

/** Records the payloads of the `agents/sessionFoldersChanged` events logged through it. */
class FoldersChangedTelemetryService extends NullTelemetryServiceShape {
	readonly changes: unknown[] = [];

	override publicLog2(eventName?: string, data?: unknown): void {
		if (eventName === 'agents/sessionFoldersChanged') {
			this.changes.push(data);
		}
	}
}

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
		/** The chat has no folders of its own and works in its session's, these. */
		readonly sessionFolders?: URI[];
		/** The folders of the session's other chat, chat-2. */
		readonly otherFolders?: URI[];
		readonly attachments?: IChatRequestVariableEntry[];
		readonly picked?: URI[];
		/** Holds the folder dialog until the test completes it with the picked folders. */
		readonly dialog?: DeferredPromise<URI[] | undefined>;
		/** Holds the trust prompt until the test completes it. */
		readonly trust?: DeferredPromise<boolean>;
		readonly declineTrust?: boolean;
		readonly refused?: URI[];
		/** Holds the removal of a folder until the test completes it. */
		readonly removal?: DeferredPromise<void>;
	}

	function setup(options: IOptions = {}) {
		const calls: string[] = [];
		const errors: string[] = [];
		/** The folders each trust dialog asked for. */
		const trustDialogs: string[][] = [];
		const toWorkspace = (folders: readonly URI[]) => upcastPartial<ISessionWorkspace>({ folders: folders.map(folder => upcastPartial<ISessionFolder>({ root: folder, workingDirectory: folder })) });
		const sessionWorkspace = observableValue('sessionWorkspace', options.sessionFolders && toWorkspace(options.sessionFolders));
		const createChat = (resource: URI, ownFolders: readonly URI[]) => {
			const ownWorkingDirectories = observableValue<readonly URI[] | undefined>('ownWorkingDirectories', ownFolders);
			return upcastPartial<IChat>({
				resource,
				status: observableValue('chatStatus', options.chatStatus ?? SessionStatus.Completed),
				isArchived: observableValue('chatArchived', options.isChatArchived ?? false),
				interactivity: observableValue('interactivity', options.interactivity ?? ChatInteractivity.Full),
				ownWorkingDirectories,
				workspace: derived(reader => {
					const own = ownWorkingDirectories.read(reader);
					return own?.length ? toWorkspace(own) : sessionWorkspace.read(reader);
				}),
			});
		};
		let chats = [createChat(chatResource, options.sessionFolders ? [] : [primary, ...options.folders ?? []]), createChat(otherChatResource, [primary, ...options.otherFolders ?? []])];
		const folderSetter = (chat: URI) => chats.find(candidate => isEqual(candidate.resource, chat))!.ownWorkingDirectories as ISettableObservable<readonly URI[] | undefined>;
		const capabilities = observableValue('capabilities', upcastPartial<ISessionCapabilities>({ supportsChatFolders: options.supportsChatFolders ?? true }));
		const createSession = () => upcastPartial<ISession>({
			sessionId: 'session-1',
			status: observableValue('status', options.sessionStatus ?? SessionStatus.Completed),
			isArchived: observableValue('isArchived', false),
			isQuickChat: observableValue('isQuickChat', options.isQuickChat ?? false),
			capabilities,
			chats: observableValue('chats', chats),
			workspace: sessionWorkspace,
		});
		let session = createSession();

		// The input's own attachments, which requests send; the folders' pills are not among them
		const attachments: IChatRequestVariableEntry[] = [...options.attachments ?? []];
		const input = $('.chat-input-container');
		const attachmentsContainer = append(input, $('.chat-attachments-container'));
		const editor = append(input, $<HTMLTextAreaElement>('textarea.input'));
		// Attached, so that the pills can take focus
		mainWindow.document.body.append(input);
		store.add(toDisposable(() => input.remove()));
		const onDidChangeViewModel = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		let shownChat = chatResource;
		const widget = upcastPartial<IChatWidget>({
			get viewModel() { return upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: shownChat }); },
			onDidChangeViewModel: onDidChangeViewModel.event,
			focusInput: () => editor.focus(),
			inputPart: upcastPartial<ChatInputPart>({ attachmentModel: upcastPartial<ChatAttachmentModel>({ attachments, addContext: (...added: IChatRequestVariableEntry[]) => { attachments.push(...added); } }), attachmentsContainerElement: attachmentsContainer }),
		});
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const onDidRemoveWidget = store.add(new Emitter<IChatWidget>());
		let lookups = 0;

		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ILanguageModelsService, upcastPartial<ILanguageModelsService>({}));

		let item: IChatContextValueItem | undefined;
		const telemetryService = new FoldersChangedTelemetryService();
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
					// As the provider, adds nothing for a folder the chat already works in
					const folders = folderSetter(chat);
					if (!folders.get()?.some(candidate => isEqual(candidate, folder))) {
						folders.set([...folders.get() ?? [], folder], undefined);
					}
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
				requestResourcesTrust: async ({ uri, uris }) => {
					trustDialogs.push((uris ?? [uri]).map(folder => folder.path));
					return (options.trust ? await options.trust.p : true) && !options.declineTrust;
				},
			}),
			upcastPartial<INotificationService>({ error: message => { errors.push(String(message)); return undefined!; } }),
			instantiationService,
			// The same labels on every platform
			upcastPartial<ILabelService>({ getUriLabel: uri => uri.path }),
			instantiationService.invokeFunction(accessor => accessor.get(IUriIdentityService)),
			telemetryService,
		));

		const pillElements = () => [...input.querySelectorAll<HTMLElement>('.chat-folders-container .chat-attached-context-attachment')];
		/** What the user sees: the names of the folders' pills, and the input's attachments, which requests send. */
		const pills = () => pillElements().map(pill => pill.textContent);
		/** The user removes the folder's pill with its close button. */
		const removePill = (name: string) => pillElements().find(pill => pill.textContent === name)!.querySelector<HTMLElement>('.monaco-button')!.click();
		const pill = (name: string) => pillElements().find(pill => pill.textContent === name)!;
		/** The name of the focused pill, 'input' when the input has focus, or 'none'. */
		const focused = () => getActiveElement() === editor ? 'input' : pillElements().find(pill => pill.contains(getActiveElement()))?.textContent ?? 'none';
		/** The user removes the focused pill with the Delete key. */
		const deleteFocusedPill = () => getActiveElement()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', keyCode: 46, bubbles: true, cancelable: true }));
		/** The widget shows another chat, with that chat's input. */
		const showChat = (resource: URI) => {
			const previousSessionResource = shownChat;
			shownChat = resource;
			onDidChangeViewModel.fire({ previousSessionResource, currentSessionResource: resource });
		};
		/** The user closes the widget; it keeps its view model. */
		const closeWidget = () => onDidRemoveWidget.fire(widget);
		const changeSessions = (event: Partial<ISessionsChangeEvent>) => onDidChangeSessions.fire({ added: [], removed: [], changed: [], ...event });
		/** The session's committed object replaces it under the same id, with new objects for its chats. */
		const replaceSession = () => {
			chats = chats.map(chat => createChat(chat.resource, chat.ownWorkingDirectories!.get()!));
			session = createSession();
			changeSessions({ changed: [session] });
		};
		/** The session can no longer add folders to its chats. */
		const dropFolderSupport = () => capabilities.set(upcastPartial<ISessionCapabilities>({ supportsChatFolders: false }), undefined);
		/** Another window changes the chat's folders. */
		const setFolders = (folders: URI[]) => folderSetter(chatResource).set([primary, ...folders], undefined);
		return { folderChanges: telemetryService.changes, item: () => item!, widget, session: () => session, replaceSession, dropFolderSupport, attachments, attachmentsContainer, setFolders, pillElements, calls, errors, trustDialogs, pills, pill, focused, deleteFocusedPill, removePill, showChat, closeWidget, changeSessions, lookups: () => lookups };
	}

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

	test('asks to trust the picked folders in one dialog, then adds them to the chat, which then show as pills; a refused folder does not', async () => {
		const { item, widget, calls, errors, trustDialogs, pills, attachments } = setup({ picked: [alpha, beta, gamma], refused: [gamma] });
		const attached = await item().asAttachment(widget);
		assert.deepStrictEqual({ attached, trustDialogs, calls, pills: pills(), attachments, errors }, {
			attached: undefined,
			trustDialogs: [['/work/alpha', '/work/beta', '/work/gamma']],
			calls: ['add /chat-1 /work/alpha', 'add /chat-1 /work/beta', 'add /chat-1 /work/gamma'],
			pills: ['alpha', 'beta'],
			attachments: [],
			errors: ['Could not add the folder \'gamma\' to this chat: The folder could not be changed'],
		});
	});

	test('adds none of the picked folders when the user declines to trust them', async () => {
		const { item, widget, calls, trustDialogs, pills } = setup({ picked: [alpha, beta], declineTrust: true });
		await item().asAttachment(widget);
		assert.deepStrictEqual({ trustDialogs, calls, pills: pills() }, { trustDialogs: [['/work/alpha', '/work/beta']], calls: [], pills: [] });
	});

	test('shows the chat\'s folders besides its primary one as pills that requests do not send', () => {
		const { pills, attachments } = setup({ folders: [alpha, beta] });
		assert.deepStrictEqual({ pills: pills(), attachments }, { pills: ['alpha', 'beta'], attachments: [] });
	});

	test('removing a pill removes its folder from the chat, and the pill does not come back meanwhile', async () => {
		const removal = new DeferredPromise<void>();
		const { calls, pills, removePill } = setup({ folders: [alpha, beta], removal });
		removePill('alpha');
		await timeout(0);
		const whileRemoving = pills();
		removal.complete();
		await timeout(0);
		assert.deepStrictEqual({ calls, whileRemoving, after: pills() }, {
			calls: ['remove /chat-1 /work/alpha'],
			whileRemoving: ['beta'],
			after: ['beta'],
		});
	});

	test('a pill whose folder the chat keeps comes back', async () => {
		const { errors, pills, removePill } = setup({ folders: [alpha], refused: [alpha] });
		removePill('alpha');
		await timeout(0);
		assert.deepStrictEqual({ pills: pills(), errors }, {
			pills: ['alpha'],
			errors: ['Could not remove the folder \'alpha\' from this chat: The folder could not be changed'],
		});
	});

	test('a widget without a running chat that can add folders shows no folder pills and keeps its attachments', () => {
		const composerPill: IChatRequestVariableEntry = { kind: 'directory', id: `session-folder:${gamma.toString()}`, name: 'gamma', value: gamma };
		const { pills, attachments } = setup({ isQuickChat: true, folders: [alpha], attachments: [composerPill] });
		assert.deepStrictEqual({ pills: pills(), attachments }, { pills: [], attachments: [composerPill] });
	});

	test('a pill says which folder of the chat it is, and that removing it removes the folder from the chat', () => {
		const { pillElements } = setup({ folders: [alpha, URI.file('/other/alpha')] });
		assert.deepStrictEqual(pillElements().map(element => ({ ariaLabel: element.ariaLabel, removeButtons: element.querySelectorAll('.monaco-button').length })), [
			{ ariaLabel: 'Folder of this chat, alpha in /work (Delete to remove it from the chat)', removeButtons: 1 },
			{ ariaLabel: 'Folder of this chat, alpha in /other (Delete to remove it from the chat)', removeButtons: 1 },
		]);
	});

	test('when another window removes the focused pill\'s folder, the focus moves to the next pill, then the input', async () => {
		const { pill, focused, setFolders } = setup({ folders: [alpha, beta] });
		pill('alpha').focus();
		setFolders([beta]);
		const afterFirst = focused();
		setFolders([]);
		assert.deepStrictEqual([afterFirst, focused()], ['beta', 'input']);
	});

	test('deleting the focused pill with the keyboard moves the focus to the next pill, then the previous one, then the input', async () => {
		const { calls, pill, focused, deleteFocusedPill } = setup({ folders: [alpha, beta, gamma] });
		const focusedAfterDeleting: string[] = [];
		pill('beta').focus();
		deleteFocusedPill();
		await timeout(0);
		focusedAfterDeleting.push(focused());
		deleteFocusedPill();
		await timeout(0);
		focusedAfterDeleting.push(focused());
		deleteFocusedPill();
		await timeout(0);
		focusedAfterDeleting.push(focused());
		assert.deepStrictEqual({ calls, focusedAfterDeleting }, {
			calls: ['remove /chat-1 /work/beta', 'remove /chat-1 /work/gamma', 'remove /chat-1 /work/alpha'],
			focusedAfterDeleting: ['gamma', 'alpha', 'input'],
		});
	});

	test('a pill keeps its focus when the chat\'s other folders change', async () => {
		const { item, widget, pill, focused, removePill } = setup({ folders: [alpha, beta], picked: [gamma] });
		const element = pill('alpha');
		element.focus();
		removePill('beta');
		await item().asAttachment(widget);
		await timeout(0);
		assert.deepStrictEqual({ focused: focused(), samePill: pill('alpha') === element }, { focused: 'alpha', samePill: true });
	});

	test('the pills cannot be used while the input cannot', async () => {
		const { attachmentsContainer, pill } = setup({ folders: [alpha] });
		const row = pill('alpha').closest<HTMLElement>('.chat-folders-container')!;
		attachmentsContainer.inert = true;
		await timeout(0);
		const disabled = row.inert;
		attachmentsContainer.inert = false;
		await timeout(0);
		// The row mirrors the attachments' inert without being taken for them, e.g. by the smoke tests' `.chat-attachments-container[inert]`
		const attachmentContainers = row.parentElement!.querySelectorAll('.chat-attachments-container').length;
		assert.deepStrictEqual({ disabled, enabled: row.inert, attachmentContainers }, { disabled: true, enabled: false, attachmentContainers: 1 });
	});

	test('logs adding folders to the chat and removing one, and how it ended, with the folders the chat works in afterwards', async () => {
		const add = async (options: IOptions) => {
			const { item, widget, folderChanges } = setup(options);
			await item().asAttachment(widget);
			return folderChanges;
		};
		const remove = async (options: IOptions) => {
			const { removePill, folderChanges } = setup(options);
			removePill('alpha');
			await timeout(0);
			return folderChanges;
		};

		assert.deepStrictEqual({
			added: await add({ picked: [alpha, beta] }),
			trustDeclined: await add({ picked: [alpha], declineTrust: true }),
			refused: await add({ picked: [alpha, gamma], refused: [gamma] }),
			cancelled: await add({ picked: undefined }),
			alreadyThere: await add({ folders: [alpha], picked: [alpha] }),
			inSessionFolders: await add({ sessionFolders: [primary, beta], picked: [alpha], declineTrust: true }),
			removed: await remove({ folders: [alpha, beta] }),
			removeRefused: await remove({ folders: [alpha], refused: [alpha] }),
		}, {
			// The chat's primary folder counts
			added: [{ surface: 'runningChat', action: 'add', outcome: 'added', folderCountAfter: 3 }],
			trustDeclined: [{ surface: 'runningChat', action: 'add', outcome: 'trustDeclined', folderCountAfter: 1 }],
			refused: [{ surface: 'runningChat', action: 'add', outcome: 'refused', folderCountAfter: 2 }],
			cancelled: [{ surface: 'runningChat', action: 'add', outcome: 'cancelled', folderCountAfter: 1 }],
			// The provider adds nothing for a folder the chat already works in
			alreadyThere: [{ surface: 'runningChat', action: 'add', outcome: 'cancelled', folderCountAfter: 2 }],
			// A chat without folders of its own works in its session's
			inSessionFolders: [{ surface: 'runningChat', action: 'add', outcome: 'trustDeclined', folderCountAfter: 2 }],
			removed: [{ surface: 'runningChat', action: 'remove', outcome: 'removed', folderCountAfter: 2 }],
			removeRefused: [{ surface: 'runningChat', action: 'remove', outcome: 'refused', folderCountAfter: 2 }],
		});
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
		removePill('alpha');
		showChat(otherChatResource);
		await timeout(0);
		const otherChatWhileRemoving = pills();
		removal.complete();
		await timeout(0);
		assert.deepStrictEqual({ calls, otherChatWhileRemoving, after: pills() }, {
			calls: ['remove /chat-1 /work/alpha'],
			otherChatWhileRemoving: ['alpha'],
			after: ['alpha'],
		});
	});

	test('looks up the shown chat again only for session changes that can concern it', () => {
		const { session, changeSessions, lookups } = setup({ folders: [alpha] });
		const before = lookups();
		changeSessions({ changed: [upcastPartial<ISession>({ sessionId: 'session-2' })] });
		changeSessions({ changed: [session()] });
		const afterUnrelatedChanges = lookups() - before;
		changeSessions({ removed: [session()] });
		assert.deepStrictEqual({ afterUnrelatedChanges, afterRemoval: lookups() - before }, { afterUnrelatedChanges: 0, afterRemoval: 1 });
	});

	test('follows the chat when its session\'s committed object replaces it under the same id', () => {
		const { replaceSession, setFolders, pills } = setup({ folders: [alpha] });
		replaceSession();
		setFolders([alpha, beta]);
		assert.deepStrictEqual(pills(), ['alpha', 'beta']);
	});

	test('the input takes the focus when the focused pill goes because the chat can no longer add folders', () => {
		const { pill, focused, dropFolderSupport, pills } = setup({ folders: [alpha, beta] });
		pill('alpha').focus();
		dropFolderSupport();
		assert.deepStrictEqual({ focused: focused(), pills: pills() }, { focused: 'input', pills: [] });
	});
});
