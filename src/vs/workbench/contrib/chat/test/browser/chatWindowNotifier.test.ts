/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FocusMode } from '../../../../../platform/native/common/native.js';
import { IChatWidget, IChatWidgetService } from '../../browser/chat.js';
import { ChatWindowNotifier } from '../../browser/chatWindowNotifier.js';
import { IChatQuestionCarousel, IChatResponseErrorDetails, IChatService, IChatToolInvocation } from '../../common/chatService/chatService.js';
import { ChatConfiguration, ChatNotificationMode } from '../../common/constants.js';
import { setChatNotificationResource } from '../../common/chatNotification.js';
import { ChatResponseModelChangeReason, defaultChatResponseModelChangeReason, IChatModel, IChatPendingRequest, IChatProgressResponseContent, IChatRequestModel, IChatRequestNeedsInputInfo, IChatResponseModel, IResponse } from '../../common/model/chatModel.js';
import { IChatAgentResult } from '../../common/participants/chatAgents.js';
import { IHostService, IToastOptions, IToastResult } from '../../../../services/host/browser/host.js';

class TestHostService extends mock<IHostService>() {
	override readonly onDidChangeFocus = Event.None;
	override readonly onDidChangeActiveWindow = Event.None;
	override readonly onDidChangeFullScreen = Event.None;
	override hasFocus = false;
	readonly toasts: IToastOptions[] = [];

	override async hadLastFocus(): Promise<boolean> {
		return true;
	}

	override async focus(_targetWindow: Window, _options?: { mode?: FocusMode }): Promise<void> { }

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
	readonly widget = new class extends mock<IChatWidget>() {
		override readonly domNode = document.createElement('div');
		override readonly visible = true;
	};

	override getWidgetBySessionResource(_sessionResource: URI): IChatWidget {
		return this.widget;
	}
}

function createModel(store: Pick<DisposableStore, 'add'>, id: string, options: { requestInProgress?: boolean; hasRequest?: boolean; parts?: IChatProgressResponseContent[] } = {}): {
	model: IChatModel;
	requestInProgress: ReturnType<typeof observableValue<boolean>>;
	requestNeedsInput: ReturnType<typeof observableValue<IChatRequestNeedsInputInfo | undefined>>;
	fireResponseChange: () => void;
	setPendingRequestCount: (count: number) => void;
	endLastResponse: (outcome?: { isCanceled?: boolean; errorDetails?: IChatResponseErrorDetails; completionTimestamp?: number | null }) => void;
} {
	const requestInProgress = observableValue<boolean>(`in-progress-${id}`, options.requestInProgress ?? true);
	const requestNeedsInput = observableValue<IChatRequestNeedsInputInfo | undefined>(`needs-input-${id}`, undefined);
	const onDidChangePendingRequests = store.add(new Emitter<void>());
	const onDidChangeResponse = store.add(new Emitter<ChatResponseModelChangeReason>());
	let pendingRequests: readonly IChatPendingRequest[] = [];
	const response = new class extends mock<IChatResponseModel>() {
		override readonly onDidChange = onDidChangeResponse.event;
		override isCanceled = false;
		override result: IChatAgentResult | undefined = undefined;
		override completionTimestamp: number | undefined = undefined;
		override readonly response = new class extends mock<IResponse>() {
			override readonly value = options.parts ?? [];
		};
	};
	const lastRequest = options.hasRequest === false ? undefined : new class extends mock<IChatRequestModel>() {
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
	return { model, requestInProgress, requestNeedsInput, fireResponseChange: () => onDidChangeResponse.fire(defaultChatResponseModelChangeReason), setPendingRequestCount, endLastResponse };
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

	function createNotifier(model: IChatModel, host = new TestHostService()): TestHostService {
		const chatService = new TestChatService();
		chatService.chatModels.set([model], undefined);
		store.add(new TestChatWindowNotifier(
			chatService,
			new TestChatWidgetService(),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Always,
			}),
		));
		return host;
	}

	test('a replaced idle toast cannot cancel a newer input notification', async () => {
		const { model, endLastResponse, requestNeedsInput } = createModel(store, 'replaced');
		const pending: DeferredPromise<IToastResult>[] = [];
		const tokens: CancellationToken[] = [];
		const host = new class extends TestHostService {
			override async showToast(options: IToastOptions, token: CancellationToken): Promise<IToastResult> {
				this.toasts.push(options);
				tokens.push(token);
				const result = new DeferredPromise<IToastResult>();
				pending.push(result);
				return result.p;
			}
		};
		createNotifier(model, host);
		endLastResponse();
		await flushNotifications();
		requestNeedsInput.set({ title: model.title }, undefined);
		await flushNotifications();
		assert.strictEqual(tokens[0].isCancellationRequested, true);
		assert.strictEqual(tokens[1].isCancellationRequested, false);
		await pending[0].complete({ supported: true, clicked: false });
		await flushNotifications();
		assert.strictEqual(tokens[1].isCancellationRequested, false);
		await pending[1].complete({ supported: true, clicked: false });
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

	test('does not call the user to questions the assistant answers itself', async () => {
		const carousel = (assistantAnswers?: boolean): IChatQuestionCarousel => ({ kind: 'questionCarousel', questions: [], allowSkip: true, assistantAnswers });
		const asked = createModel(store, 'asked', { parts: [carousel()] });
		const answered = createModel(store, 'answered', { parts: [carousel(true)] });
		const mixed = createModel(store, 'mixed', { parts: [carousel(true), carousel()] });
		const toolApproval = { kind: 'toolInvocation', state: observableValue('state', { type: IChatToolInvocation.StateKind.WaitingForConfirmation }) } as unknown as IChatToolInvocation;
		const withTool = createModel(store, 'tool', { parts: [carousel(true), toolApproval] });
		const withPlan = createModel(store, 'plan', { parts: [carousel(true), { kind: 'planReview', isUsed: false } as unknown as IChatProgressResponseContent] });
		const hosts = [asked, answered, mixed, withTool, withPlan].map(({ model, requestNeedsInput, requestInProgress }) => {
			const host = createNotifier(model);
			requestNeedsInput.set({ title: model.title }, undefined);
			requestInProgress.set(false, undefined);
			return host;
		});

		await flushNotifications();

		assert.deepStrictEqual(hosts.map(host => host.toasts.map(toast => toast.dedupeKey)), [
			['chat-session:test:/asked:needsInput'],
			[],
			['chat-session:test:/mixed:needsInput'],
			['chat-session:test:/tool:needsInput'],
			['chat-session:test:/plan:needsInput'],
		]);
	});

	test('notifies when human input becomes necessary while an assistant question remains pending', async () => {
		const parts: IChatProgressResponseContent[] = [{ kind: 'questionCarousel', questions: [], allowSkip: true, assistantAnswers: true }];
		const { model, requestNeedsInput, fireResponseChange } = createModel(store, 'human-after-assistant', { parts });
		const host = createNotifier(model);
		requestNeedsInput.set({ title: model.title }, undefined);
		await flushNotifications();
		assert.strictEqual(host.toasts.length, 0);

		parts.push({ kind: 'toolInvocation', state: observableValue('state', { type: IChatToolInvocation.StateKind.WaitingForConfirmation }) } as unknown as IChatToolInvocation);
		fireResponseChange();
		await flushNotifications();
		assert.deepStrictEqual(host.toasts.map(toast => [toast.body, toast.actions]), [['Approval needed to continue.', ['Allow']]]);
		fireResponseChange();
		await flushNotifications();
		assert.strictEqual(host.toasts.length, 1);
	});
});
