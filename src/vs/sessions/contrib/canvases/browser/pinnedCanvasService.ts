/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../base/browser/ui/aria/aria.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, IReference, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, ITransaction, observableFromEvent, observableSignalFromEvent, observableValue, subtransaction, transaction } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { CanvasesEnabledSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { getCanvasInputResource } from '../../../../workbench/contrib/canvases/common/canvas.js';
import { CanvasExtensionConsentDeniedError, CanvasOpenFailedError, notifyCanvasOpenFailure } from '../../../../workbench/contrib/canvases/common/agentHostCanvasConsent.js';
import { IChatEntitlementService } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsNavigationService } from '../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { getChatCapabilities, IChat, isActiveSessionStatus, ISession, ISessionCanvasDefinition } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CanvasesPinnedToSidebarContext, IClosePinnedCanvasOptions, IPinnedCanvas, IPinnedCanvasIdentity, IPinnedCanvasService, isPinnedCanvasOwnedBy, MAX_PINNED_CANVASES, PINNED_CANVAS_PAGE_ID, PinnedCanvasState, PinnedCanvasTarget } from '../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';
import { getCanvasReferenceKey, ICanvas, ICanvasOpenOptions, ICanvasReference } from '../../../../workbench/common/canvasReference.js';

const PINNED_CANVASES_STORAGE_KEY = 'sessions.pinnedCanvases';

interface IStoredPinnedCanvas {
	readonly providerId: string;
	readonly session: string;
	readonly chat: string;
	readonly extensionId: string;
	readonly canvasId: string;
	readonly instanceId: string;
	readonly title: string;
}

interface IStoredPinnedCanvases {
	readonly version: 1;
	readonly pins: readonly IStoredPinnedCanvas[];
	readonly selected?: string;
}

function getPinnedCanvasId(identity: IPinnedCanvasIdentity): string {
	return JSON.stringify([identity.providerId, identity.session.toString(), identity.chat.toString(), identity.extensionId, identity.canvasId, identity.instanceId]);
}

function isPinnedCanvas(target: PinnedCanvasTarget): target is IPinnedCanvas {
	return hasKey(target, { identity: true });
}

/**
 * How long a pin waits for its chat to publish a canvas that the chat reports reopened. The chat
 * can publish it after answering, or not at all when a close superseded the open.
 */
const REOPEN_PUBLICATION_TIMEOUT_MS = 10_000;

/**
 * A pin's request to its chat to open its canvas again, made through one session object. Each
 * request is a distinct object, so an answer to a superseded or abandoned request is ignored.
 */
interface IPinnedCanvasReopen {
	readonly session: ISession;
}

/** An open of a canvas lifetime its chat restores, which a reconnecting pin makes once. */
interface IRestoringCanvasOpen {
	readonly session: ISession;
	readonly resource: URI;
	pending: boolean;
}

class PinnedCanvas extends Disposable implements IPinnedCanvas {

	readonly id: string;
	private readonly boundResource = observableValue<URI | undefined>(this, undefined);
	private readonly liveCanvas = observableValue<IObservable<ICanvas | undefined> | undefined>(this, undefined);
	private readonly liveReference = this._register(new MutableDisposable<IReference<IObservable<ICanvas | undefined>>>());
	/** Whether the known membership of the owning chat lacks this canvas. */
	private readonly missing = observableValue(this, false);
	private readonly _reconnecting = observableValue(this, false);
	readonly reconnecting: IObservable<boolean> = this._reconnecting;
	/** Reopening the canvas through its chat while reconnecting, because its chat no longer had it. */
	private readonly _reopen = observableValue<IPinnedCanvasReopen | undefined>(this, undefined);
	private readonly reopenPublicationTimeout = this._register(new MutableDisposable());
	/** The chat membership observed while reconnecting, so the canvas is found again without showing its chat. */
	private readonly membershipReference = this._register(new MutableDisposable<IReference<IObservable<readonly ICanvas[] | undefined>>>());
	private membershipSession: ISession | undefined;
	readonly lastTitle;
	readonly reference: IObservable<ICanvasReference | undefined>;
	readonly canvas: IObservable<ICanvas | undefined>;
	readonly title: IObservable<string>;
	readonly state: IObservable<PinnedCanvasState>;

	constructor(
		readonly identity: IPinnedCanvasIdentity,
		title: string,
		readonly chatTitle: IObservable<string | undefined>,
	) {
		super();
		this.id = getPinnedCanvasId(identity);
		this.lastTitle = observableValue(this, title);
		this.reference = derived(this, reader => {
			const canvas = this.boundResource.read(reader);
			return canvas && { providerId: identity.providerId, session: identity.session, chat: identity.chat, canvas };
		});
		this.canvas = derived(this, reader => this.boundResource.read(reader) ? this.liveCanvas.read(reader)?.read(reader) : undefined);
		this.title = derived(this, reader => {
			const canvas = this.canvas.read(reader);
			return canvas?.instanceId !== undefined ? canvas.title : this.lastTitle.read(reader);
		});
		this.state = derived(this, reader => {
			if (!this.boundResource.read(reader)) {
				return this.missing.read(reader) ? PinnedCanvasState.Unavailable : PinnedCanvasState.Pending;
			}
			const canvas = this.canvas.read(reader);
			return canvas?.instanceId !== undefined && canvas.source !== undefined ? PinnedCanvasState.Live : PinnedCanvasState.Pending;
		});
	}

	/** The session object the live observation was made through; a provider can replace it. */
	private boundSession: ISession | undefined;
	/** The last live canvas resource, kept while the observation is suspended so it can resume. */
	private lastResource: URI | undefined;
	/** The canvas lifetime this pin was bound to last, kept after its chat drops the canvas. */
	private lastBound: URI | undefined;
	/** The session object that last listed this pin's chat, so the chat leaving that list is a deletion. */
	private listedBy: ISession | undefined;
	/** The chat membership the bound canvas was last observed again for, after its observation failed. */
	private observedAgainFor: readonly ICanvas[] | undefined;
	/** The session and canvas lifetime this reconnect opened while its chat restored the canvas. */
	private readonly openedWhileRestoring = observableValue<IRestoringCanvasOpen | undefined>(this, undefined);

	get boundCanvas(): URI | undefined {
		return this.boundResource.read(undefined);
	}

	/**
	 * The canvas lifetime this pin was bound to last. A chat can drop a canvas before closing it
	 * completes, which unbinds the pin, so a completed close is matched against this instead.
	 */
	get lastBoundCanvas(): URI | undefined {
		return this.lastBound;
	}

	isBoundTo(session: ISession): boolean {
		return this.boundSession === session;
	}

	markListedBy(session: ISession): void {
		this.listedBy = session;
	}

	wasListedBy(session: ISession): boolean {
		return this.listedBy === session;
	}

	/** The canvas to resume observing through a replaced or returning session. */
	get resumableCanvas(): URI | undefined {
		return this.lastResource;
	}

	bind(session: ISession, resource: URI, live: IReference<IObservable<ICanvas | undefined>> | undefined, tx: ITransaction | undefined): void {
		this.boundSession = session;
		this.lastResource = resource;
		this.lastBound = resource;
		this.liveReference.value = live;
		// A pin shown while it binds another canvas lifetime must never present the new canvas under the old reference.
		subtransaction(tx, tx => {
			this.liveCanvas.set(live?.object, tx);
			this.boundResource.set(resource, tx);
			this.missing.set(false, tx);
		});
	}

	/** Drops the live observation, which lets its session be released, but remembers the canvas to resume it. */
	suspend(tx: ITransaction | undefined): void {
		this.boundSession = undefined;
		this.liveReference.clear();
		this.liveCanvas.set(undefined, tx);
		this.boundResource.set(undefined, tx);
		this.missing.set(false, tx);
	}

	/** Forgets the live canvas, which its chat no longer lists when `missing`. */
	unbind(missing: boolean, tx: ITransaction | undefined): void {
		this.suspend(tx);
		this.lastResource = undefined;
		this.missing.set(missing, tx);
	}

	setPresent(tx: ITransaction | undefined): void {
		this.missing.set(false, tx);
	}

	/** Asks to find the live canvas again through its chat's membership, without showing the chat. */
	requestReconnect(tx: ITransaction | undefined): void {
		// Observable, so that asking again while reconnecting opens a restoring canvas again, unless that open is still pending.
		if (!this.openedWhileRestoring.get()?.pending) {
			this.openedWhileRestoring.set(undefined, tx);
		}
		this._reconnecting.set(true, tx);
	}

	/**
	 * Records that this reconnect opens the canvas lifetime `resource` through `session` while its chat restores it.
	 * Returns `undefined` when it already did, so a lifetime is opened once per reconnect and session.
	 */
	claimOpenWhileRestoring(session: ISession, resource: URI, reader: IReader): IRestoringCanvasOpen | undefined {
		const opened = this.openedWhileRestoring.read(reader);
		if (opened?.session === session && isEqual(opened.resource, resource)) {
			return undefined;
		}
		const open: IRestoringCanvasOpen = { session, resource, pending: true };
		this.openedWhileRestoring.set(open, undefined);
		return open;
	}

	/**
	 * The membership of the pin's chat observed for reconnecting, acquired through `observe`
	 * for `session` on first use. Ends reconnecting when the provider cannot observe it.
	 */
	observeMembership(session: ISession, observe: () => IReference<IObservable<readonly ICanvas[] | undefined>> | undefined): IObservable<readonly ICanvas[] | undefined> | undefined {
		if (this.membershipSession !== session || !this.membershipReference.value) {
			this.membershipSession = session;
			this.membershipReference.value = observe();
			if (!this.membershipReference.value) {
				this.endReconnect(undefined);
			}
		}
		return this.membershipReference.value?.object;
	}

	/** Drops the observed membership, keeping the request until the session returns. */
	releaseMembership(): void {
		this.membershipSession = undefined;
		this.membershipReference.clear();
	}

	/**
	 * Whether to observe the bound canvas again after its observation failed, which happens at most once for each
	 * `membership` of its chat that lists it, so a canvas that keeps failing is not observed again in a loop.
	 */
	shouldObserveAgain(membership: readonly ICanvas[]): boolean {
		if (this.observedAgainFor === membership) {
			return false;
		}
		this.observedAgainFor = membership;
		return true;
	}

	endReconnect(tx: ITransaction | undefined): void {
		this.releaseMembership();
		this.cancelReopen(tx);
		this._reconnecting.set(false, tx);
	}

	/** Starts reopening the canvas through its chat in `session`, whose membership lacks it. */
	startReopen(session: ISession, tx: ITransaction | undefined): IPinnedCanvasReopen {
		const reopen: IPinnedCanvasReopen = { session };
		this.reopenPublicationTimeout.clear();
		this._reopen.set(reopen, tx);
		this.missing.set(false, tx);
		return reopen;
	}

	/** Abandons reopening, ignoring a late answer, but keeps a reconnect request so the pin reopens its canvas once its session returns. */
	cancelReopen(tx: ITransaction | undefined): void {
		this.reopenPublicationTimeout.clear();
		this._reopen.set(undefined, tx);
	}

	/** Abandons a request made through a session object other than `session`, which replaced it, so the pin asks again through `session`. */
	cancelReopenUnlessThrough(session: ISession): void {
		const reopen = this._reopen.get();
		if (reopen && reopen.session !== session) {
			this.cancelReopen(undefined);
		}
	}

	/**
	 * Records that the chat opened the canvas, and waits a bounded time for the chat to publish it.
	 * The wait ends regardless of the chat's membership, which may never settle.
	 */
	completeReopen(reopen: IPinnedCanvasReopen): void {
		if (this._store.isDisposed || this._reopen.get() !== reopen) {
			return;
		}
		this.reopenPublicationTimeout.value = disposableTimeout(() => {
			if (this._reopen.get() === reopen) {
				this.giveUpReopen();
			}
		}, REOPEN_PUBLICATION_TIMEOUT_MS);
	}

	/** Marks the canvas unavailable when its chat could not open it. Returns `false` when the request was superseded or abandoned. */
	failReopen(reopen: IPinnedCanvasReopen): boolean {
		if (this._store.isDisposed || this._reopen.get() !== reopen) {
			return false;
		}
		this.giveUpReopen();
		return true;
	}

	/** Whether a request to reopen the canvas through `session` is in flight, or its chat may still publish the canvas. */
	isReopening(session: ISession, reader: IReader): boolean {
		return this._reopen.read(reader)?.session === session;
	}

	/** Marks the canvas unavailable and ends reconnecting, so showing the pin again asks its chat again. */
	private giveUpReopen(): void {
		transaction(tx => {
			this.unbind(true, tx);
			this.endReconnect(tx);
		});
	}
}

export class PinnedCanvasService extends Disposable implements IPinnedCanvasService {

	declare readonly _serviceBrand: undefined;

	readonly enabled: IObservable<boolean>;
	readonly entries: IObservable<readonly IPinnedCanvas[]>;
	readonly selected: IObservable<IPinnedCanvas | undefined>;

	private readonly pins = observableValue<readonly PinnedCanvas[]>(this, []);
	private readonly selectedId = observableValue<string | undefined>(this, undefined);
	private readonly sessionsChanged: IObservable<void>;
	/** The pins whose canvas is being closed from the sidebar, which marks their chat done. */
	private readonly closingAsDonePinIds = new Set<string>();
	/** Hidden sessions observed as archived or archive-pending, so a rejected or undone archive lists them once unpinned. */
	private readonly archivedOrPendingHiddenSessions = new Set<string>();

	constructor(
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ISessionsNavigationService private readonly sessionsNavigationService: ISessionsNavigationService,
		@ISessionsListModelService private readonly sessionsListModelService: ISessionsListModelService,
		@ICustomViewService private readonly customViewService: ICustomViewService,
		@IStorageService private readonly storageService: IStorageService,
		@INotificationService private readonly notificationService: INotificationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IChatEntitlementService entitlementService: IChatEntitlementService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this.enabled = observableFromEvent(this, Event.any(
			entitlementService.onDidChangeSentiment,
			Event.filter(configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(CanvasesEnabledSettingId)),
		), () => !entitlementService.sentiment.hidden && configurationService.getValue<boolean>(CanvasesEnabledSettingId) === true);
		this.entries = derived(this, reader => this.enabled.read(reader) ? this.pins.read(reader) : []);
		this.selected = derived(this, reader => {
			const id = this.selectedId.read(reader);
			return id === undefined ? undefined : this.entries.read(reader).find(entry => entry.id === id);
		});
		this.sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSessions);

		this.load();
		this._register(toDisposable(() => {
			for (const pin of this.pins.get()) {
				pin.dispose();
			}
		}));

		// A chat can be archived, or deleted from another window, without a catalog event, so the
		// owners' state itself is watched. This also removes restored pins whose owners went away.
		this._register(autorun(reader => {
			this.sessionsChanged.read(reader);
			const gone = this.pins.read(reader).filter(pin => this.isOwnerGone(pin, reader));
			for (const pin of gone) {
				this.removePin(pin, true);
			}
		}));

		// Reconcile hidden sessions whose pending archive is rejected or whose confirmed archive is undone after their
		// last pin is removed, so they do not stay out of the Sessions list with no pin. Confirmed archived sessions stay hidden.
		this._register(autorun(reader => {
			this.sessionsChanged.read(reader);
			const pins = this.pins.read(reader);
			const toShow: ISession[] = [];
			for (const session of this.sessionsManagementService.getSessions()) {
				if (session.isAutomation?.read(reader) || this.sessionsListModelService.isSessionListed(session, reader)) {
					this.archivedOrPendingHiddenSessions.delete(session.sessionId);
					continue;
				}
				const archivedOrPending = session.isArchived.read(reader) || session.archivePending?.read(reader) === true;
				if (archivedOrPending) {
					this.archivedOrPendingHiddenSessions.add(session.sessionId);
				} else if (this.archivedOrPendingHiddenSessions.delete(session.sessionId) && !pins.some(pin => isPinnedCanvasOwnedBy(pin.identity, session))) {
					toShow.push(session);
				}
			}
			if (toShow.length > 0) {
				this.sessionsListModelService.showCanvasSessions(toShow);
			}
		}));

		// Bind each pin to its live canvas, rebinding by instance ID when its chat republishes it.
		this._register(autorun(reader => {
			const enabled = this.enabled.read(reader);
			this.sessionsChanged.read(reader);
			for (const pin of this.pins.read(reader)) {
				if (enabled) {
					this.reconcile(pin, reader);
				} else {
					// Keep a reconnect request for when canvases are enabled again, but hold no subscription meanwhile.
					if (pin.boundCanvas) {
						pin.suspend(undefined);
					}
					pin.releaseMembership();
					pin.cancelReopen(undefined);
				}
			}
		}));

		const pinnedResources = CanvasesPinnedToSidebarContext.bindTo(contextKeyService);
		this._register(autorun(reader => {
			pinnedResources.set(this.entries.read(reader).flatMap(entry => {
				const reference = entry.reference.read(reader);
				return reference ? [getCanvasInputResource(reference).toString()] : [];
			}));
		}));

		// Remember live titles so a pin that has not reconnected yet keeps its name.
		this._register(autorun(reader => {
			let changed = false;
			for (const pin of this.pins.read(reader)) {
				const canvas = pin.canvas.read(reader);
				if (canvas?.instanceId !== undefined && canvas.title !== pin.lastTitle.read(undefined)) {
					pin.lastTitle.set(canvas.title, undefined);
					changed = true;
				}
			}
			if (changed) {
				this.save();
			}
		}));

		const announcedStates = new Map<string, PinnedCanvasState>();
		this._register(autorun(reader => {
			const ids = new Set<string>();
			for (const entry of this.entries.read(reader)) {
				ids.add(entry.id);
				const state = entry.state.read(reader);
				const previous = announcedStates.get(entry.id);
				announcedStates.set(entry.id, state);
				if (previous !== undefined && previous !== state && state === PinnedCanvasState.Unavailable) {
					status(localize('pinnedCanvas.unavailableStatus', "Canvas {0} is no longer available.", entry.title.read(undefined)));
				}
			}
			for (const id of [...announcedStates.keys()]) {
				if (!ids.has(id)) {
					announcedStates.delete(id);
				}
			}
		}));

		// The canvas page shows the pin its opening names, which Back and Forward pass back,
		// and closes when that pin goes away.
		this._register(autorun(reader => {
			const open = this.customViewService.activeCustomViewOpen.read(reader);
			if (open?.descriptor.id !== PINNED_CANVAS_PAGE_ID) {
				return;
			}
			const pinId = open.state ?? this.selectedId.read(reader);
			const pin = this.entries.read(reader).find(candidate => candidate.id === pinId);
			if (!pin) {
				this.customViewService.hideCustomView();
				return;
			}
			if (this.selectedId.read(undefined) !== pin.id) {
				this.selectedId.set(pin.id, undefined);
				this.save();
			}
		}));

		// A provider reports a session removed only once it is gone. One that hides its sessions, for
		// example while it reconnects, reports no removal, so their pins wait for them to return.
		this._register(sessionsManagementService.onDidChangeSessions(event => {
			for (const session of event.removed) {
				// A replaced session object is reported removed while a session with its resource remains.
				if (!this.sessionsManagementService.getSession(session.resource)) {
					this.removeWhere(identity => isPinnedCanvasOwnedBy(identity, session), false);
				}
			}
		}));
		// A pending archive, which its host may still reject, removes its pins once confirmed, see isOwnerGone.
		this._register(sessionsManagementService.onDidArchiveSession(session => {
			if (!session.archivePending?.get()) {
				this.removeWhere(identity => isPinnedCanvasOwnedBy(identity, session), false);
			}
		}));
		this._register(sessionsManagementService.onDidUnarchiveSession(session => {
			this.archivedOrPendingHiddenSessions.delete(session.sessionId);
			if (!session.isArchived.get() && !session.archivePending?.get()
				&& (!this.enabled.get() || !this.sessionsListModelService.isSessionListed(session))
				&& !this.pins.get().some(pin => isPinnedCanvasOwnedBy(pin.identity, session))) {
				this.sessionsListModelService.showCanvasSessions([session]);
			}
		}));
		this._register(sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			if (this.archivedOrPendingHiddenSessions.delete(from.sessionId)) {
				this.archivedOrPendingHiddenSessions.add(to.sessionId);
			}
		}));
		this._register(sessionsManagementService.onDidDeleteSession(session => {
			this.archivedOrPendingHiddenSessions.delete(session.sessionId);
			this.removeWhere(identity => isPinnedCanvasOwnedBy(identity, session), false);
		}));
		this._register(sessionsManagementService.onDidDeleteChat(({ session, chatResource }) => this.removeWhere(identity => isPinnedCanvasOwnedBy(identity, session) && isEqual(identity.chat, chatResource), true)));
		this._register(sessionsManagementService.onDidCloseCanvas(({ session, chatResource, canvasResource }) => {
			for (const pin of this.pins.get()) {
				if (isPinnedCanvasOwnedBy(pin.identity, session) && isEqual(pin.identity.chat, chatResource) && isEqual(pin.lastBoundCanvas, canvasResource)) {
					// A canvas closed from the sidebar marks its chat done first, which decides whether its session is listed.
					this.removePin(pin, !this.closingAsDonePinIds.has(pin.id));
				}
			}
		}));
	}

	getEntry(target: PinnedCanvasTarget, reader?: IReader): IPinnedCanvas | undefined {
		const entries = this.entries.read(reader);
		if (isPinnedCanvas(target)) {
			return entries.find(entry => entry.id === target.id);
		}
		const key = getCanvasReferenceKey(target);
		return entries.find(entry => {
			const reference = entry.reference.read(reader);
			return !!reference && getCanvasReferenceKey(reference) === key;
		});
	}

	isPinned(reference: ICanvasReference, reader?: IReader): boolean {
		return this.getEntry(reference, reader) !== undefined;
	}

	isShown(reference: ICanvasReference, reader?: IReader): boolean {
		if (this.customViewService.activeCustomView.read(reader)?.id !== PINNED_CANVAS_PAGE_ID) {
			return false;
		}
		const shown = this.selected.read(reader)?.reference.read(reader);
		return !!shown && getCanvasReferenceKey(shown) === getCanvasReferenceKey(reference);
	}

	/** Whether the canvas page shows `pin`, bound or not. */
	private isPinShown(pin: PinnedCanvas, reader: IReader): boolean {
		return this.customViewService.activeCustomView.read(reader)?.id === PINNED_CANVAS_PAGE_ID && this.selectedId.read(reader) === pin.id;
	}

	getTrackedCanvas(reference: ICanvasReference, reader?: IReader): ICanvas | undefined {
		return this.getEntry(reference, reader)?.canvas.read(reader);
	}

	pin(reference: ICanvasReference): boolean {
		if (!this.enabled.get()) {
			return false;
		}
		if (this.isPinned(reference)) {
			return true;
		}
		const session = this.sessionsManagementService.getSession(reference.session);
		const chat = session?.chats.get().find(candidate => isEqual(candidate.resource, reference.chat));
		const canvas = chat?.canvases?.get()?.find(candidate => isEqual(candidate.resource, reference.canvas));
		if (!session || !chat || canvas?.instanceId === undefined) {
			this.notificationService.info(localize('pinnedCanvas.notReady', "This canvas can be added to the sidebar once it has finished opening."));
			return false;
		}
		const identity: IPinnedCanvasIdentity = {
			providerId: reference.providerId,
			session: reference.session,
			chat: reference.chat,
			extensionId: canvas.extensionId ?? '',
			canvasId: canvas.canvasId ?? '',
			instanceId: canvas.instanceId,
		};
		const id = getPinnedCanvasId(identity);
		const existing = this.pins.get().find(pin => pin.id === id);
		if (existing) {
			// Reconnect a pin that was restored before its chat republished the canvas.
			existing.bind(session, reference.canvas, this.sessionsManagementService.observeCanvas(session, chat.resource, reference.canvas), undefined);
			return true;
		}
		if (this.pins.get().length >= MAX_PINNED_CANVASES) {
			this.notificationService.info(localize('pinnedCanvas.limit', "You can add up to {0} canvases to the sidebar. Remove one from the sidebar to add another.", MAX_PINNED_CANVASES));
			return false;
		}
		const pin = this.createPin(identity, canvas.title);
		pin.bind(session, reference.canvas, this.sessionsManagementService.observeCanvas(session, chat.resource, reference.canvas), undefined);
		this.pins.set([...this.pins.get(), pin], undefined);
		this.save();
		status(localize('pinnedCanvas.added', "Added canvas {0} to the sidebar.", canvas.title));
		return true;
	}

	unpin(target: PinnedCanvasTarget): void {
		const id = isPinnedCanvas(target) ? target.id : this.getEntry(target)?.id;
		const pin = this.pins.get().find(candidate => candidate.id === id);
		if (pin) {
			this.removePin(pin, true);
		}
	}

	/** Removes `pin`, and when `listSession`, lists its session in the Sessions list once none of its canvases is pinned. */
	private removePin(pin: PinnedCanvas, listSession: boolean): void {
		transaction(tx => {
			this.pins.set(this.pins.get().filter(candidate => candidate !== pin), tx);
			if (this.selectedId.get() === pin.id) {
				this.selectedId.set(undefined, tx);
			}
		});
		pin.dispose();
		this.save();
		status(localize('pinnedCanvas.removed', "Removed canvas {0} from the sidebar.", pin.title.get()));
		if (listSession) {
			this.listUnpinnedSession(pin.identity);
		}
	}

	/**
	 * Lists the session that owns a pin in the Sessions list, which leaves out a session started from the Canvases
	 * section while its canvas is pinned, once none of its canvases is pinned. A session that is done stays left out.
	 */
	private listUnpinnedSession(identity: IPinnedCanvasIdentity): void {
		const session = this.sessionsManagementService.getSession(identity.session);
		if (!session || !isPinnedCanvasOwnedBy(identity, session) || this.pins.get().some(pin => isPinnedCanvasOwnedBy(pin.identity, session))) {
			return;
		}
		if (session.isArchived.get() || session.archivePending?.get()) {
			this.archivedOrPendingHiddenSessions.add(session.sessionId);
			return;
		}
		this.sessionsListModelService.showCanvasSessions([session]);
	}

	async show(target: PinnedCanvasTarget): Promise<void> {
		const pin = this.getPin(target);
		if (!pin) {
			return;
		}
		transaction(tx => {
			this.selectedId.set(pin.id, tx);
			this.reconnectPin(pin, tx);
		});
		this.save();
		this.customViewService.showCustomView(PINNED_CANVAS_PAGE_ID, { state: pin.id });
	}

	reconnect(target: PinnedCanvasTarget): void {
		const pin = this.getPin(target);
		if (pin) {
			this.reconnectPin(pin, undefined);
		}
	}

	private reconnectPin(pin: PinnedCanvas, tx: ITransaction | undefined): void {
		if (pin.state.get() !== PinnedCanvasState.Live) {
			pin.requestReconnect(tx);
		}
	}

	private getPin(target: PinnedCanvasTarget): PinnedCanvas | undefined {
		const id = this.getEntry(target)?.id;
		return id === undefined ? undefined : this.pins.get().find(pin => pin.id === id);
	}

	async goToChat(target: PinnedCanvasTarget): Promise<void> {
		const entry = this.getEntry(target);
		if (!entry) {
			return;
		}
		const session = this.sessionsManagementService.getSession(entry.identity.session);
		if (!session || !session.chats.get().some(chat => isEqual(chat.resource, entry.identity.chat))) {
			this.notificationService.info(localize('pinnedCanvas.chatUnavailable', "The chat that owns canvas {0} is not available.", entry.title.get()));
			return;
		}
		await this.sessionsService.openChat(session, entry.identity.chat);
	}

	async closeCanvas(target: PinnedCanvasTarget, options?: IClosePinnedCanvasOptions): Promise<void> {
		const entry = this.getEntry(target);
		const reference = entry?.reference.get();
		const canvas = entry?.canvas.get();
		const session = reference && this.sessionsManagementService.getSession(reference.session);
		const chat = session?.chats.get().find(candidate => isEqual(candidate.resource, reference?.chat));
		if (!entry || !session || !chat || !canvas) {
			return;
		}
		if (options?.markChatDone) {
			// Marking the chat done decides whether its session is listed again once the close removes the pin.
			this.closingAsDonePinIds.add(entry.id);
		}
		try {
			// A completed close reports the canvas closed, which removes the pin unless it has moved on to another canvas meanwhile.
			await this.sessionsManagementService.closeCanvas(session, chat, canvas);
		} catch (error) {
			this.notificationService.error(localize('pinnedCanvas.closeFailed', "Could not close canvas {0}: {1}", entry.title.get(), toErrorMessage(error)));
			return;
		} finally {
			this.closingAsDonePinIds.delete(entry.id);
		}
		if (options?.markChatDone) {
			// The pin stays when it moved on to a canvas its chat reopened meanwhile, and that chat is not done.
			const pin = this.pins.get().find(candidate => candidate.id === entry.id);
			if (pin && !isEqual(pin.lastBoundCanvas, canvas.resource)) {
				return;
			}
			const currentSession = this.sessionsManagementService.getSession(entry.identity.session);
			const currentChat = currentSession?.chats.get().find(candidate => isEqual(candidate.resource, entry.identity.chat));
			if (currentSession && currentChat) {
				await this.markChatDone(currentSession, currentChat);
			}
			this.listUnpinnedSession(entry.identity);
		}
	}

	private async markChatDone(session: ISession, chat: IChat): Promise<void> {
		try {
			if (isEqual(chat.resource, session.mainChat.get().resource)) {
				// Marking a session done stops all of its chats, and closing a canvas must not stop work that is still running.
				const running = isActiveSessionStatus(session.status.get()) || session.chats.get().some(candidate => isActiveSessionStatus(candidate.status.get()));
				if (!session.isArchived.get() && !running) {
					await this.sessionsManagementService.archiveSession(session);
				}
			} else if (!chat.isArchived.get() && !isActiveSessionStatus(chat.status.get()) && getChatCapabilities(chat, session, undefined).canArchive) {
				await this.sessionsManagementService.archiveChat(session, chat);
				await this.sessionsNavigationService.closeArchivedChat(session, chat);
			}
		} catch (error) {
			this.notificationService.error(localize('pinnedCanvas.markChatDoneFailed', "Closed the canvas, but could not mark chat {0} as done: {1}", chat.title.get(), toErrorMessage(error)));
		}
	}

	private reconcile(pin: PinnedCanvas, reader: IReader): void {
		const session = this.sessionsManagementService.getSession(pin.identity.session);
		const chat = session?.chats.read(reader).find(candidate => isEqual(candidate.resource, pin.identity.chat));
		if (!session || !chat) {
			// The observations would outlive their provider, so drop them until the session returns.
			if (pin.boundCanvas) {
				pin.suspend(undefined);
			}
			pin.releaseMembership();
			pin.cancelReopen(undefined);
			return;
		}
		pin.cancelReopenUnlessThrough(session);
		const resumable = pin.resumableCanvas;
		if (!pin.isBoundTo(session) && resumable) {
			pin.bind(session, resumable, this.sessionsManagementService.observeCanvas(session, chat.resource, resumable), undefined);
		}
		// A chat publishes its canvases only while it is shown; a reconnecting pin observes them directly.
		let membership = chat.canvases?.read(reader);
		if (membership !== undefined) {
			pin.releaseMembership();
		} else if (pin.reconnecting.read(reader)) {
			membership = pin.observeMembership(session, () => this.sessionsManagementService.observeChatCanvases(session, chat.resource))?.read(reader);
		}
		if (membership === undefined) {
			return;
		}
		const { instanceId, extensionId, canvasId } = pin.identity;
		let bound = pin.boundCanvas;
		if (!bound || !membership.some(canvas => isEqual(canvas.resource, bound))) {
			const match = membership.find(canvas => canvas.instanceId === instanceId
				&& (!canvas.extensionId || !extensionId || canvas.extensionId === extensionId)
				&& (!canvas.canvasId || !canvasId || canvas.canvasId === canvasId));
			if (match) {
				pin.bind(session, match.resource, this.sessionsManagementService.observeCanvas(session, chat.resource, match.resource), undefined);
				bound = match.resource;
			}
		}
		if (bound && membership.some(canvas => isEqual(canvas.resource, bound))) {
			const canvas = pin.canvas.read(reader);
			// The canvas could not be observed while its chat no longer had it, for example while its session was released; observe it again now that it does.
			if (!canvas && pin.shouldObserveAgain(membership)) {
				pin.bind(session, bound, this.sessionsManagementService.observeCanvas(session, chat.resource, bound), undefined);
				return;
			}
			// A chat lists a canvas it restores before the canvas has a source. A shown pin keeps observing its chat, which lets the chat restore it.
			const restoring = canvas?.source === undefined && this.isPinShown(pin, reader);
			// The restore waits while the canvas's extension start is held behind consent that only a turn or an open asks for, so the pin opens it.
			// A reopen of the canvas while its chat lacked it already did.
			if (restoring && canvas?.instanceId !== undefined && canvasId && extensionId && pin.reconnecting.read(reader) && !pin.isReopening(session, reader)) {
				const open = pin.claimOpenWhileRestoring(session, bound, reader);
				if (open) {
					this.openRestoringCanvas(pin, open, chat, { canvasId, extensionId });
				}
			}
			transaction(tx => {
				pin.setPresent(tx);
				if (!restoring) {
					pin.endReconnect(tx);
				}
			});
			return;
		}
		// A canvas whose state has not loaded yet may be this pin's.
		if (membership.some(canvas => canvas.instanceId === undefined)) {
			return;
		}
		if (pin.reconnecting.read(reader)) {
			if (pin.isReopening(session, reader)) {
				return;
			}
			// A chat can lose a canvas it had open, for example when a lazily activated provider stays dormant after a restart, so a pin that is shown opens it again.
			if (canvasId && extensionId) {
				this.reopenCanvas(pin, session, chat, { canvasId, extensionId });
				return;
			}
		}
		transaction(tx => {
			pin.unbind(true, tx);
			pin.endReconnect(tx);
		});
	}

	private reopenCanvas(pin: PinnedCanvas, session: ISession, chat: IChat, type: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>): void {
		const reopen = pin.startReopen(session, undefined);
		this.sessionsManagementService.openCanvas(session, chat, type, pin.identity.instanceId).then(
			() => pin.completeReopen(reopen),
			error => {
				if (!pin.failReopen(reopen)) {
					return;
				}
				if (error instanceof CanvasExtensionConsentDeniedError || error instanceof CanvasOpenFailedError) {
					notifyCanvasOpenFailure(this.notificationService, error, pin.title.get(), options => this.retryReopen(pin, type, options));
				} else {
					this.notificationService.error(localize('pinnedCanvas.reopenFailed', "Could not reopen canvas {0}: {1}", pin.title.get(), toErrorMessage(error)));
				}
			});
	}

	/**
	 * Opens a canvas its chat is restoring, which shows any consent request its extension's start waits for, and waits
	 * for the restore. The chat then publishes the canvas's source; when the restore fails, the canvas stays unavailable.
	 */
	private openRestoringCanvas(pin: PinnedCanvas, open: IRestoringCanvasOpen, chat: IChat, type: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>): void {
		this.sessionsManagementService.openCanvas(open.session, chat, type, pin.identity.instanceId).then(() => {
			open.pending = false;
		}, error => {
			open.pending = false;
			if (!this.isCurrentRestoringOpen(pin, open)) {
				return;
			}
			if (error instanceof CanvasExtensionConsentDeniedError) {
				notifyCanvasOpenFailure(this.notificationService, error, pin.title.get(), options => this.retryRestoringOpen(pin, open, chat, type, options));
			} else {
				this.logService.warn(`[PinnedCanvasService] Opening a restoring canvas failed: ${toErrorMessage(error)}`);
			}
		});
	}

	/** Whether `pin` is still pinned and shows the session and canvas lifetime `open` was for, so its outcome is reported. */
	private isCurrentRestoringOpen(pin: PinnedCanvas, open: IRestoringCanvasOpen): boolean {
		return this.pins.get().includes(pin) && pin.isBoundTo(open.session) && isEqual(pin.boundCanvas, open.resource);
	}

	/**
	 * Asks again about the declined extension of the canvas lifetime `open` was for. When a newer session or lifetime
	 * superseded it, only shows the pin, which reconnects through those.
	 */
	private async retryRestoringOpen(pin: PinnedCanvas, open: IRestoringCanvasOpen, chat: IChat, type: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>, options: ICanvasOpenOptions | undefined): Promise<void> {
		if (!this.pins.get().includes(pin)) {
			return;
		}
		if (this.isCurrentRestoringOpen(pin, open)) {
			await this.sessionsManagementService.openCanvas(open.session, chat, type, pin.identity.instanceId, options);
		}
		await this.show(pin);
	}

	/**
	 * Opens a pin's canvas again as the warning about its failed reopen offers, for example asking about its declined
	 * extension again, then shows the pin, which binds once its chat publishes the canvas.
	 */
	private async retryReopen(pin: PinnedCanvas, type: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>, options: ICanvasOpenOptions | undefined): Promise<void> {
		const session = this.sessionsManagementService.getSession(pin.identity.session);
		const chat = session?.chats.get().find(candidate => isEqual(candidate.resource, pin.identity.chat));
		if (!session || !chat || !this.getEntry(pin)) {
			return;
		}
		await this.sessionsManagementService.openCanvas(session, chat, type, pin.identity.instanceId, options);
		await this.show(pin);
	}

	private removeWhere(owns: (identity: IPinnedCanvasIdentity) => boolean, listSession: boolean): void {
		for (const pin of this.pins.get()) {
			if (owns(pin.identity)) {
				this.removePin(pin, listSession);
			}
		}
	}

	/**
	 * Whether a pin's owner is gone for good: its session or chat is archived, or its session no
	 * longer lists a chat it listed before. A session missing from the catalog may only be hidden,
	 * and a chat its session has not listed yet may not be discovered yet, so neither counts.
	 */
	private isOwnerGone(pin: PinnedCanvas, reader: IReader): boolean {
		const session = this.sessionsManagementService.getSession(pin.identity.session);
		if (!session || !isPinnedCanvasOwnedBy(pin.identity, session)) {
			return false;
		}
		// The main chat shares its session's archived state, which shows a pending archive the host may still reject.
		if (session.archivePending?.read(reader)) {
			return false;
		}
		if (session.isArchived.read(reader)) {
			return true;
		}
		const chat = session.chats.read(reader).find(candidate => isEqual(candidate.resource, pin.identity.chat));
		if (!chat) {
			return pin.wasListedBy(session);
		}
		pin.markListedBy(session);
		return chat.isArchived.read(reader);
	}

	private createPin(identity: IPinnedCanvasIdentity, title: string): PinnedCanvas {
		const chatTitle = derived(this, reader => {
			this.sessionsChanged.read(reader);
			const session = this.sessionsManagementService.getSession(identity.session);
			return session?.chats.read(reader).find(chat => isEqual(chat.resource, identity.chat))?.title.read(reader);
		});
		return new PinnedCanvas(identity, title, chatTitle);
	}

	private load(): void {
		const raw = this.storageService.get(PINNED_CANVASES_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return;
		}
		try {
			const stored = JSON.parse(raw) as IStoredPinnedCanvases;
			if (stored.version !== 1 || !Array.isArray(stored.pins)) {
				return;
			}
			const pins: PinnedCanvas[] = [];
			for (const value of stored.pins.slice(0, MAX_PINNED_CANVASES)) {
				if (typeof value?.providerId !== 'string' || typeof value.session !== 'string' || typeof value.chat !== 'string' || typeof value.instanceId !== 'string') {
					continue;
				}
				const identity: IPinnedCanvasIdentity = {
					providerId: value.providerId,
					session: URI.parse(value.session),
					chat: URI.parse(value.chat),
					extensionId: typeof value.extensionId === 'string' ? value.extensionId : '',
					canvasId: typeof value.canvasId === 'string' ? value.canvasId : '',
					instanceId: value.instanceId,
				};
				if (!pins.some(pin => pin.id === getPinnedCanvasId(identity))) {
					pins.push(this.createPin(identity, typeof value.title === 'string' ? value.title : value.instanceId));
				}
			}
			transaction(tx => {
				this.pins.set(pins, tx);
				this.selectedId.set(typeof stored.selected === 'string' && pins.some(pin => pin.id === stored.selected) ? stored.selected : undefined, tx);
			});
		} catch (error) {
			this.logService.warn('[PinnedCanvasService] Ignoring invalid pinned canvases', error);
		}
	}

	/** Persists only identities and titles: live canvas resources and source URLs do not survive a restart. */
	private save(): void {
		const pins = this.pins.get();
		if (pins.length === 0) {
			this.storageService.remove(PINNED_CANVASES_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}
		const stored: IStoredPinnedCanvases = {
			version: 1,
			pins: pins.map(pin => ({
				providerId: pin.identity.providerId,
				session: pin.identity.session.toString(),
				chat: pin.identity.chat.toString(),
				extensionId: pin.identity.extensionId,
				canvasId: pin.identity.canvasId,
				instanceId: pin.identity.instanceId,
				title: pin.lastTitle.get(),
			})),
			selected: this.selectedId.get(),
		};
		this.storageService.store(PINNED_CANVASES_STORAGE_KEY, JSON.stringify(stored), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}
