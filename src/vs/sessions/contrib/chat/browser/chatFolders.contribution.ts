/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatFolders.css';
import { $, addDisposableListener, addStandardDisposableListener, append, EventType, getActiveElement, isHTMLElement, setVisibility, sharedMutationObserver } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { createInstantHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { mnemonicButtonLabel } from '../../../../base/common/labels.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { autorun, derived, IObservable, IReader, observableSignal, observableValue } from '../../../../base/common/observable.js';
import { basename, dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../workbench/browser/labels.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IChatWidget, IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { FileAttachmentWidget } from '../../../../workbench/contrib/chat/browser/attachments/chatAttachmentWidgets.js';
import { IChatContextPickService } from '../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { logSessionFoldersChanged, SessionFoldersChangeAction, SessionFoldersChangeOutcome } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { ChatInteractivity, effectiveChatInteractivity, IChat, ISession, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';

interface ITarget {
	readonly session: ISession;
	readonly chat: IChat;
}

/**
 * Offers Add Context's Folder... in a running chat whose session can work in more folders, and adds the folders the user
 * picks to the chat. The chat's input shows the folders the chat works in besides its primary one as pills, which
 * requests don't send, and removing a pill removes its folder from the chat.
 */
export class ChatFoldersContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsChatFolders';

	private readonly _widgets = this._register(new DisposableMap<IChatWidget>());

	constructor(
		@IChatContextPickService chatContextPickService: IChatContextPickService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@INotificationService private readonly notificationService: INotificationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILabelService private readonly labelService: ILabelService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();
		this._register(chatContextPickService.registerChatContextItem({
			type: 'valuePick',
			label: localize('chatFolders.addFolder', "Folder..."),
			icon: Codicon.folder,
			isEnabled: widget => !!this._getTarget(widget.viewModel?.sessionResource, undefined),
			asAttachment: async widget => {
				// The chat's folders show as pills once the chat has them
				await this._addFolders(widget);
				return undefined;
			},
		}));
		for (const widget of chatWidgetService.getAllWidgets()) {
			this._showFolderPills(widget);
		}
		this._register(chatWidgetService.onDidAddWidget(widget => this._showFolderPills(widget)));
		this._register(chatWidgetService.onDidRemoveWidget(widget => this._widgets.deleteAndDispose(widget)));
	}

	/** The session and chat of the chat resource, while the session can add folders to the running chat. */
	private _getTarget(chatResource: URI | undefined, reader: IReader | undefined): ITarget | undefined {
		const target = chatResource && this.sessionsManagementService.getSessionForChatResource(chatResource);
		return target && this._canAddFolders(target, reader) ? target : undefined;
	}

	/** Whether the chat is running, the user can send to it, and its session can add folders to it. A new chat's composer offers its own. */
	private _canAddFolders({ session, chat }: ITarget, reader: IReader | undefined): boolean {
		return session.status.read(reader) !== SessionStatus.Untitled && chat.status.read(reader) !== SessionStatus.Untitled
			&& effectiveChatInteractivity(session.isArchived.read(reader) || chat.isArchived.read(reader), chat.interactivity.read(reader)) === ChatInteractivity.Full
			&& !session.isQuickChat?.read(reader) && !!session.capabilities.read(reader).supportsChatFolders;
	}

	/** The running chat the widget shows, while the widget is open, shows the chat the user added folders from, and can still add folders to it. */
	private _getTargetOfWidget(widget: IChatWidget, chatResource: URI): ITarget | undefined {
		// A closed widget keeps its view model
		return this._widgets.has(widget) && isEqual(widget.viewModel?.sessionResource, chatResource) ? this._getTarget(chatResource, undefined) : undefined;
	}

	private async _addFolders(widget: IChatWidget): Promise<void> {
		// The folders go to the chat the user picked them for, and only while the widget still shows it
		const chatResource = widget.viewModel?.sessionResource;
		if (!chatResource || !this._getTarget(chatResource, undefined)) {
			return;
		}
		const picked = await this.fileDialogService.showOpenDialog({
			title: localize('chatFolders.addFolders.title', "Add Folders to Chat"),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: true,
			openLabel: mnemonicButtonLabel(localize({ key: 'chatFolders.addFolders.open', comment: ['&& denotes a mnemonic'] }, "&&Add")),
			// The chat's agent works on this computer, also in a window connected to a remote
			availableFileSystems: [Schemas.file],
		});
		const folders = picked?.filter(folder => folder.scheme === Schemas.file) ?? [];
		if (!folders.length || !this._getTargetOfWidget(widget, chatResource)) {
			this._logFoldersChanged(chatResource, 'add', 'cancelled');
			return;
		}
		// The agent works in the folders: ask to trust them first, together, as starting a session in them does
		const trusted = await this.workspaceTrustRequestService.requestResourcesTrust({
			uri: folders[0],
			uris: folders,
			message: localize('chatFolders.trust', "The agent in this chat will read and change files in this folder."),
			pluralMessage: localize('chatFolders.trustMany', "The agent in this chat will read and change files in these folders."),
		});
		if (!trusted) {
			this._logFoldersChanged(chatResource, 'add', 'trustDeclined');
			return;
		}
		// Adding a folder the chat already works in changes nothing
		const current = this._getTarget(chatResource, undefined);
		const currentFolders = current ? (current.chat.workspace.get() ?? current.session.workspace.get())?.folders ?? [] : [];
		const isCurrentFolder = (folder: URI) => currentFolders.some(candidate => this.uriIdentityService.extUri.isEqual(candidate.root, folder) || this.uriIdentityService.extUri.isEqual(candidate.workingDirectory, folder));
		let added = false;
		let refused = false;
		for (const folder of folders) {
			// The user may have switched chats, closed the widget, or the chat may have ended, while trusting or adding
			const target = this._getTargetOfWidget(widget, chatResource);
			if (!target) {
				break;
			}
			try {
				await this.sessionsManagementService.addChatFolder(target.session, target.chat.resource, folder);
				if (!isCurrentFolder(folder)) {
					added = true;
				}
			} catch (error) {
				refused = true;
				this.notificationService.error(localize('chatFolders.addFailed', "Could not add the folder '{0}' to this chat: {1}", basename(folder), toErrorMessage(error)));
			}
		}
		this._logFoldersChanged(chatResource, 'add', refused ? 'refused' : added ? 'added' : 'cancelled');
	}

	/** Logs a change the user made to the folders of a running chat, with the folders the chat works in now. */
	private _logFoldersChanged(chatResource: URI, action: SessionFoldersChangeAction, outcome: SessionFoldersChangeOutcome): void {
		const target = this.sessionsManagementService.getSessionForChatResource(chatResource);
		// A chat without folders of its own works in its session's
		const ownFolders = target?.chat.ownWorkingDirectories?.get();
		logSessionFoldersChanged(this.telemetryService, {
			surface: 'runningChat',
			action,
			outcome,
			folderCountAfter: ownFolders?.length ? ownFolders.length : target?.session.workspace.get()?.folders.length ?? 0,
		});
	}

	/**
	 * Shows the folders the widget's running chat works in besides its primary one, which the chat can't remove, as pills
	 * above the input. The pills only show the chat's folders: requests don't send them, as the agent already works in
	 * them. Removing a pill removes its folder from the chat.
	 */
	private _showFolderPills(widget: IChatWidget): void {
		if (this._widgets.has(widget)) {
			return;
		}
		const store = new DisposableStore();
		this._widgets.set(widget, store);
		// The folders whose pills the user removed, by chat, until the chat no longer has them
		const removing = new ResourceMap<ResourceSet>();
		const removalsChanged = observableSignal(this);
		// The session and chat of the chat the widget shows, looked up again only when the chat or its session changes
		const shownChat = observableValue<ITarget | undefined>(this, undefined);
		const lookUpShownChat = () => {
			const resource = widget.viewModel?.sessionResource;
			const found = resource && this.sessionsManagementService.getSessionForChatResource(resource);
			const current = shownChat.get();
			if (found?.session !== current?.session || found?.chat !== current?.chat) {
				shownChat.set(found || undefined, undefined);
			}
		};
		lookUpShownChat();
		store.add(widget.onDidChangeViewModel(() => lookUpShownChat()));
		store.add(this.sessionsManagementService.onDidChangeSessions(({ added, removed, changed }) => {
			const current = shownChat.get();
			// A chat can appear in any added session, or in a changed one while it has none; it can go with its session, or
			// move to the session's committed object, which replaces it under the same id
			const affected = current
				? added.length > 0 || removed.includes(current.session) || changed.some(session => session === current.session
					? !current.session.chats.get().includes(current.chat)
					: session.sessionId === current.session.sessionId)
				: added.length > 0 || changed.length > 0;
			if (affected) {
				lookUpShownChat();
			}
		}));
		const folders: IObservable<{ readonly chatResource: URI; readonly folders: readonly URI[] } | undefined> = derived(this, reader => {
			removalsChanged.read(reader);
			const target = shownChat.read(reader);
			if (!target || !this._canAddFolders(target, reader)) {
				return undefined;
			}
			const chatRemovals = removing.get(target.chat.resource);
			return { chatResource: target.chat.resource, folders: target.chat.ownWorkingDirectories?.read(reader)?.slice(1).filter(folder => !chatRemovals?.has(folder)) ?? [] };
		});
		const remove = (chatResource: URI, folder: URI) => {
			let chatRemovals = removing.get(chatResource);
			if (chatRemovals?.has(folder)) {
				return;
			}
			if (!chatRemovals) {
				chatRemovals = new ResourceSet(folder => this.uriIdentityService.extUri.getComparisonKey(folder));
				removing.set(chatResource, chatRemovals);
			}
			chatRemovals.add(folder);
			removalsChanged.trigger(undefined);
			this._removeFolder(chatResource, folder).finally(() => {
				chatRemovals.delete(folder);
				if (!chatRemovals.size && removing.get(chatResource) === chatRemovals) {
					removing.delete(chatResource);
				}
				if (!store.isDisposed) {
					removalsChanged.trigger(undefined);
				}
			});
		};

		const attachments = widget.inputPart.attachmentsContainerElement;
		const row = $('.chat-folders-container', { role: 'group', 'aria-label': localize('chatFolders.pills', "Folders of this chat") });
		const pillsContainer = append(row, $('.chat-attached-context'));
		attachments.before(row);
		store.add(toDisposable(() => row.remove()));
		// The pills can't be used while the input can't, as its attachments
		const updateInert = () => row.inert = attachments.inert;
		updateInert();
		store.add(sharedMutationObserver.observe(attachments, store, { attributes: true, attributeFilter: ['inert'] })(() => updateInert()));

		// The pills of the shown chat's folders, kept while their folder stays so that a pill keeps its focus
		let labels: ResourceLabels | undefined;
		let pillsChat: URI | undefined;
		const pills = store.add(new DisposableMap<string, { readonly element: HTMLElement } & IDisposable>());
		const focusAfterRemoving = (element: HTMLElement) => {
			if (!element.contains(getActiveElement())) {
				return;
			}
			const next = [...pillsContainer.children].find(sibling => sibling !== element && sibling.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING)
				?? [...pillsContainer.children].reverse().find(sibling => sibling !== element);
			if (isHTMLElement(next)) {
				next.focus();
			} else {
				widget.focusInput();
			}
		};
		const createPill = (chatResource: URI, folder: URI) => {
			const pillStore = new DisposableStore();
			labels ??= store.add(this.instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
			// The pill's own removal says what removing it does, rather than the attachments' "Remove from context"
			const pill = pillStore.add(this.instantiationService.createInstance(FileAttachmentWidget, folder, undefined, {
				kind: 'directory',
				id: folder.toString(),
				name: basename(folder),
				fullName: folder.fsPath,
				value: folder,
			}, undefined, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, pillsContainer, labels));
			// The parent folder tells apart folders of the same name
			pill.element.ariaLabel = localize('chatFolders.pill', "Folder of this chat, {0} in {1} (Delete to remove it from the chat)", basename(folder), this.labelService.getUriLabel(dirname(folder)));
			const onRemove = () => {
				focusAfterRemoving(pill.element);
				remove(chatResource, folder);
			};
			const removeButton = pillStore.add(new Button(pill.element, { supportIcons: true, hoverDelegate: pillStore.add(createInstantHoverDelegate()), title: localize('chatFolders.removeFolder', "Remove Folder from Chat") }));
			removeButton.element.tabIndex = -1;
			removeButton.icon = Codicon.closeCompact;
			pill.element.prepend(removeButton.element);
			pillStore.add(removeButton.onDidClick(() => onRemove()));
			pillStore.add(addStandardDisposableListener(pill.element, EventType.KEY_DOWN, e => {
				if (e.keyCode === KeyCode.Delete || e.keyCode === KeyCode.Backspace) {
					e.preventDefault();
					e.stopPropagation();
					onRemove();
				}
			}));
			pillStore.add(addDisposableListener(pill.element, EventType.AUXCLICK, e => {
				if (e.button === 1) {
					e.preventDefault();
					e.stopPropagation();
					onRemove();
				}
			}));
			pillStore.add(toDisposable(() => pill.element.remove()));
			return { element: pill.element, dispose: () => pillStore.dispose() };
		};
		store.add(autorun(reader => {
			const shown = folders.read(reader);
			if (!isEqual(shown?.chatResource, pillsChat)) {
				// The focused pill goes with the others, e.g. when the chat can no longer add folders
				if (pillsContainer.contains(getActiveElement())) {
					widget.focusInput();
				}
				pills.clearAndDisposeAll();
				pillsChat = shown?.chatResource;
			}
			const keyOf = (folder: URI) => this.uriIdentityService.extUri.getComparisonKey(folder);
			const keys = new Set(shown?.folders.map(keyOf));
			for (const [key, pill] of [...pills]) {
				if (!keys.has(key)) {
					// Also when the folder goes elsewhere, e.g. another window removes it
					focusAfterRemoving(pill.element);
					pills.deleteAndDispose(key);
				}
			}
			shown?.folders.forEach((folder, index) => {
				const key = keyOf(folder);
				let pill = pills.get(key);
				if (!pill) {
					pill = createPill(shown.chatResource, folder);
					pills.set(key, pill);
				}
				if (pillsContainer.children[index] !== pill.element) {
					pillsContainer.insertBefore(pill.element, pillsContainer.children[index] ?? null);
				}
			});
			setVisibility(!!shown?.folders.length, row);
		}));
	}

	private async _removeFolder(chatResource: URI, folder: URI): Promise<void> {
		const target = this._getTarget(chatResource, undefined);
		if (!target) {
			return;
		}
		try {
			await this.sessionsManagementService.removeChatFolder(target.session, target.chat.resource, folder);
		} catch (error) {
			this._logFoldersChanged(chatResource, 'remove', 'refused');
			this.notificationService.error(localize('chatFolders.removeFailed', "Could not remove the folder '{0}' from this chat: {1}", basename(folder), toErrorMessage(error)));
			return;
		}
		this._logFoldersChanged(chatResource, 'remove', 'removed');
	}
}

registerWorkbenchContribution2(ChatFoldersContribution.ID, ChatFoldersContribution, WorkbenchPhase.AfterRestored);
