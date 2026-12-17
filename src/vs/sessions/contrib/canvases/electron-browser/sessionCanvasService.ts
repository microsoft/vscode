/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { arrayEquals } from '../../../../base/common/equals.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, derivedOpts, IObservable, IReader, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../platform/progress/common/progress.js';
import { CanvasDefinitionOpener, CanvasInput, ICanvasContext, ICanvasContextService, ICanvasDefinition, ICanvasDefinitionProvider, ICanvasService, ICanvasWorkingSets, isCanvasOwner } from '../../../../workbench/contrib/canvases/common/canvas.js';
import { CanvasDefinitionStore } from '../../../../workbench/contrib/canvases/common/canvasDefinitionStore.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ISessionsHostLayoutService } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { getMainWindowHost, getWindowHost, IFocusedSessionHostService, ISessionHost, ISessionHostService, SessionHostKind } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { IChat, ISession, ISessionCanvasDefinition, isSessionArchiveConfirmed } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionEditorWorkingSetService } from '../../layout/common/sessionEditorWorkingSet.js';
import { ISessionCanvasRegistryService } from '../common/sessionCanvas.js';
import { IPinnedCanvasService } from '../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';
import { canvasOwnerKey, ICanvas, ICanvasOpenOptions, ICanvasOwner, ICanvasReference } from '../../../../workbench/common/canvasReference.js';
import { openCanvasForUser } from '../../../../workbench/contrib/canvases/common/agentHostCanvasConsent.js';

const emptyCanvases: IObservable<readonly ICanvas[]> = constObservable([]);
const unknownCanvases: IObservable<undefined> = constObservable(undefined);

export class SessionCanvasContextService extends Disposable implements ICanvasContextService {

	declare readonly _serviceBrand: undefined;
	private readonly removedOwner = this._register(new Emitter<ICanvasOwner>());
	readonly onDidRemoveOwner = this.removedOwner.event;
	readonly contexts;
	readonly workingSets: ICanvasWorkingSets;
	private readonly knownOwners = new Map<string, ICanvasOwner>();
	private readonly definitionProviders = new WeakMap<IChat, { readonly session: ISession; readonly onDidChangeDefinitions: Event<void>; readonly provider: ICanvasDefinitionProvider }>();
	/** The chats chat windows show: the canvases of these chats show in those windows. */
	private readonly chatWindowChats: IObservable<readonly URI[]>;

	constructor(
		@ISessionHostService private readonly sessionHostService: ISessionHostService,
		@IFocusedSessionHostService private readonly focusedSessionHostService: IFocusedSessionHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ISessionEditorWorkingSetService editorWorkingSetService: ISessionEditorWorkingSetService,
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
		@IChatService chatService: IChatService,
		@ICustomViewService private readonly customViewService: ICustomViewService,
		@IPinnedCanvasService private readonly pinnedCanvasService: IPinnedCanvasService,
		@IChatWindowService private readonly chatWindowService: IChatWindowService,
	) {
		super();
		this.workingSets = {
			state: editorWorkingSetService.restoreState,
			registerEditorToRetain: input => editorWorkingSetService.registerEditorToRetain(input),
			suppressEditorPartAutoVisibility: () => layoutService.suppressEditorPartAutoVisibility(),
		};
		this.chatWindowChats = derivedOpts<readonly URI[]>({ owner: this, equalsFn: (a, b) => a.length === b.length && a.every((chat, index) => isEqual(chat, b[index])) },
			reader => this.chatWindowService.windows.read(reader).flatMap(window => window.chats.read(reader)));
		// The owner lookup is not observable: re-resolve on session changes, and read each owner's chats below.
		const sessionsChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSessions);
		this.contexts = derivedOpts<readonly ICanvasContext[]>({ owner: this, equalsFn: (a, b) => arrayEquals(a, b, canvasContextEquals) }, reader => {
			chatService.chatModels.read(reader);
			sessionsChanged.read(reader);
			const contexts: ICanvasContext[] = [];
			const add = (session: ISession, chat: IChat, background: boolean) => {
				const owner: ICanvasOwner = { providerId: session.providerId, session: session.resource, chat: chat.resource };
				const key = canvasOwnerKey(owner);
				if (contexts.some(context => canvasOwnerKey(context.owner) === key)) {
					return;
				}
				this.knownOwners.set(key, owner);
				const supportsCanvases = session.capabilities.read(reader).supportsCanvases === true;
				// Open requests are derived from the chat's canvases, so only read them while the session presents canvases.
				const openRequests = supportsCanvases ? chatService.getSession(chat.resource)?.canvasContext?.read(reader)?.openRequests : undefined;
				const canvases = supportsCanvases ? chat.canvases ?? unknownCanvases : emptyCanvases;
				const definitionProvider = supportsCanvases ? this.getDefinitionProvider(session, chat) : undefined;
				contexts.push({ owner, canvases, openRequests, definitionProvider, background });
			};
			const focusedHost = focusedSessionHostService.focusedHost.read(reader);
			const focusedSession = focusedHost.session.read(reader);
			const focusedChat = focusedHost.chat.read(reader);
			if (focusedSession && focusedChat) {
				// A chat window restores and reconciles its canvases without taking focus, as an unfocused one does.
				add(focusedSession, focusedChat, getWindowHost(focusedHost)?.kind === SessionHostKind.ChatWindow);
			}
			// The main window presents the canvases of its chat while another window has focus.
			const mainWindowHost = this.sessionHostService.getHostOfWindow(mainWindow.vscodeWindowId, reader);
			const mainSession = mainWindowHost?.session.read(reader);
			const mainChat = mainWindowHost?.chat.read(reader);
			if (mainSession && mainChat) {
				add(mainSession, mainChat, true);
			}
			// Every chat of every chat window presents its canvases there, whichever chat is active or focused.
			for (const resource of this.chatWindowChats.read(reader)) {
				const owner = this.sessionsManagementService.getSessionForChatResource(resource);
				if (owner) {
					owner.session.chats.read(reader);
					add(owner.session, owner.chat, true);
				}
			}
			return contexts;
		});
		// Canvas membership is only known for observed chats: hold it for every chat a chat window shows, so the canvases of
		// its inactive chats restore after a reload. Re-subscribes only when a chat object itself changes.
		const windowChats = derivedOpts<readonly IChat[]>({ owner: this, equalsFn: (a, b) => a.length === b.length && a.every((chat, index) => chat === b[index]) }, reader => {
			sessionsChanged.read(reader);
			const chats: IChat[] = [];
			for (const resource of this.chatWindowChats.read(reader)) {
				const owner = this.sessionsManagementService.getSessionForChatResource(resource);
				if (owner?.session.capabilities.read(reader).supportsCanvases === true) {
					owner.session.chats.read(reader);
					chats.push(owner.chat);
				}
			}
			return chats;
		});
		this._register(autorun(reader => {
			for (const chat of windowChats.read(reader)) {
				if (chat.observeCanvases) {
					// Released after the next run acquired its holds, so an unchanged chat never drops to zero observers.
					reader.delayedStore.add(chat.observeCanvases());
				}
			}
		}));
		this._register(this.sessionsManagementService.onDidChangeSessions(event => {
			const archived = event.changed.filter(session => isSessionArchiveConfirmed(session));
			for (const session of [...event.removed, ...archived]) {
				this.removeOwners(owner => ownsSession(owner, session));
			}
		}));
		this._register(this.sessionsManagementService.onDidDiscardNewSession(session => {
			this.removeOwners(owner => ownsSession(owner, session));
		}));
		this._register(this.sessionsManagementService.onDidReplaceNewDraftSession(({ from, to }) => {
			if (!isEqual(from.resource, to.resource)) {
				this.removeOwners(owner => ownsSession(owner, from));
			}
		}));
		this._register(this.sessionsManagementService.onDidDeleteChat(({ session, chatResource }) => {
			this.removeOwners(owner => ownsSession(owner, session) && isEqual(owner.chat, chatResource));
		}));
	}

	/**
	 * The owner shows where its chat does, whichever window has focus: in the chat window that shows its chat, else in
	 * the main window while it shows the chat.
	 */
	isOwnerVisible(owner: ICanvasOwner, reader?: IReader): boolean {
		const shown = this.getShowingWindow(owner, reader);
		if (!shown) {
			return false;
		}
		const { windowHost, session } = shown;
		return session.capabilities.read(reader).supportsCanvases === true
			&& (windowHost.kind !== SessionHostKind.MainWindow || (!this.customViewService.activeCustomView.read(reader) && isEqual(windowHost.chat.read(reader)?.resource, owner.chat)));
	}

	getContext(owner: ICanvasOwner, reader?: IReader): ICanvasContext | undefined {
		const shown = this.getShowingWindow(owner, reader);
		if (!shown || shown.session.capabilities.read(reader).supportsCanvases !== true) {
			return this.getPinnedOwnerContext(owner, reader);
		}
		const hostChat = shown.host.chat.read(reader);
		const chat: IChat | undefined = hostChat && isEqual(hostChat.resource, owner.chat)
			? hostChat
			: shown.session.chats.read(reader).find(candidate => isEqual(candidate.resource, owner.chat));
		return { owner, canvases: chat?.canvases ?? constObservable(undefined) };
	}

	/**
	 * The window that shows the session of the owner: the chat window that shows its chat, else the main window while it
	 * shows the session.
	 */
	private getShowingWindow(owner: ICanvasOwner, reader: IReader | undefined): { readonly host: ISessionHost; readonly windowHost: ISessionHost; readonly session: ISession } | undefined {
		const chatHost = this.sessionHostService.getHostOfChat(owner.chat, reader);
		const chatWindowHost = chatHost && getWindowHost(chatHost);
		if (chatHost && chatWindowHost?.kind === SessionHostKind.ChatWindow) {
			const session = chatHost.session.read(reader);
			return session && ownsSession(owner, session) ? { host: chatHost, windowHost: chatWindowHost, session } : undefined;
		}
		// A chat that is not active in its chat window has no host of its own.
		const chatWindow = this.chatWindowService.windows.read(reader).find(window => window.chats.read(reader).some(chat => isEqual(chat, owner.chat)));
		const inactiveChatHost = chatWindow && this.sessionHostService.getHostOfWindow(chatWindow.windowId, reader);
		if (inactiveChatHost?.kind === SessionHostKind.ChatWindow) {
			// The owner's own session, which differs from the window host's when the window mixes sessions.
			const session = this.sessionsManagementService.getSessionForChatResource(owner.chat)?.session;
			return session && ownsSession(owner, session) ? { host: inactiveChatHost, windowHost: inactiveChatHost, session } : undefined;
		}
		const mainWindowHost = getMainWindowHost(this.sessionHostService);
		const session = mainWindowHost.session.read(reader);
		return session && ownsSession(owner, session) ? { host: mainWindowHost, windowHost: mainWindowHost, session } : undefined;
	}

	getTrackedCanvas(reference: ICanvasReference, reader?: IReader): ICanvas | undefined {
		return this.pinnedCanvasService.getTrackedCanvas(reference, reader);
	}

	isCanvasTracked(reference: ICanvasReference, reader?: IReader): boolean {
		return this.pinnedCanvasService.isPinned(reference, reader);
	}

	isPresentedElsewhere(reference: ICanvasReference, reader?: IReader): boolean {
		return this.pinnedCanvasService.isShown(reference, reader);
	}

	/** An owner outside the active session stays resolvable while one of its canvases is pinned. */
	private getPinnedOwnerContext(owner: ICanvasOwner, reader: IReader | undefined): ICanvasContext | undefined {
		const pinned = this.pinnedCanvasService.entries.read(reader).some(entry => isCanvasOwner(entry.identity, owner));
		if (!pinned) {
			return undefined;
		}
		const session = this.sessionsManagementService.getSession(owner.session);
		const chat = session && ownsSession(owner, session)
			? session.chats.read(reader).find(candidate => isEqual(candidate.resource, owner.chat))
			: undefined;
		// Membership of a chat outside the active session is unknown; each pinned canvas is tracked on its own.
		return { owner, canvases: chat?.canvases ?? constObservable(undefined) };
	}

	getFrontendSessionResource(owner: ICanvasOwner, reader?: IReader): URI | undefined {
		const session = this.focusedSessionHostService.focusedHost.read(reader).session.read(reader);
		return session && ownsSession(owner, session) ? session.resource : undefined;
	}

	getEditorGroup(owner: ICanvasOwner, input: CanvasInput, restore: boolean): IEditorGroup | undefined {
		const mainPart = this.editorGroupsService.mainPart;
		// The window that shows the owner's chat, whichever window has focus: a chat window keeps its canvases in its own
		// main part, as the main window does.
		const host = this.sessionHostService.getHostOfChat(owner.chat);
		const windowHost = host && getWindowHost(host);
		const windowId = windowHost?.kind === SessionHostKind.ChatWindow
			? windowHost.windowId.get()
			: this.chatWindowService.windows.get().find(window => window.chats.get().some(chat => isEqual(chat, owner.chat)))?.windowId;
		const part = (windowId !== undefined ? this.chatWindowService.getWindow(windowId)?.mainPart : undefined) ?? mainPart;
		if (part === mainPart && restore) {
			return mainPart.activeGroup;
		}
		if (part === mainPart && this.editorGroupsService.activeGroup.windowId === mainPart.windowId) {
			// The main window is active: its active group is where editors open by default.
			return undefined;
		}
		return part.groups.find(group => group.contains(input)) ?? part.activeGroup;
	}

	/** A chat window shows the canvases of the chats it shows, in any of its groups, whichever of its chats is active. */
	canPresentInGroup(owner: ICanvasOwner, group: IEditorGroup, reader?: IReader): boolean {
		const chats = this.chatWindowService.windows.read(reader).find(window => window.windowId === group.windowId)?.chats.read(reader) ?? [];
		return chats.some(chat => isEqual(chat, owner.chat));
	}

	/** The canvases of a chat a chat window shows are that window's, whichever session the main window shows. */
	presentsOutsideWorkingSets(owner: ICanvasOwner, reader?: IReader): boolean {
		return this.chatWindowChats.read(reader).some(chat => isEqual(chat, owner.chat));
	}

	private getDefinitionProvider(session: ISession, chat: IChat): ICanvasDefinitionProvider {
		const onDidChangeDefinitions = chat.onDidChangeCanvasDefinitions ?? Event.None;
		const cached = this.definitionProviders.get(chat);
		if (cached && cached.session === session && cached.onDidChangeDefinitions === onDidChangeDefinitions) {
			return cached.provider;
		}
		const provider: ICanvasDefinitionProvider = {
			onDidChangeDefinitions,
			listCanvases: () => this.sessionsManagementService.listCanvases(session, chat),
			openCanvas: (canvas: ICanvasDefinition, instanceId: string, options?: ICanvasOpenOptions) => this.sessionsManagementService.openCanvas(session, chat, canvas, instanceId, options),
		};
		this.definitionProviders.set(chat, { session, onDidChangeDefinitions, provider });
		return provider;
	}

	private removeOwners(owns: (owner: ICanvasOwner) => boolean): void {
		for (const [key, owner] of this.knownOwners) {
			if (owns(owner)) {
				this.knownOwners.delete(key);
				this.removedOwner.fire(owner);
			}
		}
	}
}

export class SessionCanvasRegistryService extends Disposable implements ISessionCanvasRegistryService {

	declare readonly _serviceBrand: undefined;
	readonly owner: IObservable<ICanvasOwner | undefined>;
	readonly supportsCanvases: IObservable<boolean>;
	readonly availableCanvases: IObservable<readonly ISessionCanvasDefinition[]>;
	private readonly opener = new CanvasDefinitionOpener();

	constructor(
		@IFocusedSessionHostService private readonly focusedSessionHostService: IFocusedSessionHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ICanvasService private readonly canvasService: ICanvasService,
		@INotificationService private readonly notificationService: INotificationService,
		@IProgressService private readonly progressService: IProgressService,
		@ILogService logService: ILogService,
	) {
		super();
		this.owner = derivedOpts<ICanvasOwner | undefined>({ owner: this, equalsFn: (a, b) => a === b || (!!a && !!b && isCanvasOwner(a, b)) }, reader => {
			const session = focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			const chat = focusedSessionHostService.focusedHost.read(reader).chat.read(reader);
			return session && chat ? { providerId: session.providerId, session: session.resource, chat: chat.resource } : undefined;
		});
		this.supportsCanvases = derived(this, reader => {
			const session = focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			return !!session && !!focusedSessionHostService.focusedHost.read(reader).chat.read(reader)
				&& canvasService.enabled.read(reader)
				&& session.capabilities.read(reader).supportsCanvases === true;
		});
		this.availableCanvases = this._register(new CanvasDefinitionStore(reader => {
			const session = focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			const chat = focusedSessionHostService.focusedHost.read(reader).chat.read(reader);
			if (!session || !chat || !this.supportsCanvases.read(reader)) {
				return undefined;
			}
			if (chat.onDidChangeCanvasDefinitions) {
				observableSignalFromEvent(reader.store, chat.onDidChangeCanvasDefinitions).read(reader);
			}
			return {
				owner: { providerId: session.providerId, session: session.resource, chat: chat.resource },
				listCanvases: () => sessionsManagementService.listCanvases(session, chat),
			};
		}, '[SessionCanvasRegistryService]', logService)).definitions;
	}

	async openCanvas(canvas: ISessionCanvasDefinition): Promise<void> {
		const session = this.focusedSessionHostService.focusedHost.get().session.get();
		if (!session || !this.canvasService.enabled.get() || session.capabilities.get().supportsCanvases !== true) {
			return;
		}
		const chat = this.focusedSessionHostService.focusedHost.get().chat.get();
		if (!chat) {
			return;
		}
		await openCanvasForUser(this.progressService, this.notificationService, canvas.displayName || canvas.canvasId, async options => {
			// A retry runs later, when the session may no longer present canvases.
			if (this.canvasService.enabled.get() && session.capabilities.get().supportsCanvases === true) {
				await this.openCanvasIn(session, chat, canvas, options);
			}
		});
	}

	private openCanvasIn(session: ISession, chat: IChat, canvas: ISessionCanvasDefinition, options?: ICanvasOpenOptions): Promise<void> {
		const owner: ICanvasOwner = { providerId: session.providerId, session: session.resource, chat: chat.resource };
		return this.opener.open(owner, canvas, chat.canvases?.get() ?? [], instanceId => this.sessionsManagementService.openCanvas(session, chat, canvas, instanceId, options));
	}
}

function ownsSession(owner: ICanvasOwner, session: ISession): boolean {
	return owner.providerId === session.providerId && isEqual(owner.session, session.resource);
}

function canvasContextEquals(a: ICanvasContext, b: ICanvasContext): boolean {
	return isCanvasOwner(a.owner, b.owner)
		&& a.canvases === b.canvases
		&& a.openRequests === b.openRequests
		&& a.definitionProvider === b.definitionProvider
		&& a.closeCanvas === b.closeCanvas
		&& a.background === b.background;
}
