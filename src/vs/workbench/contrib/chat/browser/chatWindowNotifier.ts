/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableResourceMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorunDelta, autorunIterableDelta, IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FocusMode } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IChatModel, IChatRequestNeedsInputInfo } from '../common/model/chatModel.js';
import { observeChatModelIsIdle } from '../common/model/chatModelIdle.js';
import { IChatQuestionCarousel, IChatService, IChatToolInvocation, ToolConfirmKind } from '../common/chatService/chatService.js';
import { migrateLegacyTerminalToolSpecificData } from '../common/chat.js';
import { ChatNotificationKind, getChatNotificationDedupeKey, getChatNotificationKeys, getChatNotificationResource, getToolInputEventId } from '../common/chatNotification.js';
import { ChatConfiguration, ChatNotificationMode } from '../common/constants.js';
import { IChatWidget, IChatWidgetService } from './chat.js';

/**
 * The last response's completion time if it finished while this window was watching it.
 *
 * Loading a session replays its history through the same add-request-then-complete
 * path that live work uses, so the busy -> idle transition alone cannot tell a
 * session that was restored from one that just finished. A replayed response keeps
 * the completion time it originally had, or has none at all when that time was
 * never recorded, while a response completing here is stamped as it finishes.
 */
function getCompletionSince(model: IChatModel, watchingSince: number): number | undefined {
	const completedAt = model.lastRequest?.response?.completionTimestamp;
	return completedAt !== undefined && completedAt >= watchingSince ? completedAt : undefined;
}

interface IPendingInputAttention {
	readonly keys: Set<string>;
	readonly timestamp: number;
	readonly eventId: string | undefined;
}

/**
 * Shows a chat session's OS notification: calls for attention when its window isn't focused, and on a click focuses
 * the window and opens the session with `open`.
 */
export async function showChatSessionToast(hostService: IHostService, targetWindow: Window, isFocused: boolean, toast: { readonly title: string | undefined; readonly body: string; readonly action: string; readonly dedupeKey: string; readonly timestamp?: number; readonly eventId?: string }, open: () => Promise<void>, token: CancellationToken): Promise<void> {
	const notifyTimestamp = toast.timestamp ?? Date.now();
	if (!isFocused) {
		await hostService.focus(targetWindow, { mode: FocusMode.Notify, notifyKey: toast.dedupeKey, notifyTimestamp, notifyEventId: toast.eventId });
	}
	const title = toast.title ? localize('chatTitle', "Session: {0}", toast.title) : localize('chat.untitledChat', "Untitled Session");
	const result = await hostService.showToast({
		title: sanitizeOSToastText(title),
		body: sanitizeOSToastText(toast.body),
		actions: [toast.action],
		dedupeKey: toast.dedupeKey,
		notifyTimestamp,
		notifyEventId: toast.eventId,
	}, token);
	if (result.clicked || typeof result.actionIndex === 'number') {
		await hostService.focus(targetWindow, { mode: FocusMode.Force });
		await open();
	}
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
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();

		// In the Agents Window the focused session host owns selection, even when focus stays in the sessions list.
		if (!environmentService.isSessionsWindow) {
			// Revealing a session with preserveFocus can change a different widget than the last focused one.
			const widgets = this._register(new DisposableMap<IChatWidget>());
			const watch = (widget: IChatWidget) => {
				widgets.set(widget, Event.any(widget.onDidFocus, widget.onDidChangeViewModel)(() => this._acknowledgeFocusedSession(widget)));
			};
			this._chatWidgetService.getAllWidgets().forEach(watch);
			this._register(this._chatWidgetService.onDidAddWidget(watch));
			this._register(this._chatWidgetService.onDidRemoveWidget(widget => widgets.deleteAndDispose(widget)));
			this._register(this._hostService.onDidChangeFocus(focused => {
				if (focused) {
					this._acknowledgeFocusedSession();
				}
			}));
			this._register(this._hostService.onDidChangeActiveWindow(() => this._acknowledgeFocusedSession()));
			this._register(this._chatWidgetService.onDidChangeWidgetVisibility(widget => {
				if (widget.visible) {
					this._acknowledgeFocusedSession(widget);
				}
			}));
		}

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

	private _acknowledgeFocusedSession(shown?: IChatWidget): void {
		const isVisible = (widget: IChatWidget) => widget.visible && widget.domNode.ownerDocument.hasFocus();
		let widget = shown ?? this._chatWidgetService.lastFocusedWidget;
		if (!shown && (!widget || !isVisible(widget))) {
			// A dismissed quick chat or an unfocused auxiliary window can still own the last focused widget.
			const visible = this._chatWidgetService.getAllWidgets().filter(isVisible);
			widget = visible.length === 1 ? visible[0] : undefined;
		}
		if (widget?.viewModel && isVisible(widget)) {
			void this._hostService.clearWindowAttention(getChatNotificationKeys(getChatNotificationResource(widget.viewModel.model)));
		}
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
		let idleSince: number;
		let input: IPendingInputAttention | undefined;
		const idleScheduler = store.add(new RunOnceScheduler(() => void this._notifyIdleIfNeeded(model, isIdle, idleSince), this._getIdleNotificationDelay()));
		store.add(autorunDelta(model.requestNeedsInput, ({ lastValue, newValue }) => {
			const currentNeedsInput = !!newValue;
			const previousNeedsInput = !!lastValue;

			// Only notify on transition from false -> true
			if (!previousNeedsInput && currentNeedsInput && newValue) {
				const response = model.lastRequest?.response;
				const tool = response?.pendingToolInvocations.get()[0];
				const prompt = response?.response.value.find(part => part === tool || ((part.kind === 'questionCarousel' || part.kind === 'planReview') && !part.isUsed));
				input = {
					keys: new Set([getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.NeedsInput)]),
					timestamp: response?.isPendingConfirmation.get()?.startedWaitingAt ?? Date.now(),
					eventId: prompt?.kind === 'questionCarousel' || prompt?.kind === 'planReview' ? prompt.resolveId : tool && getToolInputEventId(tool.toolCallId, tool.state.get().type),
				};
				void this._notifyIfNeeded(model, newValue, input);
			} else if (previousNeedsInput && !currentNeedsInput && input) {
				// Clear any active notification for this session when input is no longer needed
				this._clearNotification(model.sessionResource);
				input.keys.add(getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.NeedsInput));
				void this._hostService.clearWindowAttention([...input.keys], input.timestamp, input.eventId);
				input = undefined;
			}
		}));
		store.add(autorunDelta(isIdle, ({ lastValue, newValue }) => {
			// Only notify on a genuine busy -> idle transition of a response that finished
			// here, never for a model that was created idle or one replaying its history.
			const completedAt = getCompletionSince(model, watchingSince);
			if (lastValue === false && newValue === true && completedAt !== undefined) {
				idleSince = completedAt;
				idleScheduler.schedule();
			} else if (!newValue) {
				idleScheduler.cancel();
			}
		}));
		return store;
	}

	private async _notifyIfNeeded(model: IChatModel, info: IChatRequestNeedsInputInfo, input: IPendingInputAttention): Promise<void> {
		const sessionResource = model.sessionResource;
		// Check configuration
		const mode = this._configurationService.getValue<ChatNotificationMode>(ChatConfiguration.NotifyWindowOnConfirmation);
		if (mode === ChatNotificationMode.Off) {
			return;
		}

		// Find the widget to determine the target window
		const widget = this._chatWidgetService.getWidgetBySessionResource(getChatNotificationResource(model));
		const targetWindow = widget ? dom.getWindow(widget.domNode) : mainWindow;
		const cts = new CancellationTokenSource();
		this._activeNotifications.set(sessionResource, toDisposable(() => cts.dispose(true)));

		try {
			await this._delayForBackgroundWindow(widget?.visible === true);
			const isFocused = targetWindow.document.hasFocus();
			if (cts.token.isCancellationRequested || !this._chatService.getSession(sessionResource)?.requestNeedsInput.get() || (mode !== ChatNotificationMode.Always && isFocused)) {
				return;
			}

			const dedupeKey = getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.NeedsInput);
			input.keys.add(dedupeKey);
			const response = model.lastRequest?.response;
			const question = response?.response.value.find((part): part is IChatQuestionCarousel => part.kind === 'questionCarousel' && !part.isUsed);
			if (!isFocused) {
				await this._hostService.focus(targetWindow, {
					mode: FocusMode.Notify, notifyKey: dedupeKey, notifyTimestamp: input.timestamp, notifyEventId: input.eventId,
				});
				if (cts.token.isCancellationRequested) {
					return;
				}
			}

			const notificationTitle = info.title ? localize('chatTitle', "Session: {0}", info.title) : localize('chat.untitledChat', "Untitled Session");
			const isQuestionCarousel = !!question;
			const actionLabel = isQuestionCarousel
				? localize('openChatAction', "Open Session")
				: localize('allowAction', "Allow");

			const result = await this._hostService.showToast({
				title: sanitizeOSToastText(notificationTitle),
				body: this._getNotificationBody(sessionResource, info, isQuestionCarousel),
				actions: [actionLabel],
				dedupeKey,
				notifyTimestamp: input.timestamp,
				notifyEventId: input.eventId,
			}, cts.token);

			if (cts.token.isCancellationRequested) {
				return;
			}
			if (result.actionIndex === 0 && !isQuestionCarousel && this._confirmAllow(sessionResource)) {
				return; // skip focusing/opening chat if we successfully confirmed the tool invocation from the toast action
			}

			if (result.clicked || typeof result.actionIndex === 'number') {
				await this._hostService.focus(targetWindow, { mode: FocusMode.Force });

				const widget = await this._chatWidgetService.openSession(getChatNotificationResource(model));
				widget?.focusInput();
			}
		} finally {
			if (!cts.token.isCancellationRequested) {
				this._clearNotification(sessionResource);
			}
		}
	}

	private async _notifyIdleIfNeeded(model: IChatModel, isIdle: IObservable<boolean>, idleSince: number): Promise<void> {
		if (model.lastRequest?.response?.completionTimestamp !== idleSince || !isIdle.get() || model.requestNeedsInput.get()) {
			return;
		}
		const mode = this._configurationService.getValue<ChatNotificationMode>(ChatConfiguration.NotifyWindowOnResponseReceived);
		if (mode === ChatNotificationMode.Off) {
			return;
		}
		const widget = this._chatWidgetService.getWidgetBySessionResource(getChatNotificationResource(model));
		const targetWindow = widget ? dom.getWindow(widget.domNode) : mainWindow;
		await this._delayForBackgroundWindow(widget?.visible === true);
		if (model.lastRequest?.response?.completionTimestamp !== idleSince || !isIdle.get() || model.requestNeedsInput.get()) {
			return;
		}
		const isFocused = targetWindow.document.hasFocus();
		if (mode !== ChatNotificationMode.Always && isFocused) {
			return;
		}
		this._clearNotification(model.sessionResource);
		const cts = new CancellationTokenSource();
		this._activeNotifications.set(model.sessionResource, toDisposable(() => cts.dispose(true)));
		try {
			await showChatSessionToast(this._hostService, targetWindow, isFocused, {
				title: model.title,
				body: localize('chat.idleNotificationDetail', "Session finished."),
				action: localize('openChatAction', "Open Session"),
				dedupeKey: getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.Idle),
				timestamp: idleSince,
				eventId: model.lastRequest?.response?.completionEventId ?? model.lastRequest?.id,
			}, async () => {
				const openedWidget = await this._chatWidgetService.openSession(getChatNotificationResource(model));
				openedWidget?.focusInput();
			}, cts.token);
		} finally {
			if (!cts.token.isCancellationRequested) {
				this._clearNotification(model.sessionResource);
			}
		}
	}

	private async _delayForBackgroundWindow(isWidgetVisible: boolean): Promise<void> {
		if (isWidgetVisible && await this._hostService.hadLastFocus()) {
			return;
		}
		await timeout(this._getBackgroundNotificationDelay());
	}

	private _confirmAllow(sessionResource: URI): boolean {
		const model = this._chatService.getSession(sessionResource);
		const lastResponse = model?.lastRequest?.response;
		if (!lastResponse) {
			return false;
		}
		for (const part of lastResponse.response.value) {
			const state = part.kind === 'toolInvocation' ? part.state.get() : undefined;
			if (state?.type === IChatToolInvocation.StateKind.WaitingForConfirmation || state?.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
				state.confirm({ type: ToolConfirmKind.UserAction });
				return true;
			}
		}
		return false;
	}

	private _getNotificationBody(sessionResource: URI, info: IChatRequestNeedsInputInfo, isQuestionCarousel: boolean): string {
		if (isQuestionCarousel) {
			return localize('questionCarouselDetail', "Questions need your input.");
		}
		const terminalCommand = this._getPendingTerminalCommand(sessionResource);
		if (terminalCommand) {
			return sanitizeOSToastText(terminalCommand);
		}
		if (info.detail) {
			return sanitizeOSToastText(info.detail);
		}
		return localize('notificationDetail', "Approval needed to continue.");
	}

	private _getPendingTerminalCommand(sessionResource: URI): string | undefined {
		const model = this._chatService.getSession(sessionResource);
		const lastResponse = model?.lastRequest?.response;
		if (!lastResponse?.response?.value) {
			return undefined;
		}
		for (const part of lastResponse.response.value) {
			if (part.kind === 'toolInvocation' && part.toolSpecificData?.kind === 'terminal') {
				const state = part.state.get();
				if (state?.type !== IChatToolInvocation.StateKind.WaitingForConfirmation && state?.type !== IChatToolInvocation.StateKind.WaitingForPostApproval) {
					continue;
				}
				const terminalData = migrateLegacyTerminalToolSpecificData(part.toolSpecificData);
				return terminalData.commandLine.forDisplay ?? terminalData.commandLine.userEdited ?? terminalData.commandLine.toolEdited ?? terminalData.commandLine.original;
			}
		}
		return undefined;
	}

	private _clearNotification(sessionResource: URI): void {
		this._activeNotifications.deleteAndDispose(sessionResource);
	}
}
