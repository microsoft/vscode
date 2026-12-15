/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableResourceMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorunDelta, autorunIterableDelta, IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FocusMode } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IChatModel, IChatProgressResponseContent, IChatRequestNeedsInputInfo } from '../common/model/chatModel.js';
import { observeChatModelIsIdle } from '../common/model/chatModelIdle.js';
import { ElicitationState, IChatService, IChatToolInvocation, ToolConfirmKind } from '../common/chatService/chatService.js';
import { migrateLegacyTerminalToolSpecificData } from '../common/chat.js';
import { ChatNotificationKind, getChatNotificationDedupeKey, getChatNotificationResource } from '../common/chatNotification.js';
import { ChatConfiguration, ChatNotificationMode } from '../common/constants.js';
import { IChatSessionAttentionService } from '../common/sessionObserver/chatSessionObserver.js';
import { IChatWidgetService } from './chat.js';

/**
 * Whether the session's last response finished while this window was watching it.
 *
 * Loading a session replays its history through the same add-request-then-complete
 * path that live work uses, so the busy -> idle transition alone cannot tell a
 * session that was restored from one that just finished. A replayed response keeps
 * the completion time it originally had, or has none at all when that time was
 * never recorded, while a response completing here is stamped as it finishes.
 */
function hasCompletedSince(model: IChatModel, watchingSince: number): boolean {
	const completedAt = model.lastRequest?.response?.completionTimestamp;
	return completedAt !== undefined && completedAt >= watchingSince;
}

/**
 * Shows a chat session's OS notification: calls for attention when its window isn't focused, and on a click focuses
 * the window and opens the session with `open`.
 */
export async function showChatSessionToast(hostService: IHostService, targetWindow: Window, isFocused: boolean, toast: { readonly title: string | undefined; readonly body: string; readonly action: string; readonly dedupeKey: string }, open: () => Promise<void>, token: CancellationToken): Promise<void> {
	if (!isFocused) {
		await hostService.focus(targetWindow, { mode: FocusMode.Notify });
	}
	const title = toast.title ? localize('chatTitle', "Session: {0}", toast.title) : localize('chat.untitledChat', "Untitled Session");
	const result = await hostService.showToast({
		title: sanitizeOSToastText(title),
		body: sanitizeOSToastText(toast.body),
		actions: [toast.action],
		dedupeKey: toast.dedupeKey,
	}, token);
	if (result.clicked || typeof result.actionIndex === 'number') {
		await hostService.focus(targetWindow, { mode: FocusMode.Force });
		await open();
	}
}

/** A tool invocation's request for approval, as it stood when a notification described it. */
interface IPendingApproval {
	readonly invocation: IChatToolInvocation;
	readonly state: IChatToolInvocation.State;
	/** The terminal command line as the notification found it, which the user may still edit in the session. */
	readonly terminalCommandLine: string | undefined;
}

/** Backticks read badly in OS toasts. */
function sanitizeOSToastText(text: string): string {
	return text.replace(/`/g, '\'');
}

/**
 * Observes all live chat models and triggers OS notifications when any model
 * transitions to needing input or becomes idle.
 */
export class ChatWindowNotifier extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatWindowNotifier';

	private readonly _activeNotifications = this._register(new DisposableResourceMap());

	constructor(
		@IChatService private readonly _chatService: IChatService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IHostService private readonly _hostService: IHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatSessionAttentionService private readonly _chatSessionAttentionService: IChatSessionAttentionService,
	) {
		super();

		const modelTrackers = this._register(new DisposableResourceMap());

		this._register(autorunIterableDelta(
			reader => this._chatService.chatModels.read(reader),
			({ addedValues, removedValues }) => {
				for (const model of addedValues) {
					modelTrackers.set(model.sessionResource, this._trackModel(model));
				}
				for (const model of removedValues) {
					modelTrackers.deleteAndDispose(model.sessionResource);
				}
			}
		));
	}

	/**
	 * Delay before an idle session is announced, to swallow the brief idle gap
	 * between a turn ending and the next queued turn starting. A method rather
	 * than a field so tests can override it before `_trackModel` runs during
	 * construction.
	 */
	protected _getIdleNotificationDelay(): number {
		return 500;
	}

	/**
	 * Delay before a toast from a window that is not showing the session, so that
	 * a window showing it notifies first.
	 */
	protected _getBackgroundNotificationDelay(): number {
		return 250;
	}

	private _trackModel(model: IChatModel) {
		const store = new DisposableStore();
		const isIdle = observeChatModelIsIdle(model);
		const watchingSince = Date.now();
		const idleScheduler = store.add(new RunOnceScheduler(() => void this._notifyIdleIfNeeded(model, isIdle, watchingSince), this._getIdleNotificationDelay()));
		store.add(autorunDelta(model.requestNeedsInput, ({ lastValue, newValue }) => {
			const currentNeedsInput = !!newValue;
			const previousNeedsInput = !!lastValue;

			// Only notify on transition from false -> true
			if (!previousNeedsInput && currentNeedsInput) {
				this._notifyIfNeeded(model);
			} else if (previousNeedsInput && !currentNeedsInput) {
				// Clear any active notification for this session when input is no longer needed
				this._clearNotification(model.sessionResource);
			}
		}));
		store.add(autorunDelta(isIdle, ({ lastValue, newValue }) => {
			// Only notify on a genuine busy -> idle transition of a response that finished
			// here, never for a model that was created idle or one replaying its history.
			if (lastValue === false && newValue === true && hasCompletedSince(model, watchingSince)) {
				idleScheduler.schedule();
			} else if (!newValue) {
				idleScheduler.cancel();
			}
		}));
		return store;
	}

	private async _notifyIfNeeded(model: IChatModel): Promise<void> {
		const sessionResource = model.sessionResource;
		// Check configuration
		const mode = this._configurationService.getValue<ChatNotificationMode>(ChatConfiguration.NotifyWindowOnConfirmation);
		if (mode === ChatNotificationMode.Off) {
			return;
		}

		// Replaces the session's earlier notification, also one that has yet to show. This one is
		// given up in turn once input is no longer needed or a later one takes its place.
		const cts = new CancellationTokenSource();
		const notification = toDisposable(() => cts.dispose(true));
		this._activeNotifications.set(sessionResource, notification);

		let confirmed = false;
		try {
			// Find the widget to determine the target window
			const widget = this._chatWidgetService.getWidgetBySessionResource(getChatNotificationResource(model));
			const targetWindow = widget ? dom.getWindow(widget.domNode) : mainWindow;
			await this._delayForBackgroundWindow(widget?.visible === true);
			if (cts.token.isCancellationRequested || !this._chatService.getSession(sessionResource)?.requestNeedsInput.get()) {
				return;
			}

			const isFocused = targetWindow.document.hasFocus();
			if (mode !== ChatNotificationMode.Always && isFocused) {
				return;
			}

			// Focus window in notify mode (flash taskbar/dock) if not already focused
			if (!isFocused) {
				await this._hostService.focus(targetWindow, { mode: FocusMode.Notify });
			}

			// What waits may have changed while this was held back, so the notification's text and the
			// request its action approves are read together, only now.
			const info = this._chatService.getSession(sessionResource)?.requestNeedsInput.get();
			if (cts.token.isCancellationRequested || !info) {
				return;
			}

			// Determine if the pending input is for a question carousel
			const isQuestionCarousel = this._isQuestionCarouselPending(sessionResource);

			// One click can only answer one request, so several of them are reviewed in the session
			// instead. The approval is pinned to what this notification describes, so that a click
			// never approves a request that came to wait in its place.
			const pending = this._getPendingInput(sessionResource);
			const hasSeveralPending = pending.count > 1;
			const approval = isQuestionCarousel || hasSeveralPending ? undefined : pending.approval;

			// Create OS notification
			const notificationTitle = info.title ? localize('chatTitle', "Session: {0}", info.title) : localize('chat.untitledChat', "Untitled Session");
			const result = await this._hostService.showToast({
				title: sanitizeOSToastText(notificationTitle),
				body: hasSeveralPending
					? localize('severalPendingDetail', "{0} requests need your review.", pending.count)
					: this._getNotificationBody(info, isQuestionCarousel, approval),
				actions: [approval ? localize('allowAction', "Allow") : localize('openChatAction', "Open Session")],
				dedupeKey: getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.NeedsInput),
			}, cts.token);
			if (cts.token.isCancellationRequested) {
				return; // a click that arrives after this notification was given up no longer acts for it
			}

			if (result.actionIndex === 0 && approval && this._confirmAllow(sessionResource, approval)) {
				confirmed = true; // skip focusing/opening chat if we successfully confirmed the tool invocation from the toast action
			} else if (result.clicked || typeof result.actionIndex === 'number') {
				await this._hostService.focus(targetWindow, { mode: FocusMode.Force });

				// The Agents window shows sessions in its own panes, which its opener knows.
				await this._chatSessionAttentionService.openSession(getChatNotificationResource(model));
			}
		} finally {
			this._clearNotification(sessionResource, notification);
		}

		// Allowing from the toast leaves the window in the background, where a request that
		// is still waiting would otherwise go unnoticed.
		const current = confirmed ? this._chatService.getSession(sessionResource) : undefined;
		if (current?.requestNeedsInput.get()) {
			await this._notifyIfNeeded(current);
		}
	}

	private async _notifyIdleIfNeeded(model: IChatModel, isIdle: IObservable<boolean>, watchingSince: number): Promise<void> {
		if (!hasCompletedSince(model, watchingSince) || !isIdle.get() || model.requestNeedsInput.get()) {
			return;
		}
		const mode = this._configurationService.getValue<ChatNotificationMode>(ChatConfiguration.NotifyWindowOnResponseReceived);
		if (mode === ChatNotificationMode.Off) {
			return;
		}
		const widget = this._chatWidgetService.getWidgetBySessionResource(getChatNotificationResource(model));
		const targetWindow = widget ? dom.getWindow(widget.domNode) : mainWindow;
		await this._delayForBackgroundWindow(widget?.visible === true);
		if (!isIdle.get() || model.requestNeedsInput.get()) {
			return;
		}
		const isFocused = targetWindow.document.hasFocus();
		if (mode !== ChatNotificationMode.Always && isFocused) {
			return;
		}
		this._clearNotification(model.sessionResource);
		const cts = new CancellationTokenSource();
		const notification = toDisposable(() => cts.dispose(true));
		this._activeNotifications.set(model.sessionResource, notification);
		try {
			await showChatSessionToast(this._hostService, targetWindow, isFocused, {
				title: model.title,
				body: localize('chat.idleNotificationDetail', "Session finished."),
				action: localize('openChatAction', "Open Session"),
				dedupeKey: getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.Idle),
			}, async () => {
				const openedWidget = await this._chatWidgetService.openSession(getChatNotificationResource(model));
				openedWidget?.focusInput();
			}, cts.token);
		} finally {
			this._clearNotification(model.sessionResource, notification);
		}
	}

	private async _delayForBackgroundWindow(isWidgetVisible: boolean): Promise<void> {
		if (isWidgetVisible && await this._hostService.hadLastFocus()) {
			return;
		}
		await timeout(this._getBackgroundNotificationDelay());
	}

	/** Approves the request a notification described, unless it has been answered, edited or replaced since. */
	private _confirmAllow(sessionResource: URI, approval: IPendingApproval): boolean {
		const state = approval.invocation.state.get();
		if (state !== approval.state || (state.type !== IChatToolInvocation.StateKind.WaitingForConfirmation && state.type !== IChatToolInvocation.StateKind.WaitingForPostApproval)) {
			return false;
		}
		if (!this._getLastResponseParts(sessionResource).includes(approval.invocation) || this._getTerminalCommandLine(approval.invocation) !== approval.terminalCommandLine) {
			return false;
		}
		state.confirm({ type: ToolConfirmKind.UserAction });
		return true;
	}

	private _getLastResponseParts(sessionResource: URI): readonly IChatProgressResponseContent[] {
		return this._chatService.getSession(sessionResource)?.lastRequest?.response?.response.value ?? [];
	}

	/**
	 * Counts what waits for the user in the session's last response, and returns
	 * the first tool invocation among it that a notification can approve.
	 */
	private _getPendingInput(sessionResource: URI): { readonly count: number; readonly approval: IPendingApproval | undefined } {
		let count = 0;
		let approval: IPendingApproval | undefined;
		for (const part of this._getLastResponseParts(sessionResource)) {
			if (part.kind === 'toolInvocation') {
				const state = part.state.get();
				if (state.type === IChatToolInvocation.StateKind.WaitingForConfirmation || state.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
					count++;
					approval ??= { invocation: part, state, terminalCommandLine: this._getTerminalCommandLine(part) };
				} else if (state.type === IChatToolInvocation.StateKind.WaitingForAuthentication) {
					count++;
				}
			} else if (part.kind === 'elicitation2') {
				if (part.state.get() === ElicitationState.Pending) {
					count++;
				}
			} else if ((part.kind === 'confirmation' || part.kind === 'questionCarousel' || part.kind === 'planReview') && !part.isUsed) {
				count++;
			}
		}
		return { count, approval };
	}

	private _getNotificationBody(info: IChatRequestNeedsInputInfo, isQuestionCarousel: boolean, approval: IPendingApproval | undefined): string {
		if (isQuestionCarousel) {
			return localize('questionCarouselDetail', "Questions need your input.");
		}
		const terminalCommand = approval && this._getTerminalCommand(approval.invocation);
		if (terminalCommand) {
			return sanitizeOSToastText(terminalCommand);
		}
		if (info.detail) {
			return sanitizeOSToastText(info.detail);
		}
		return localize('notificationDetail', "Approval needed to continue.");
	}

	private _getTerminalCommand(invocation: IChatToolInvocation): string | undefined {
		if (invocation.toolSpecificData?.kind !== 'terminal') {
			return undefined;
		}
		const terminalData = migrateLegacyTerminalToolSpecificData(invocation.toolSpecificData);
		// What the user edited the command to is what runs.
		return terminalData.commandLine.userEdited ?? terminalData.commandLine.forDisplay ?? terminalData.commandLine.toolEdited ?? terminalData.commandLine.original;
	}

	/** Every form of the invocation's terminal command, to tell whether any of them changed. */
	private _getTerminalCommandLine(invocation: IChatToolInvocation): string | undefined {
		return invocation.toolSpecificData?.kind === 'terminal'
			? JSON.stringify(migrateLegacyTerminalToolSpecificData(invocation.toolSpecificData).commandLine)
			: undefined;
	}

	private _isQuestionCarouselPending(sessionResource: URI): boolean {
		const model = this._chatService.getSession(sessionResource);
		const lastResponse = model?.lastRequest?.response;
		if (!lastResponse) {
			return false;
		}
		return lastResponse.response.value.some(
			part => part.kind === 'questionCarousel' && !part.isUsed
		);
	}

	/**
	 * Clears the session's notification. A notification that has run its course passes itself
	 * as `notification`, so that it leaves alone a newer one that has replaced it since.
	 */
	private _clearNotification(sessionResource: URI, notification?: IDisposable): void {
		if (!notification || this._activeNotifications.get(sessionResource) === notification) {
			this._activeNotifications.deleteAndDispose(sessionResource);
		}
	}
}
