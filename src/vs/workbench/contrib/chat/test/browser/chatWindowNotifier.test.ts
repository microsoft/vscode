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
import { ConfirmationOption, ConfirmationOptionKind } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { FocusMode } from '../../../../../platform/native/common/native.js';
import { IChatWidget, IChatWidgetService } from '../../browser/chat.js';
import { ChatWindowNotifier } from '../../browser/chatWindowNotifier.js';
import { ConfirmedReason, IChatConfirmation, IChatResponseErrorDetails, IChatService, IChatTerminalToolInvocationData, IChatToolInputInvocationData, IChatToolInvocation, ToolConfirmKind } from '../../common/chatService/chatService.js';
import { ChatConfiguration, ChatNotificationMode } from '../../common/constants.js';
import { setChatNotificationResource } from '../../common/chatNotification.js';
import { IChatSessionAttentionService } from '../../common/sessionObserver/chatSessionObserver.js';
import { IChatModel, IChatPendingRequest, IChatProgressResponseContent, IChatRequestModel, IChatRequestNeedsInputInfo, IChatResponseModel, IResponse } from '../../common/model/chatModel.js';
import { IChatAgentResult } from '../../common/participants/chatAgents.js';
import { IHostService, IToastOptions, IToastResult } from '../../../../services/host/browser/host.js';

class TestHostService extends mock<IHostService>() {
	override readonly onDidChangeFocus = Event.None;
	override readonly onDidChangeActiveWindow = Event.None;
	override readonly onDidChangeFullScreen = Event.None;
	override hasFocus = false;
	readonly toasts: IToastOptions[] = [];
	/** When set, toasts stay open until answered with {@link answerToast}. */
	keepToastsOpen = false;
	/** When set, a cancelled toast stays open, as one whose dismissal is still on its way. */
	closeCancelledToastsLate = false;
	readonly tokens: CancellationToken[] = [];
	private readonly _openToasts: ((result: IToastResult) => void)[] = [];

	override async hadLastFocus(): Promise<boolean> {
		return true;
	}

	override async focus(_targetWindow: Window, _options?: { mode?: FocusMode }): Promise<void> { }

	override async showToast(options: IToastOptions, token: CancellationToken): Promise<IToastResult> {
		this.toasts.push(options);
		this.tokens.push(token);
		if (!this.keepToastsOpen) {
			return { supported: true, clicked: false };
		}
		const toast = new DeferredPromise<IToastResult>();
		const listener = token.onCancellationRequested(() => {
			if (this.closeCancelledToastsLate) {
				listener.dispose();
			} else {
				close({ supported: true, clicked: false });
			}
		});
		const close = (result: IToastResult) => {
			this._openToasts.splice(this._openToasts.indexOf(close), 1);
			listener.dispose();
			toast.complete(result);
		};
		this._openToasts.push(close);
		return toast.p;
	}

	/** Clicks the action button of the oldest toast that is still open. */
	answerToast(): void {
		this._openToasts[0]?.({ supported: true, clicked: true, actionIndex: 0 });
	}

	/** Closes the oldest toast that is still open without a click. */
	closeToast(): void {
		this._openToasts[0]?.({ supported: true, clicked: false });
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

function createModel(store: Pick<DisposableStore, 'add'>, id: string, options: { requestInProgress?: boolean; hasRequest?: boolean } = {}): {
	model: IChatModel;
	requestInProgress: ReturnType<typeof observableValue<boolean>>;
	requestNeedsInput: ReturnType<typeof observableValue<IChatRequestNeedsInputInfo | undefined>>;
	parts: IChatProgressResponseContent[];
	setPendingRequestCount: (count: number) => void;
	endLastResponse: (outcome?: { isCanceled?: boolean; errorDetails?: IChatResponseErrorDetails; completionTimestamp?: number | null }) => void;
} {
	const requestInProgress = observableValue<boolean>(`in-progress-${id}`, options.requestInProgress ?? true);
	const requestNeedsInput = observableValue<IChatRequestNeedsInputInfo | undefined>(`needs-input-${id}`, undefined);
	const onDidChangePendingRequests = store.add(new Emitter<void>());
	let pendingRequests: readonly IChatPendingRequest[] = [];
	const parts: IChatProgressResponseContent[] = [];
	const response = new class extends mock<IChatResponseModel>() {
		override isCanceled = false;
		override result: IChatAgentResult | undefined = undefined;
		override completionTimestamp: number | undefined = undefined;
		override readonly response = new class extends mock<IResponse>() {
			override readonly value = parts;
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
	return { model, requestInProgress, requestNeedsInput, parts, setPendingRequestCount, endLastResponse };
}

/** A tool invocation waiting for approval that records whether it was approved. */
function createPendingTool(options: { toolSpecificData?: IChatToolInvocation['toolSpecificData']; customOptions?: ConfirmationOption[]; onDidConfirm?: () => void } = {}): { tool: IChatToolInvocation; isConfirmed: () => boolean; confirmedWith: () => ConfirmedReason | undefined; skip: () => void } {
	let confirmedWith: ConfirmedReason | undefined;
	const skip = () => state.set({ type: IChatToolInvocation.StateKind.Cancelled, reason: ToolConfirmKind.Skipped, parameters: undefined }, undefined);
	const state = observableValue<IChatToolInvocation.State>('tool-state', {
		type: IChatToolInvocation.StateKind.WaitingForConfirmation,
		parameters: undefined,
		confirmationMessages: options.customOptions && { title: 'Confirm?', customOptions: options.customOptions },
		confirm: reason => {
			confirmedWith = reason;
			skip();
			options.onDidConfirm?.();
		},
	});
	const tool = new class extends mock<IChatToolInvocation>() {
		override readonly kind = 'toolInvocation';
		override readonly state = state;
		override readonly toolSpecificData = options.toolSpecificData;
		override confirmationFeedback: string | undefined = undefined;
	};
	return { tool, isConfirmed: () => !!confirmedWith, confirmedWith: () => confirmedWith, skip };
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

	/** The sessions that notifications opened, through the opener of the window. */
	let openedSessions: string[];
	setup(() => openedSessions = []);

	function createNotifier(model: IChatModel): TestHostService {
		const chatService = new TestChatService();
		chatService.chatModels.set([model], undefined);
		const host = new TestHostService();
		store.add(new TestChatWindowNotifier(
			chatService,
			new TestChatWidgetService(),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Always,
			}),
			new class extends mock<IChatSessionAttentionService>() {
				override async openSession(session: URI): Promise<void> {
					openedSessions.push(session.toString());
				}
			},
		));
		return host;
	}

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

	test('opens the session instead of allowing when several requests need review', async () => {
		const { model, requestNeedsInput, parts } = createModel(store, 'several');
		const host = createNotifier(model);
		host.keepToastsOpen = true;
		const first = createPendingTool();
		const second = createPendingTool();

		parts.push(first.tool, second.tool);
		requestNeedsInput.set({ title: 'Fix several', detail: 'Read file?' }, undefined);
		await flushNotifications();
		host.answerToast();
		await flushNotifications();

		assert.deepStrictEqual({
			toasts: host.toasts.map(toast => ({ body: toast.body, actions: toast.actions })),
			confirmed: [first.isConfirmed(), second.isConfirmed()],
			opened: openedSessions,
		}, {
			toasts: [{ body: '2 requests need your review.', actions: ['Open Session'] }],
			confirmed: [false, false],
			opened: ['test:/several'],
		});
	});

	test('notifies again for what still needs review after allowing one request', async () => {
		const { model, requestNeedsInput, parts } = createModel(store, 'sibling');
		const host = createNotifier(model);
		host.keepToastsOpen = true;
		const first = createPendingTool();
		const sibling = createPendingTool();

		parts.push(first.tool);
		requestNeedsInput.set({ title: 'Fix sibling', detail: 'Read file?' }, undefined);
		await flushNotifications();
		// The sibling asks for approval while the first toast is still showing.
		parts.push(sibling.tool);
		requestNeedsInput.set({ title: 'Fix sibling', detail: 'Write file?' }, undefined);
		host.answerToast();
		await flushNotifications();
		// Then only something that a click cannot allow remains.
		parts.push(new class extends mock<IChatConfirmation>() {
			override readonly kind = 'confirmation';
			override readonly isUsed = false;
		});
		requestNeedsInput.set({ title: 'Fix sibling', detail: 'Sign in?' }, undefined);
		host.answerToast();
		await flushNotifications();

		assert.deepStrictEqual({
			toasts: host.toasts.map(toast => ({ body: toast.body, actions: toast.actions })),
			confirmed: [first.isConfirmed(), sibling.isConfirmed()],
			opened: openedSessions,
		}, {
			toasts: [
				{ body: 'Read file?', actions: ['Allow'] },
				{ body: 'Write file?', actions: ['Allow'] },
				{ body: 'Sign in?', actions: ['Open Session'] },
			],
			confirmed: [true, true],
			opened: [],
		});
	});

	test('describes the request that waits once the notification shows', async () => {
		const { model, requestNeedsInput, parts } = createModel(store, 'changed');
		const host = createNotifier(model);
		host.keepToastsOpen = true;
		const first = createPendingTool();
		const later = createPendingTool({ onDidConfirm: () => requestNeedsInput.set(undefined, undefined) });
		const edited = createModel(store, 'edited-before');
		const editedHost = createNotifier(edited.model);

		parts.push(first.tool);
		requestNeedsInput.set({ title: 'Fix changed', detail: 'Read file?' }, undefined);
		// Before the notification shows, the first request is answered in the session and another one comes to wait.
		first.skip();
		parts.push(later.tool);
		requestNeedsInput.set({ title: 'Fix changed', detail: 'Delete file?' }, undefined);
		// A command the user has edited already is the one that an approval runs.
		edited.parts.push(createPendingTool({ toolSpecificData: { kind: 'terminal', commandLine: { original: 'ls', forDisplay: 'ls', userEdited: 'ls -la' }, language: 'sh' } }).tool);
		edited.requestNeedsInput.set({ title: 'Fix edited-before' }, undefined);
		await flushNotifications();
		host.answerToast();
		await flushNotifications();

		assert.deepStrictEqual({
			toasts: [...host.toasts, ...editedHost.toasts].map(toast => ({ body: toast.body, actions: toast.actions })),
			confirmed: later.isConfirmed(),
		}, {
			toasts: [{ body: 'Delete file?', actions: ['Allow'] }, { body: 'ls -la', actions: ['Allow'] }],
			confirmed: true,
		});
	});

	test('opens the session for an approval that asks for a choice', async () => {
		const { model, requestNeedsInput, parts } = createModel(store, 'choice');
		const host = createNotifier(model);
		host.keepToastsOpen = true;
		const review = createPendingTool({ toolSpecificData: { kind: 'agentFeedbackReviewConfirmation', options: ['Reveal Selected'] } });
		// Input that the user edited already, which the text of its confirmation no longer describes.
		const edited = createModel(store, 'edited-input');
		const editedHost = createNotifier(edited.model);
		editedHost.keepToastsOpen = true;
		const input = createPendingTool({ toolSpecificData: { kind: 'input', rawInput: { path: 'secrets.txt' }, userEdited: true } });

		parts.push(review.tool);
		requestNeedsInput.set({ title: 'Fix choice', detail: 'Reveal comments?' }, undefined);
		edited.parts.push(input.tool);
		edited.requestNeedsInput.set({ title: 'Fix edited-input', detail: 'Read notes.txt?' }, undefined);
		await flushNotifications();
		host.answerToast();
		editedHost.answerToast();
		await flushNotifications();

		assert.deepStrictEqual({
			toasts: [...host.toasts, ...editedHost.toasts].map(toast => ({ body: toast.body, actions: toast.actions })),
			confirmed: [review.isConfirmed(), input.isConfirmed()],
			opened: openedSessions,
		}, {
			toasts: [{ body: 'Reveal comments?', actions: ['Open Session'] }, { body: 'Read notes.txt?', actions: ['Open Session'] }],
			confirmed: [false, false],
			opened: ['test:/choice', 'test:/edited-input'],
		});
	});

	test('names and allows with the option that approves a confirmation offering its own', async () => {
		const single = createModel(store, 'single-option');
		const singleHost = createNotifier(single.model);
		const several = createModel(store, 'several-options');
		const severalHost = createNotifier(several.model);
		const deploy: ConfirmationOption = { id: 'Deploy', label: 'Deploy `main`', kind: ConfirmationOptionKind.Approve };
		const cancel: ConfirmationOption = { id: 'Cancel', label: 'Cancel', kind: ConfirmationOptionKind.Deny };
		const always: ConfirmationOption = { id: 'Always Deploy', label: 'Always Deploy', kind: ConfirmationOptionKind.Approve, group: 1 };
		const one = createPendingTool({ customOptions: [deploy, cancel] });
		const many = createPendingTool({ customOptions: [deploy, always, cancel] });
		// Only grants to choose from, none of which is chosen for the user.
		const grants = createModel(store, 'grants');
		const grantsHost = createNotifier(grants.model);
		const scoped = createPendingTool({ customOptions: [{ ...always, id: 'For This Session', label: 'For This Session' }, always, cancel] });

		for (const [{ requestNeedsInput, parts }, host, tool] of [[single, singleHost, one], [several, severalHost, many], [grants, grantsHost, scoped]] as const) {
			host.keepToastsOpen = true;
			parts.push(tool.tool);
			requestNeedsInput.set({ title: 'Fix', detail: 'Deploy?' }, undefined);
		}
		await flushNotifications();
		singleHost.answerToast();
		severalHost.answerToast();
		grantsHost.answerToast();
		await flushNotifications();

		const withDeploy = { type: ToolConfirmKind.UserAction, selectedButton: 'Deploy', selectedButtonKind: ConfirmationOptionKind.Approve };
		assert.deepStrictEqual({
			actions: [singleHost.toasts[0].actions, severalHost.toasts[0].actions, grantsHost.toasts[0].actions],
			confirmedWith: [one.confirmedWith(), many.confirmedWith(), scoped.confirmedWith()],
			opened: openedSessions,
		}, {
			actions: [['Deploy `main`'], ['Deploy `main`'], ['Open Session']],
			confirmedWith: [withDeploy, withDeploy, undefined],
			opened: ['test:/grants'],
		});
	});

	test('notifies once when input is needed again before the notification shows', async () => {
		const { model, requestNeedsInput } = createModel(store, 'again');
		const host = createNotifier(model);

		requestNeedsInput.set({ title: 'Fix again', detail: 'Read file?' }, undefined);
		requestNeedsInput.set(undefined, undefined);
		requestNeedsInput.set({ title: 'Fix again', detail: 'Write file?' }, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts.map(toast => toast.body), ['Write file?']);
	});

	test('does not allow a request that is no longer the one the notification described', async () => {
		const answered = createModel(store, 'answered');
		const answeredHost = createNotifier(answered.model);
		const edited = createModel(store, 'edited');
		const editedHost = createNotifier(edited.model);
		const removed = createModel(store, 'removed');
		const removedHost = createNotifier(removed.model);
		const described = createPendingTool();
		const later = createPendingTool();
		const terminalData: IChatTerminalToolInvocationData = { kind: 'terminal', commandLine: { original: 'ls' }, language: 'sh' };
		const terminal = createPendingTool({ toolSpecificData: terminalData });
		const detached = createPendingTool();
		const changed = createModel(store, 'changed-input');
		const changedHost = createNotifier(changed.model);
		const inputData: IChatToolInputInvocationData = { kind: 'input', rawInput: { path: 'notes.txt' } };
		const input = createPendingTool({ toolSpecificData: inputData });
		const commented = createModel(store, 'commented');
		const commentedHost = createNotifier(commented.model);
		const feedback = createPendingTool();

		for (const [{ requestNeedsInput, parts }, host, tool] of [[answered, answeredHost, described], [edited, editedHost, terminal], [removed, removedHost, detached], [changed, changedHost, input], [commented, commentedHost, feedback]] as const) {
			host.keepToastsOpen = true;
			parts.push(tool.tool);
			requestNeedsInput.set({ title: 'Fix', detail: 'Read file?' }, undefined);
		}
		await flushNotifications();
		// Answered in the session, where another request comes to wait.
		described.skip();
		answered.parts.push(later.tool);
		// Edited in the session to run another command.
		terminalData.commandLine.userEdited = 'rm -rf .';
		// Removed from the response.
		removed.parts.length = 0;
		// Edited in the session to be called with another input.
		inputData.rawInput = { path: 'secrets.txt' };
		// Given feedback in the session, which an approval would send along.
		feedback.tool.confirmationFeedback = 'Only this once';
		for (const host of [answeredHost, editedHost, removedHost, changedHost, commentedHost]) {
			host.answerToast();
		}
		await flushNotifications();

		assert.deepStrictEqual({
			bodies: [answeredHost, editedHost, removedHost, changedHost, commentedHost].map(host => host.toasts.map(toast => toast.body)),
			confirmed: [described.isConfirmed(), later.isConfirmed(), terminal.isConfirmed(), detached.isConfirmed(), input.isConfirmed(), feedback.isConfirmed()],
			opened: openedSessions,
		}, {
			bodies: [['Read file?'], ['ls'], ['Read file?'], ['Read file?'], ['Read file?']],
			confirmed: [false, false, false, false, false, false],
			opened: ['test:/answered', 'test:/edited', 'test:/removed', 'test:/changed-input', 'test:/commented'],
		});
	});

	test('keeps a newer notification when the one it replaced is answered late', async () => {
		const { model, requestNeedsInput, parts } = createModel(store, 'late');
		const host = createNotifier(model);
		host.keepToastsOpen = true;
		host.closeCancelledToastsLate = true;
		const tool = createPendingTool();
		parts.push(tool.tool);

		requestNeedsInput.set({ title: 'Fix late' }, undefined);
		await flushNotifications();
		requestNeedsInput.set(undefined, undefined);
		requestNeedsInput.set({ title: 'Fix late' }, undefined);
		await flushNotifications();
		// The click on the replaced notification arrives only now.
		host.answerToast();
		await flushNotifications();

		assert.deepStrictEqual({
			cancelled: host.tokens.map(token => token.isCancellationRequested),
			confirmed: tool.isConfirmed(),
			opened: openedSessions,
		}, {
			cancelled: [true, false],
			confirmed: false,
			opened: [],
		});
		host.closeToast();
	});
});
