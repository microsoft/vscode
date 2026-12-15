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
import { equals } from '../../../../base/common/objects.js';
import { autorun, autorunDelta, autorunIterableDelta, IObservable, IReader } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FocusMode } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ChatResponseConfirmationPart, IChatModel, IChatRequestNeedsInputInfo } from '../common/model/chatModel.js';
import { observeChatModelIsIdle } from '../common/model/chatModelIdle.js';
import { ConfirmedReason, IChatService, IChatToolInvocation, ToolConfirmKind } from '../common/chatService/chatService.js';
import { isAgentHostSessionResource } from '../common/chatSessionsService.js';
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

interface IInputIdentity {
	readonly eventId: string | undefined;
	readonly localGate?: (reason: ConfirmedReason) => void;
}

interface IPendingInputAttention extends IInputIdentity {
	readonly keys: Set<string>;
	readonly timestamp: number;
}

const pendingInputs = new WeakMap<IChatModel, Map<ChatResponseConfirmationPart | undefined, IPendingInputAttention>>();

function getInputIdentity(model: IChatModel, prompt: ChatResponseConfirmationPart | undefined, reader?: IReader): IInputIdentity {
	if (prompt?.kind === 'toolInvocation') {
		const state = prompt.state.read(reader);
		if (state.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
			return { eventId: getToolInputEventId(prompt.toolCallId, state.type) };
		}
		if (state.type === IChatToolInvocation.StateKind.WaitingForConfirmation || state.type === IChatToolInvocation.StateKind.WaitingForAuthentication) {
			const generation = state.type === IChatToolInvocation.StateKind.WaitingForConfirmation
				? state.confirmationMessages?.confirmationGeneration ?? state.confirmationGeneration
				: state.confirmationGeneration;
			if (generation !== undefined) {
				return { eventId: getToolInputEventId(prompt.toolCallId, state.type, generation) };
			}
			// Callbacks survive presentation refreshes, but are local to this invocation.
			return { eventId: undefined, localGate: state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirm : state.cancel };
		}
	}
	// Agent hosts can reuse a request ID after resolution. It identifies where to send an answer, not the occurrence.
	const eventId = (prompt?.kind === 'questionCarousel' || prompt?.kind === 'planReview') && !isAgentHostSessionResource(model.sessionResource) ? prompt.resolveId : undefined;
	return { eventId };
}

/** A visit also covers prompts seen here before a background window requested attention for them. */
export function acknowledgeChatSession(host: IHostService, resource: URI, models: Iterable<IChatModel>): void {
	const through = Date.now();
	void host.clearWindowAttention(getChatNotificationKeys(resource), through);
	const key = getChatNotificationDedupeKey(resource, ChatNotificationKind.NeedsInput);
	const ids = new Set<string>();
	for (const model of models) {
		if (!isEqual(getChatNotificationResource(model), resource)) {
			continue;
		}
		if (!model.requestNeedsInput.get()) {
			const request = model.lastRequest;
			if (request?.response?.completionTimestamp !== undefined) {
				void host.clearWindowAttention([getChatNotificationDedupeKey(resource, ChatNotificationKind.Idle)], through, request.response.completionEventId ?? request.id);
			}
			continue;
		}
		const tracked = pendingInputs.get(model);
		for (const prompt of model.lastRequest?.response?.pendingConfirmations.get() ?? []) {
			const { eventId } = getInputIdentity(model, prompt);
			if (eventId !== undefined) {
				ids.add(eventId);
			}
		}
		for (const input of tracked?.values() ?? []) {
			const previousKeys = [...input.keys].filter(candidate => candidate !== key);
			if (previousKeys.length) {
				void host.clearWindowAttention(previousKeys, input.timestamp, input.eventId);
			}
		}
	}
	for (const id of ids) {
		void host.clearWindowAttention([key], through, id);
	}
}

function getApprovalDetails(tool: IChatToolInvocation) {
	const data = tool.toolSpecificData;
	if (data?.kind === 'terminal') {
		const terminal = migrateLegacyTerminalToolSpecificData(data);
		return { commandLine: { ...terminal.commandLine }, cwd: terminal.cwd, executionTarget: terminal.executionTarget };
	}
	return data?.kind === 'input' ? { rawInput: data.rawInput } : undefined;
}

interface IChatSessionToast {
	readonly title: string | undefined;
	readonly body: string;
	readonly action: string;
	readonly dedupeKey: string;
	readonly timestamp?: number;
	readonly eventId?: string;
	readonly since?: number;
	readonly handleAction?: () => boolean;
}

/**
 * Shows a chat session's OS notification: calls for attention when its window isn't focused, and on a click focuses
 * the window and opens the session with `open`.
 */
export async function showChatSessionToast(hostService: IHostService, targetWindow: Window, isFocused: boolean, toast: IChatSessionToast, open: () => Promise<void>, token: CancellationToken): Promise<void> {
	if (token.isCancellationRequested) {
		return;
	}
	const notifyTimestamp = toast.timestamp ?? Date.now();
	if (!isFocused) {
		await hostService.focus(targetWindow, { mode: FocusMode.Notify, notifyKey: toast.dedupeKey, notifyTimestamp, notifyEventId: toast.eventId, notifySince: toast.since });
		if (token.isCancellationRequested) {
			return;
		}
	}
	const title = toast.title ? localize('chatTitle', "Session: {0}", toast.title) : localize('chat.untitledChat', "Untitled Session");
	const result = await hostService.showToast({
		title: sanitizeOSToastText(title),
		body: sanitizeOSToastText(toast.body),
		actions: [toast.action],
		dedupeKey: toast.dedupeKey,
	}, token);
	if (token.isCancellationRequested || (!result.clicked && typeof result.actionIndex !== 'number')) {
		return;
	}
	await hostService.clearWindowAttention([toast.dedupeKey], notifyTimestamp, toast.eventId);
	if (token.isCancellationRequested || (result.actionIndex === 0 && toast.handleAction?.())) {
		return;
	}
	await hostService.focus(targetWindow, { mode: FocusMode.Force });
	if (!token.isCancellationRequested) {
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
			const model = widget.viewModel.model;
			acknowledgeChatSession(this._hostService, getChatNotificationResource(model), [model]);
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
		store.add(toDisposable(() => this._clearNotification(model.sessionResource)));
		const isIdle = observeChatModelIsIdle(model);
		const watchingSince = Date.now();
		let busySince = watchingSince;
		let idleSince: number;
		const idleScheduler = store.add(new RunOnceScheduler(() => void this._notifyIdleIfNeeded(model, isIdle, idleSince, busySince), this._getIdleNotificationDelay()));
		this._trackInput(model, store);
		store.add(autorunDelta(isIdle, ({ lastValue, newValue }) => {
			// Only notify on a genuine busy -> idle transition of a response that finished
			// here, never for a model that was created idle or one replaying its history.
			const completedAt = getCompletionSince(model, watchingSince);
			if (lastValue === false && newValue === true && completedAt !== undefined) {
				idleSince = completedAt;
				idleScheduler.schedule();
			} else if (!newValue) {
				busySince = Date.now();
				idleScheduler.cancel();
			}
		}));
		return store;
	}

	private _trackInput(model: IChatModel, store: DisposableStore): void {
		const notified = new Map<ChatResponseConfirmationPart | undefined, IPendingInputAttention>();
		pendingInputs.set(model, notified);
		store.add(toDisposable(() => pendingInputs.delete(model)));
		let active: IPendingInputAttention | undefined;
		store.add(autorun(reader => {
			const info = model.requestNeedsInput.read(reader);
			if (!info && !active) {
				return;
			}
			const response = info && model.lastRequestObs.read(reader)?.response;
			const pending = response?.pendingConfirmations.read(reader) ?? [];
			const prompt = pending[0];
			const identity = getInputIdentity(model, prompt, reader);
			const key = getChatNotificationDedupeKey(getChatNotificationResource(model), ChatNotificationKind.NeedsInput);
			// A tool earlier in the response can start waiting without resolving the current prompt.
			for (const [part, input] of notified) {
				const stillPending = part === prompt ? input.eventId === identity.eventId && input.localGate === identity.localGate : part && pending.includes(part);
				if (info && stillPending) {
					continue;
				}
				notified.delete(part);
				input.keys.add(key);
				void this._hostService.clearWindowAttention([...input.keys], input.timestamp, input.eventId);
			}
			const previous = active;
			active = notified.get(prompt);
			if (previous && previous !== active) {
				this._clearNotification(model.sessionResource);
			}
			if (info && !active) {
				const started = !previous ? response?.isPendingConfirmation.read(reader)?.startedWaitingAt : undefined;
				active = { keys: new Set([key]), timestamp: started ?? Date.now(), ...identity };
				notified.set(prompt, active);
				void this._notifyIfNeeded(model, info, active, prompt);
			}
		}));
	}

	private async _notifyIfNeeded(model: IChatModel, info: IChatRequestNeedsInputInfo, input: IPendingInputAttention, prompt: ChatResponseConfirmationPart | undefined): Promise<void> {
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
			const tool = prompt?.kind === 'toolInvocation' ? prompt : undefined;
			const state = tool?.state.get();
			const canConfirm = tool && (state?.type === IChatToolInvocation.StateKind.WaitingForConfirmation || state?.type === IChatToolInvocation.StateKind.WaitingForPostApproval);
			const details = canConfirm && getApprovalDetails(tool);
			await showChatSessionToast(this._hostService, targetWindow, isFocused, {
				title: info.title,
				body: this._getNotificationBody(info, prompt),
				action: canConfirm ? localize('allowAction', "Allow") : localize('openChatAction', "Open Session"),
				handleAction: canConfirm ? () => {
					const current = tool.state.get();
					return current.type === state.type && current.confirm === state.confirm
						&& equals(current.parameters, state.parameters) && equals(current.confirmationMessages, state.confirmationMessages)
						&& equals(getApprovalDetails(tool), details) && IChatToolInvocation.confirmWith(tool, { type: ToolConfirmKind.UserAction });
				} : undefined,
				dedupeKey,
				timestamp: input.timestamp,
				eventId: input.eventId,
			}, async () => {
				const widget = await this._chatWidgetService.openSession(getChatNotificationResource(model));
				widget?.focusInput();
			}, cts.token);
		} finally {
			if (!cts.token.isCancellationRequested) {
				this._clearNotification(sessionResource);
			}
		}
	}

	private async _notifyIdleIfNeeded(model: IChatModel, isIdle: IObservable<boolean>, idleSince: number, busySince: number): Promise<void> {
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
				since: busySince,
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

	private _getNotificationBody(info: IChatRequestNeedsInputInfo, prompt: ChatResponseConfirmationPart | undefined): string {
		if (prompt?.kind === 'questionCarousel') {
			return localize('questionCarouselDetail', "Questions need your input.");
		}
		if (prompt?.kind === 'toolInvocation' && prompt.toolSpecificData?.kind === 'terminal') {
			const { commandLine } = migrateLegacyTerminalToolSpecificData(prompt.toolSpecificData);
			const command = commandLine.forDisplay ?? commandLine.userEdited ?? commandLine.toolEdited ?? commandLine.original;
			if (command) {
				return command;
			}
		}
		return info.detail || localize('notificationDetail', "Approval needed to continue.");
	}

	private _clearNotification(sessionResource: URI): void {
		this._activeNotifications.deleteAndDispose(sessionResource);
	}
}
