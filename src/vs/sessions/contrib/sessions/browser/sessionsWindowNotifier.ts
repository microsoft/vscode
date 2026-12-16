/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveWindow } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { raceTimeout, RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableResourceMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { autorun, autorunPerKeyedItem, derived, derivedObservableWithCache, IObservable, observableFromEvent, registerAutorunSelfDisposable, waitForState } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { acknowledgeChatSession, showChatSessionToast } from '../../../../workbench/contrib/chat/browser/chatWindowNotifier.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatNotificationKind, getChatNotificationDedupeKey, getChatNotificationResource } from '../../../../workbench/contrib/chat/common/chatNotification.js';
import { ChatConfiguration, ChatNotificationMode } from '../../../../workbench/contrib/chat/common/constants.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionPendingInput, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionComparisonService } from '../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

type PendingInputObservable = IObservable<ISessionPendingInput | Error | null | undefined>;

interface INotificationEvent {
	readonly status: SessionStatus;
	readonly timestamp: number;
	readonly since?: number;
	readonly modified?: number;
	input?: ISessionPendingInput | null;
	id?: string;
	delivery?: 'interrupted' | 'dispatched';
}

function isNewPrompt(event: INotificationEvent, input: ISessionPendingInput): boolean {
	return event.input !== undefined && (input.id !== event.input?.id || input.eventId !== event.input?.eventId);
}

function watchDispatchedPrompt(store: DisposableStore, lookup: PendingInputObservable, event: INotificationEvent, clear: () => void): void {
	registerAutorunSelfDisposable(store, reader => {
		const input = lookup.read(reader);
		if (input === undefined || input instanceof Error) {
			return;
		}
		if (input && !isNewPrompt(event, input)) {
			event.input = input;
			return;
		}
		clear();
		event.input = undefined;
		reader.dispose();
	});
}

export function acknowledgeSessionChat(host: IHostService, chatService: IChatService, session: ISession | undefined, chat: IChat, store: DisposableStore): void {
	acknowledgeChatSession(host, chat.resource, chatService.chatModels.get());
	if (!session?.observePendingInput && !session?.getCompletionEventId) {
		return;
	}
	const status = chat.status.get();
	if (status === SessionStatus.NeedsInput && session.observePendingInput) {
		const pending = session.observePendingInput(chat.resource);
		// Keep a cold lookup alive only while this visit and this wait are current.
		registerAutorunSelfDisposable(store, reader => {
			if (chat.status.read(reader) !== SessionStatus.NeedsInput) {
				reader.dispose();
				return;
			}
			const input = pending.read(reader);
			if (input && !(input instanceof Error)) {
				if (input.eventId !== undefined) {
					void host.clearWindowAttention([getChatNotificationDedupeKey(chat.resource, ChatNotificationKind.NeedsInput)], Date.now(), input.eventId);
				}
				reader.dispose();
			}
		});
	} else if (session.getCompletionEventId && (status === SessionStatus.Completed || status === SessionStatus.Error)) {
		const revision = chat.updatedAt.get()?.getTime();
		if (revision !== undefined && Number.isFinite(revision)) {
			void host.clearWindowAttention([getChatNotificationDedupeKey(chat.resource, ChatNotificationKind.Idle)], Date.now(), session.getCompletionEventId(revision));
		}
	}
}

export class SessionsWindowNotifier extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsWindowNotifier';

	private readonly _statusListeners = this._register(new DisposableMap<string>());
	private readonly _activeNotifications = this._register(new DisposableResourceMap());
	private readonly _confirmationMode: IObservable<ChatNotificationMode>;
	private readonly _comparisonSessions = derived(this, reader => {
		const resources = new ResourceSet();
		for (const comparison of this._sessionComparisonService.comparisons.read(reader)) {
			if (comparison.archivedAt === undefined) {
				for (const participant of comparison.participants) {
					if (participant.sessionResource && participant.chatResource) {
						resources.add(participant.sessionResource);
					}
				}
			}
		}
		return resources;
	});

	constructor(
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
		@IFocusedSessionHostService private readonly _focusedSessionHostService: IFocusedSessionHostService,
		@IHostService private readonly _hostService: IHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatService private readonly _chatService: IChatService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@ISessionComparisonService private readonly _sessionComparisonService: ISessionComparisonService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		this._confirmationMode = observableConfigValue<ChatNotificationMode>(ChatConfiguration.NotifyWindowOnConfirmation, ChatNotificationMode.WindowNotFocused, this._configurationService);
		const hasFocus = observableFromEvent(this, this._hostService.onDidChangeFocus, () => this._hostService.hasFocus);
		const activeWindow = observableFromEvent(this, this._hostService.onDidChangeActiveWindow, id => id ?? getActiveWindow().vscodeWindowId);
		this._register(autorun(reader => {
			if (!hasFocus.read(reader)) {
				return;
			}
			const host = this._focusedSessionHostService.focusedHost.read(reader);
			// The focused host can still refer to the previous window while the new one restores.
			if (host.windowId.read(reader) !== activeWindow.read(reader)) {
				return;
			}
			const chat = host.chat.read(reader);
			if (chat) {
				acknowledgeSessionChat(this._hostService, this._chatService, host.session.read(reader), chat, reader.store);
			}
		}));

		for (const session of this._sessionsManagementService.getSessions()) {
			this._trackSession(session);
		}

		this._register(this._sessionsManagementService.onDidChangeSessions(event => {
			for (const session of event.removed) {
				this._statusListeners.deleteAndDispose(session.sessionId);
			}
			for (const session of event.added) {
				this._trackSession(session);
			}
		}));
	}

	/**
	 * Delay before a completed session is announced, to swallow the brief idle
	 * gap between a turn ending and the next queued turn starting. A method
	 * rather than a field so tests can override it before `_trackSession` runs
	 * during construction.
	 */
	protected _getCompletedNotificationDelay(): number {
		return 1_500;
	}

	/**
	 * Delay before any toast from this window, which by definition is not showing
	 * the session, so that a window showing it notifies first.
	 */
	protected _getBackgroundNotificationDelay(): number {
		return 250;
	}

	private _trackSession(session: ISession): void {
		const targets = derived<readonly (IChat | undefined)[]>(reader => {
			const chats = session.chats.read(reader).filter(chat => chat.origin?.kind !== ChatOriginKind.Tool && chat.interactivity.read(reader) !== ChatInteractivity.Hidden);
			// Use the aggregate until individual chats cover the main chat and its peers, or a comparison supplies the targets.
			const hasPeers = chats.length > 1 && chats.some(chat => isEqual(chat.resource, session.resource));
			return hasPeers || (chats.length > 0 && this._comparisonSessions.read(reader).has(session.resource)) ? chats : [undefined];
		});
		// Read the aggregate alongside membership so a peer arriving already blocked in the same update
		// can inherit a live transition, but never an initial or restored NeedsInput state.
		const catalog = derivedObservableWithCache<{ status: SessionStatus; targets: readonly (IChat | undefined)[]; newInput: boolean }>(this, (reader, previous) => {
			const status = session.status.read(reader);
			return { status, targets: targets.read(reader), newInput: !!previous && previous.status !== status && status === SessionStatus.NeedsInput };
		});
		// The aggregate and the main chat share a resource. Keep its pending completion across hydration.
		this._statusListeners.set(session.sessionId, autorunPerKeyedItem(catalog.map(value => value.targets), chat => (chat ?? session).resource.toString(), (_key, chat, store) => {
			this._trackStatus(session, chat, store, () => catalog.get().newInput);
		}));
	}

	private _trackStatus(session: ISession, chat: IObservable<IChat | undefined>, store: DisposableStore, newInput: () => boolean): void {
		const resource = (chat.get() ?? session).resource;
		store.add(toDisposable(() => this._clearNotification(resource)));
		let wasAggregate = chat.get() === undefined;
		let pendingInput: PendingInputObservable | undefined;
		let event: INotificationEvent | undefined;
		const clear = () => {
			if (event?.status === SessionStatus.NeedsInput && event.delivery === 'dispatched') {
				// Older hosts may not supply an ID. Use the local timestamp of the dispatched prompt.
				void this._hostService.clearWindowAttention([getChatNotificationDedupeKey(resource, ChatNotificationKind.NeedsInput)], event.timestamp, event.id);
				event.delivery = undefined;
			}
			this._clearNotification(resource);
		};
		const completedNotificationScheduler = store.add(new RunOnceScheduler(() => {
			if (event?.status === SessionStatus.Completed) {
				void this._notify(session, chat.get(), event);
			}
		}, this._getCompletedNotificationDelay()));
		store.add(autorun(reader => {
			const currentChat = chat.read(reader);
			const target = currentChat ?? session;
			const next = target.status.read(reader);
			const connection = next === SessionStatus.Error || next === SessionStatus.NeedsInput ? session.remoteConnectionStatus?.read(reader) : undefined;
			if (connection?.kind === 'disconnected' || connection?.kind === 'incompatible') {
				// A transport error interrupts dispatch, but doesn't resolve a pending prompt.
				if (event?.status === SessionStatus.NeedsInput && !event.delivery && this._activeNotifications.has(resource)) {
					event.delivery = 'interrupted';
					this._clearNotification(resource);
				}
				return;
			}
			const isAggregate = currentChat === undefined;
			const changedSource = wasAggregate !== isAggregate;
			wasAggregate = isAggregate;
			const observeInput = next === SessionStatus.NeedsInput && this._confirmationMode.read(reader) !== ChatNotificationMode.Off;
			const previous = event;
			if (next === SessionStatus.NeedsInput && previous?.status === next && !observeInput) {
				// When disabled mid-prompt, observe only until that particular prompt is resolved.
				if (previous.delivery !== 'dispatched') {
					this._clearNotification(resource);
					previous.delivery = undefined;
					previous.input = undefined;
				} else if (pendingInput) {
					watchDispatchedPrompt(reader.store, pendingInput, previous, clear);
				}
				return;
			}
			if (observeInput) {
				pendingInput ??= session.observePendingInput?.(resource);
			}
			const pending = observeInput ? pendingInput?.read(reader) : undefined;
			const input = pending && !(pending instanceof Error) ? pending : undefined;
			if (previous?.status === next && !(input && isNewPrompt(previous, input))) {
				if (previous.input === undefined) {
					previous.input = input;
				} else if (previous.input && pending === null) {
					// The host can reuse a queue entry after removing it, even across a continuous wait.
					clear();
					previous.input = null;
				}
				if (previous.delivery === 'interrupted') {
					previous.delivery = undefined;
					void this._notify(session, currentChat, previous, pendingInput);
				}
				return;
			}
			clear();
			const modified = session.getCompletionEventId && target.updatedAt.read(undefined)?.getTime();
			const since = previous?.status === SessionStatus.InProgress || previous?.status === SessionStatus.NeedsInput ? previous.timestamp : undefined;
			event = { status: next, timestamp: Date.now(), since, modified, input };
			if (next !== SessionStatus.NeedsInput && modified !== undefined && Number.isFinite(modified) && modified !== previous?.modified) {
				event.id = session.getCompletionEventId?.(modified);
			}
			completedNotificationScheduler.cancel();
			// A peer may have been doing all the work represented by the aggregate.
			if ((previous === undefined || changedSource) && !(currentChat && next === SessionStatus.NeedsInput && newInput())) {
				return;
			}

			if (next === SessionStatus.Completed) {
				completedNotificationScheduler.schedule();
			} else if (next === SessionStatus.NeedsInput || next === SessionStatus.Error) {
				void this._notify(session, currentChat, event, pendingInput);
			}
		}));
	}

	private async _notify(session: ISession, chat: IChat | undefined, event: INotificationEvent, pendingInput?: PendingInputObservable): Promise<void> {
		const { status } = event;
		const resource = chat?.resource ?? session.resource;
		const setting = status === SessionStatus.NeedsInput
			? ChatConfiguration.NotifyWindowOnConfirmation
			: ChatConfiguration.NotifyWindowOnResponseReceived;
		const mode = this._configurationService.getValue<ChatNotificationMode>(setting);
		const shouldNotify = () => {
			if ((chat ?? session).status.get() !== status || mode === ChatNotificationMode.Off) {
				return false;
			}
			return this._shouldNotifyForInactivePane(session, status, mode, chat)
				|| (mode === ChatNotificationMode.Always || !this._hostService.hasFocus) && !this._isCoveredByChatNotifier(resource, status);
		};
		if (!shouldNotify()) {
			return;
		}

		const cts = new CancellationTokenSource();
		this._activeNotifications.set(resource, toDisposable(() => cts.dispose(true)));

		try {
			// This notifier only ever runs for a session this window does not display,
			// so it always yields to a window that does. Without the delay it would win
			// native deduplication and the toast would open the wrong window.
			await timeout(this._getBackgroundNotificationDelay());
			if (status === SessionStatus.NeedsInput && pendingInput && !cts.token.isCancellationRequested) {
				const lookup = new CancellationTokenSource(cts.token);
				try {
					const input = await raceTimeout(waitForState(pendingInput,
						(value): value is ISessionPendingInput | null => value !== undefined && !(value instanceof Error),
						value => value instanceof Error ? value : undefined, lookup.token), 5_000);
					event.id = input?.eventId;
				} catch (error) {
					if (isCancellationError(error)) {
						return;
					}
					this._logService.warn('[SessionsWindowNotifier] Could not resolve the pending input ID', error);
				} finally {
					lookup.dispose(true);
				}
			}
			if (cts.token.isCancellationRequested || !shouldNotify() || (status === SessionStatus.NeedsInput && this._confirmationMode.get() === ChatNotificationMode.Off)) {
				return;
			}
			event.delivery = 'dispatched';
			await showChatSessionToast(this._hostService, mainWindow, this._hostService.hasFocus, {
				title: (chat ?? session).title.get(),
				body: this._getNotificationBody(chat ?? session, status),
				action: localize('sessions.notification.openSession', "Open Session"),
				dedupeKey: getChatNotificationDedupeKey(resource, status === SessionStatus.NeedsInput ? ChatNotificationKind.NeedsInput : ChatNotificationKind.Idle),
				timestamp: event.timestamp,
				eventId: event.id,
				since: status === SessionStatus.NeedsInput ? undefined : event.since,
			}, async () => {
				if (chat) {
					await this._sessionsService.openChat(session, chat.resource, { source: 'notification' });
				} else {
					await this._sessionsService.openSession(session.resource, { source: 'notification' });
				}
			}, cts.token);
		} finally {
			if (!cts.token.isCancellationRequested) {
				this._clearNotification(resource);
			}
		}
	}

	private _isCoveredByChatNotifier(resource: URI, status: SessionStatus): boolean {
		const models = [
			this._chatService.getSession(resource),
			...[...this._chatService.chatModels.get()].filter(model => isEqual(getChatNotificationResource(model), resource)),
		];
		if (status === SessionStatus.NeedsInput) {
			return models.some(model => !!model?.requestNeedsInput.get());
		}
		return models.some(model => !!model) || !!this._chatWidgetService.getWidgetBySessionResource(resource);
	}

	private _shouldNotifyForInactivePane(session: ISession, status: SessionStatus, mode: ChatNotificationMode, chat?: IChat): boolean {
		if (status !== SessionStatus.NeedsInput || mode !== ChatNotificationMode.WindowNotFocused || !this._hostService.hasFocus) {
			return false;
		}
		const panes = this._sessionsService.panes.get();
		const focusedHost = this._focusedSessionHostService.focusedHost.get();
		const activeSession = focusedHost.session.get();
		const activeChat = focusedHost.chat.get();
		return panes.length > 1
			&& panes.some(candidate => candidate.session.get()?.sessionId === session.sessionId && (!chat || isEqual(candidate.chat.get()?.resource, chat.resource)))
			&& (chat ? !isEqual(activeChat?.resource, chat.resource) : activeSession?.sessionId !== session.sessionId)
			&& !!activeSession
			&& this._sessionComparisonService.comparisons.get().some(comparison => comparison.archivedAt === undefined
				&& comparison.participants.some(participant => isEqual(participant.sessionResource, session.resource)
					&& (!participant.chatResource || isEqual(participant.chatResource, chat?.resource ?? session.mainChat.get().resource)))
				&& comparison.participants.some(participant => isEqual(participant.sessionResource, activeSession.resource)
					&& (!participant.chatResource || isEqual(participant.chatResource, (activeChat ?? activeSession.mainChat.get()).resource))));
	}

	private _getNotificationBody(session: ISession | IChat, status: SessionStatus): string {
		const workspaceLabel = session.workspace.get()?.label;
		switch (status) {
			case SessionStatus.NeedsInput:
				return workspaceLabel
					? localize('sessions.notification.needsInputWithWorkspace', "Needs input in {0}.", workspaceLabel)
					: localize('sessions.notification.needsInput', "Needs input.");
			case SessionStatus.Completed:
				return workspaceLabel
					? localize('sessions.notification.completedWithWorkspace', "Completed in {0}.", workspaceLabel)
					: localize('sessions.notification.completed', "Session completed.");
			case SessionStatus.Error:
				return workspaceLabel
					? localize('sessions.notification.failedWithWorkspace', "Failed in {0}.", workspaceLabel)
					: localize('sessions.notification.failed', "Session failed.");
			default:
				return '';
		}
	}

	private _clearNotification(resource: URI): void {
		this._activeNotifications.deleteAndDispose(resource);
	}
}
