/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FocusMode, IWindowFocusOptions } from '../../../../../platform/native/common/native.js';
import { IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent } from '../../browser/chat.js';
import { ChatWindowNotifier, showChatSessionToast } from '../../browser/chatWindowNotifier.js';
import { IChatResponseErrorDetails, IChatService } from '../../common/chatService/chatService.js';
import { ChatConfiguration, ChatNotificationMode } from '../../common/constants.js';
import { setChatNotificationResource } from '../../common/chatNotification.js';
import { IChatModel, IChatPendingRequest, IChatRequestModel, IChatRequestNeedsInputInfo, IChatResponseModel, IResponse } from '../../common/model/chatModel.js';
import { IChatViewModel } from '../../common/model/chatViewModel.js';
import { IChatAgentResult } from '../../common/participants/chatAgents.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IHostService, IToastOptions, IToastResult } from '../../../../services/host/browser/host.js';

class TestHostService extends mock<IHostService>() {
	constructor(override readonly onDidChangeFocus: Event<boolean> = Event.None, override readonly onDidChangeActiveWindow: Event<number> = Event.None) {
		super();
	}

	override readonly onDidChangeFullScreen = Event.None;
	override hasFocus = false;
	readonly toasts: IToastOptions[] = [];
	readonly attention: IWindowFocusOptions[] = [];
	readonly acknowledged: string[] = [];
	acknowledgedThrough: number | undefined;
	acknowledgedEvent: string | undefined;

	override async clearWindowAttention(keys: readonly string[], through?: number, eventId?: string): Promise<void> {
		this.acknowledged.push(...keys);
		this.acknowledgedThrough = through;
		this.acknowledgedEvent = eventId;
	}

	override async hadLastFocus(): Promise<boolean> {
		return true;
	}

	override async focus(_targetWindow: Window, options?: IWindowFocusOptions): Promise<void> {
		if (options?.mode === FocusMode.Notify) {
			this.attention.push(options);
		}
	}

	override async showToast(options: IToastOptions, _token: CancellationToken): Promise<IToastResult> {
		this.toasts.push(options);
		return { supported: true, clicked: false };
	}
}

class TestChatService extends mock<IChatService>() {
	override readonly chatModels = observableValue<readonly IChatModel[]>('chatModels', []);

	override getSession(sessionResource: URI): IChatModel | undefined {
		return this.chatModels.get().find(model => model.sessionResource.toString() === sessionResource.toString());
	}
}

class TestChatWidgetService extends mock<IChatWidgetService>() {
	override readonly onDidAddWidget = Event.None;
	override readonly onDidRemoveWidget = Event.None;
	override readonly onDidChangeWidgetVisibility = Event.None;
	readonly widget = new class extends mock<IChatWidget>() {
		override readonly onDidFocus = Event.None;
		override readonly onDidChangeViewModel = Event.None;
		override readonly domNode = document.createElement('div');
		override readonly visible = true;
	};

	override getAllWidgets(): readonly IChatWidget[] {
		return [this.widget];
	}

	override getWidgetBySessionResource(_sessionResource: URI): IChatWidget {
		return this.widget;
	}
}

function createModel(store: Pick<DisposableStore, 'add'>, id: string, options: { requestInProgress?: boolean; hasRequest?: boolean; questionId?: string; planId?: string } = {}): {
	model: IChatModel;
	requestInProgress: ReturnType<typeof observableValue<boolean>>;
	requestNeedsInput: ReturnType<typeof observableValue<IChatRequestNeedsInputInfo | undefined>>;
	setPendingRequestCount: (count: number) => void;
	endLastResponse: (outcome?: { isCanceled?: boolean; errorDetails?: IChatResponseErrorDetails; completionTimestamp?: number | null }) => void;
} {
	const requestInProgress = observableValue<boolean>(`in-progress-${id}`, options.requestInProgress ?? true);
	const requestNeedsInput = observableValue<IChatRequestNeedsInputInfo | undefined>(`needs-input-${id}`, undefined);
	const onDidChangePendingRequests = store.add(new Emitter<void>());
	let pendingRequests: readonly IChatPendingRequest[] = [];
	const response = new class extends mock<IChatResponseModel>() {
		override isCanceled = false;
		override result: IChatAgentResult | undefined = undefined;
		override completionTimestamp: number | undefined = undefined;
		override readonly isPendingConfirmation = constObservable(undefined);
		override readonly pendingToolInvocations = constObservable([]);
		override readonly response = new class extends mock<IResponse>() {
			override readonly value = options.planId
				? [{ kind: 'planReview' as const, resolveId: options.planId, title: 'Plan', content: '', actions: [], canProvideFeedback: false }]
				: options.questionId ? [{ kind: 'questionCarousel' as const, resolveId: options.questionId, questions: [], allowSkip: true }] : [];
		};
	};
	const lastRequest = options.hasRequest === false ? undefined : new class extends mock<IChatRequestModel>() {
		override readonly id = `request-${id}`;
		override readonly response = response;
	};
	const lastRequestObs = observableValue<IChatRequestModel | undefined>(`last-request-${id}`, lastRequest);
	const model = new class extends mock<IChatModel>() {
		override readonly sessionResource = URI.parse(`test:///${id}`);
		override readonly title = `Fix ${id}`;
		override readonly lastRequest = lastRequest;
		override readonly lastRequestObs = lastRequestObs;
		override readonly requestInProgress = requestInProgress;
		override readonly requestNeedsInput = requestNeedsInput;
		override readonly onDidChangePendingRequests = onDidChangePendingRequests.event;
		override getPendingRequests(): readonly IChatPendingRequest[] {
			return pendingRequests;
		}
	};
	const setPendingRequestCount = (count: number) => {
		pendingRequests = Array.from({ length: count }, () => new class extends mock<IChatPendingRequest>() { });
		onDidChangePendingRequests.fire();
	};
	const endLastResponse = (outcome: { isCanceled?: boolean; errorDetails?: IChatResponseErrorDetails; completionTimestamp?: number | null } = {}) => {
		response.isCanceled = outcome.isCanceled ?? false;
		response.result = outcome.errorDetails ? { errorDetails: outcome.errorDetails } : undefined;
		response.completionTimestamp = outcome.completionTimestamp === null ? undefined : outcome.completionTimestamp ?? Date.now();
		requestInProgress.set(false, undefined);
	};
	return { model, requestInProgress, requestNeedsInput, setPendingRequestCount, endLastResponse };
}

suite('ChatWindowNotifier', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestChatWindowNotifier extends ChatWindowNotifier {
		protected override _getIdleNotificationDelay(): number {
			return 0;
		}

		protected override _getBackgroundNotificationDelay(): number {
			return 0;
		}
	}

	/**
	 * Drains the chained zero-delay timers a notification passes through: the idle
	 * debounce and the background-window delay.
	 */
	async function flushNotifications(): Promise<void> {
		await timeout(0);
		await timeout(0);
		await timeout(0);
	}

	function createNotifier(model: IChatModel, widgets: IChatWidgetService = new TestChatWidgetService(), host = new TestHostService()): TestHostService {
		const chatService = new TestChatService();
		chatService.chatModels.set([model], undefined);
		store.add(new TestChatWindowNotifier(
			chatService,
			widgets,
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Always,
			}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }),
		));
		return host;
	}

	test('acknowledges the visible session when the window or the session gains focus', () => {
		const { model } = createModel(store, 'original');
		setChatNotificationResource(model, URI.parse('test:/parent#moved'));
		const changed = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const focus = store.add(new Emitter<boolean>());
		const refocus = store.add(new Emitter<void>());
		let focused = false;
		const widgets = new class extends TestChatWidgetService {
			override readonly lastFocusedWidget = upcastPartial<IChatWidget>({
				visible: true,
				onDidFocus: refocus.event,
				onDidChangeViewModel: changed.event,
				domNode: upcastPartial<HTMLElement>({ ownerDocument: upcastPartial<Document>({ hasFocus: () => focused }) }),
				viewModel: upcastPartial<IChatViewModel>({ model }),
			});
			override getAllWidgets() { return [this.lastFocusedWidget]; }
		}();
		const host = createNotifier(model, widgets, new TestHostService(focus.event));
		changed.fire({ previousSessionResource: undefined, currentSessionResource: model.sessionResource });
		focused = true;
		focus.fire(true);
		const onFocus = host.acknowledged.splice(0);
		setChatNotificationResource(model, URI.parse('test:/other'));
		changed.fire({ previousSessionResource: model.sessionResource, currentSessionResource: URI.parse('test:/other') });
		const onChange = host.acknowledged.splice(0);
		refocus.fire();
		const other = ['chat-session:test:/other:needsInput', 'chat-session:test:/other:idle', 'chat-session:test:/other:attention'];
		assert.deepStrictEqual({ onFocus, onChange, onRefocus: host.acknowledged }, {
			onFocus: ['chat-session:test:/parent#moved:needsInput', 'chat-session:test:/parent#moved:idle', 'chat-session:test:/parent#moved:attention'],
			onChange: other,
			onRefocus: other,
		});
	});

	test('revealing another visible widget with preserveFocus acknowledges only its new model', () => {
		const { model } = createModel(store, 'revealed');
		const changed = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const removed = store.add(new Emitter<IChatWidget>());
		const shown = upcastPartial<IChatWidget>({
			visible: true, onDidFocus: Event.None, onDidChangeViewModel: changed.event,
			domNode: upcastPartial<HTMLElement>({ ownerDocument: upcastPartial<Document>({ hasFocus: () => true }) }),
			viewModel: upcastPartial<IChatViewModel>({ model }),
		});
		const previous = createModel(store, 'previous').model;
		const widgets = new class extends TestChatWidgetService {
			override readonly lastFocusedWidget = { ...shown, onDidChangeViewModel: Event.None, viewModel: upcastPartial<IChatViewModel>({ model: previous }) };
			override readonly onDidRemoveWidget = removed.event;
			override getAllWidgets() { return [this.lastFocusedWidget, shown]; }
		}();
		const host = createNotifier(model, widgets);
		const event = { previousSessionResource: previous.sessionResource, currentSessionResource: model.sessionResource };
		changed.fire(event);
		removed.fire(shown);
		changed.fire(event);
		assert.deepStrictEqual(host.acknowledged, ['chat-session:test:/revealed:needsInput', 'chat-session:test:/revealed:idle', 'chat-session:test:/revealed:attention']);
	});

	test('acknowledges a revealed chat and the only visible chat in a newly active window', () => {
		const { model } = createModel(store, 'visible');
		const visibility = store.add(new Emitter<IChatWidget>());
		const activeWindow = store.add(new Emitter<number>());
		const widget = upcastPartial<IChatWidget>({
			visible: true,
			onDidFocus: Event.None, onDidChangeViewModel: Event.None,
			domNode: upcastPartial<HTMLElement>({ ownerDocument: upcastPartial<Document>({ hasFocus: () => true }) }),
			viewModel: upcastPartial<IChatViewModel>({ model }),
		});
		const visibleWidgets = [widget];
		const widgets = new class extends TestChatWidgetService {
			override readonly onDidChangeWidgetVisibility = visibility.event;
			override readonly lastFocusedWidget = upcastPartial<IChatWidget>({ visible: false, onDidFocus: Event.None });
			override getAllWidgets() { return visibleWidgets; }
		}();
		const host = createNotifier(model, widgets, new TestHostService(Event.None, activeWindow.event));
		visibility.fire(widget);
		const revealed = host.acknowledged.splice(0);
		activeWindow.fire(2);
		const activated = host.acknowledged.splice(0);
		visibleWidgets.push(upcastPartial<IChatWidget>({ visible: true, domNode: widget.domNode, viewModel: widget.viewModel }));
		activeWindow.fire(1);
		const keys = ['chat-session:test:/visible:needsInput', 'chat-session:test:/visible:idle', 'chat-session:test:/visible:attention'];
		assert.deepStrictEqual({ revealed, activated, ambiguous: host.acknowledged }, { revealed: keys, activated: keys, ambiguous: [] });
	});

	function backgroundWidgets(): TestChatWidgetService {
		const targetWindow = upcastPartial<Window & typeof globalThis>({ document: upcastPartial<Document>({ hasFocus: () => false }) });
		return new class extends TestChatWidgetService {
			override getWidgetBySessionResource(): IChatWidget {
				const defaultView = upcastPartial<Window & typeof globalThis>({ window: targetWindow });
				return upcastPartial<IChatWidget>({ visible: true, domNode: upcastPartial<HTMLElement>({ ownerDocument: upcastPartial<Document>({ defaultView }) }) });
			}
		}();
	}

	test('requests keyed attention for input and completion in a background window', async () => {
		const { model, requestNeedsInput, endLastResponse } = createModel(store, 'background', { questionId: 'question-1' });
		const host = createNotifier(model, backgroundWidgets());
		requestNeedsInput.set({ title: 'Approval' }, undefined);
		await flushNotifications();
		requestNeedsInput.set(undefined, undefined);
		endLastResponse();
		await flushNotifications();
		assert.deepStrictEqual(host.attention.map(({ notifyKey, notifyTimestamp, notifyEventId }) => [notifyKey, typeof notifyTimestamp, notifyEventId]), [
			['chat-session:test:/background:needsInput', 'number', 'question-1'],
			['chat-session:test:/background:idle', 'number', 'request-background'],
		]);
	});

	test('a delayed copy of a resolved plan review uses the same identity across windows', async () => {
		const first = createModel(store, 'plan', { planId: 'review' });
		const second = createModel(store, 'plan', { planId: 'review' });
		const editor = createNotifier(first.model, backgroundWidgets());
		const agents = createNotifier(second.model, backgroundWidgets());
		first.requestNeedsInput.set({ title: 'Plan' }, undefined);
		await flushNotifications();
		first.requestNeedsInput.set(undefined, undefined);
		second.requestNeedsInput.set({ title: 'Plan' }, undefined);
		await flushNotifications();
		assert.deepStrictEqual([editor.attention[0].notifyEventId, editor.toasts[0].notifyEventId, editor.acknowledgedEvent, agents.attention[0].notifyEventId],
			['review', 'review', 'review', 'review']);
	});

	test('a preserved request can notify again after acknowledgment with a new completion revision', async () => {
		const { model, requestInProgress, endLastResponse } = createModel(store, 'retry');
		const host = createNotifier(model, backgroundWidgets());
		const response = model.lastRequest!.response!;
		response.completionEventId = 'first';
		endLastResponse({ errorDetails: { message: 'failed' } });
		await flushNotifications();
		const first = host.toasts[0];
		await host.clearWindowAttention([first.dedupeKey!], first.notifyTimestamp, first.notifyEventId);
		requestInProgress.set(true, undefined);
		response.completionEventId = 'retry';
		endLastResponse();
		await flushNotifications();
		assert.deepStrictEqual([host.acknowledgedEvent, ...host.attention.map(item => item.notifyEventId)], ['first', 'first', 'retry']);
	});

	test('attention toasts without a provider timestamp capture one before requesting focus', async () => {
		const host = new TestHostService();
		await showChatSessionToast(host, mainWindow, false, {
			title: 'Session', body: 'Review', action: 'Open', dedupeKey: 'attention',
		}, async () => { }, CancellationToken.None);
		const timestamp = host.attention[0].notifyTimestamp;
		assert.ok(timestamp !== undefined && timestamp === host.toasts[0].notifyTimestamp);
	});

	test('resolving input after a move acknowledges the original event even after the toast closed', async () => {
		const { model, requestNeedsInput } = createModel(store, 'approval');
		const host = createNotifier(model);
		requestNeedsInput.set({ title: 'Approval' }, undefined);
		await flushNotifications();
		setChatNotificationResource(model, URI.parse('test:/parent#moved'));
		requestNeedsInput.set(undefined, undefined);
		assert.deepStrictEqual({ keys: host.acknowledged, through: host.acknowledgedThrough }, {
			keys: ['chat-session:test:/approval:needsInput', 'chat-session:test:/parent#moved:needsInput'],
			through: host.toasts[0].notifyTimestamp,
		});
	});

	test('a move during the delay retains the original, dispatched and final approval keys', async () => {
		const { model, requestNeedsInput } = createModel(store, 'original', { questionId: 'question' });
		const host = createNotifier(model, backgroundWidgets());
		requestNeedsInput.set({ title: 'Question' }, undefined);
		setChatNotificationResource(model, URI.parse('test:/dispatched'));
		await flushNotifications();
		setChatNotificationResource(model, URI.parse('test:/final'));
		requestNeedsInput.set(undefined, undefined);
		assert.deepStrictEqual({ dispatched: host.toasts[0].dedupeKey, keys: host.acknowledged, event: host.acknowledgedEvent }, {
			dispatched: 'chat-session:test:/dispatched:needsInput',
			keys: ['chat-session:test:/original:needsInput', 'chat-session:test:/dispatched:needsInput', 'chat-session:test:/final:needsInput'],
			event: 'question',
		});
	});

	test('does not notify while a queued request remains', async () => {
		const { model, requestInProgress, setPendingRequestCount } = createModel(store, 'queued');
		const host = createNotifier(model);

		setPendingRequestCount(1);
		requestInProgress.set(false, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts, []);
	});

	test('routes completion notifications to the latest destination of a moved model', async () => {
		const { model, endLastResponse } = createModel(store, 'original');
		const host = createNotifier(model);
		setChatNotificationResource(model, URI.parse('test:/parent#first-destination'));
		endLastResponse();
		setChatNotificationResource(model, URI.parse('test:/parent#current-destination'));
		await flushNotifications();
		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), ['chat-session:test:/parent#current-destination:idle']);
	});

	test('does not notify for an idle model that has never run', async () => {
		const { model } = createModel(store, 'never-ran', { requestInProgress: false, hasRequest: false });
		const host = createNotifier(model);

		await flushNotifications();

		assert.deepStrictEqual(host.toasts, []);
	});

	test('notifies when a queue is left blocked by an error or a cancellation', async () => {
		const failed = createModel(store, 'failed');
		const failedHost = createNotifier(failed.model);
		const cancelled = createModel(store, 'cancelled');
		const cancelledHost = createNotifier(cancelled.model);

		failed.setPendingRequestCount(1);
		failed.endLastResponse({ errorDetails: { message: 'boom' } });
		cancelled.setPendingRequestCount(1);
		cancelled.endLastResponse({ isCanceled: true });
		await flushNotifications();

		assert.deepStrictEqual([
			failedHost.toasts.map(toast => toast.dedupeKey),
			cancelledHost.toasts.map(toast => toast.dedupeKey),
		], [
			['chat-session:test:/failed:idle'],
			['chat-session:test:/cancelled:idle'],
		]);
	});

	test('notifies after a model becomes fully idle', async () => {
		const { model, endLastResponse } = createModel(store, 'idle');
		const host = createNotifier(model);

		endLastResponse();
		await flushNotifications();

		assert.deepStrictEqual(host.toasts, [{
			title: 'Session: Fix idle',
			body: 'Session finished.',
			actions: ['Open Session'],
			dedupeKey: 'chat-session:test:/idle:idle',
			notifyTimestamp: model.lastRequest?.response?.completionTimestamp,
			notifyEventId: 'request-idle',
		}]);
	});

	test('does not notify when a session replays history as it loads', async () => {
		const restoredWithTime = createModel(store, 'restored');
		const restoredHost = createNotifier(restoredWithTime.model);
		const restoredWithoutTime = createModel(store, 'restored-untimed');
		const restoredWithoutTimeHost = createNotifier(restoredWithoutTime.model);

		// Replaying history completes each response with the time it originally
		// finished, or with none at all when that time was never recorded.
		restoredWithTime.endLastResponse({ completionTimestamp: Date.now() - 60_000 });
		restoredWithoutTime.endLastResponse({ completionTimestamp: null });
		await flushNotifications();

		assert.deepStrictEqual([restoredHost.toasts, restoredWithoutTimeHost.toasts], [[], []]);
	});

	test('only notifies for needed input when a request ends needing input', async () => {
		const { model, requestInProgress, requestNeedsInput } = createModel(store, 'needs-input');
		const host = createNotifier(model);

		requestNeedsInput.set({ title: 'Fix needs-input' }, undefined);
		requestInProgress.set(false, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), [
			'chat-session:test:/needs-input:needsInput',
		]);
	});
});
