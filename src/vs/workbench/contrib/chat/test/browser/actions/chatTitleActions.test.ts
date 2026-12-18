/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService, IConfirmation, IConfirmationResult } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ServiceIdentifier } from '../../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IChatWidgetService, IChatWidget, IChatAccessibilityService } from '../../../browser/chat.js';
import { ChatWidget } from '../../../browser/widget/chatWidget.js';
import { IChatEditingSession, IModifiedFileEntry } from '../../../common/editing/chatEditingService.js';
import { type IChatSendRequestOptions, IChatService } from '../../../common/chatService/chatService.js';
import { IChatChangeEvent, IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';
import { IChatResponseViewModel } from '../../../common/model/chatViewModel.js';
import { ChatAgentLocation, ChatModeKind } from '../../../common/constants.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { registerChatTitleActions } from '../../../browser/actions/chatTitleActions.js';
import { MockChatWidgetService } from '../widget/mockChatWidget.js';
import { MockChatService } from '../../common/chatService/mockChatService.js';

suite('RetryChatAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	let titleActions: IDisposable;
	suiteSetup(() => titleActions = registerChatTitleActions());
	suiteTeardown(() => titleActions.dispose());

	setup(() => {
		instantiationService = store.add(new TestInstantiationService());
	});

	function createMockResponseVM(sessionResource: URI, requestId: string): IChatResponseViewModel {
		return {
			sessionResource,
			requestId,
			setVote: () => { }, // Required by isResponseVM check
		} as unknown as IChatResponseViewModel;
	}

	function createMockRequest(id: string): IChatRequestModel {
		return {
			id,
			attempt: 0,
		} as IChatRequestModel;
	}

	function createMockEditingSession(entriesModifiedByRequest: IModifiedFileEntry[]): IChatEditingSession {
		return {
			entries: observableValue('entries', entriesModifiedByRequest),
			restoreSnapshot: async (_requestId: string, _undoIndex: number | undefined) => { },
		} as unknown as IChatEditingSession;
	}

	function createMockWidget(mode: ChatModeKind, editingSession: IChatEditingSession | undefined, lastResponseItem?: IChatResponseViewModel): Partial<IChatWidget> {
		return {
			input: {
				currentModeKind: mode,
				currentLanguageModel: 'test-model',
			} as IChatWidget['input'],
			viewModel: {
				model: {
					editingSession,
				},
				getItems: () => lastResponseItem ? [lastResponseItem] : [],
			} as unknown as IChatWidget['viewModel'],
			getSelectedModelRequestOptions: () => ({
				userSelectedModelId: 'test-model',
				userSelectedModelConfiguration: {
					reasoningEffort: 'high',
				},
			}),
			getModeRequestOptions: () => ({}),
		};
	}

	function setupShortcut() {
		const sessionResource = URI.parse('test://session');
		const request = createMockRequest('last');
		const response = { ...createMockResponseVM(sessionResource, request.id), isComplete: true, response: { value: [] } };
		const changes = store.add(new Emitter<IChatChangeEvent>());
		const active = observableValue('active', false);
		const blocked = observableValue('blocked', false);
		const readOnly = observableValue('readOnly', false);
		const model = upcastPartial<IChatModel>({
			lastRequest: request, getRequests: () => [request], onDidChange: changes.event,
			hasActiveRequest: active, isInputBlocked: blocked, isReadOnly: readOnly,
		});
		const items = [response];
		const domNode = mainWindow.document.body.appendChild(mainWindow.document.createElement('button'));
		store.add(toDisposable(() => domNode.remove()));
		domNode.focus();
		const input = { isManagedSettingsRefreshBlocked: false };
		const sent: string[] = [];
		const chatService = new class extends MockChatService {
			override getSession() { return model; }
			override async resendRequest(target: IChatRequestModel, _options?: IChatSendRequestOptions, _preserveId?: boolean, canRetry?: () => boolean) {
				await Promise.resolve();
				if (canRetry && !canRetry()) {
					return;
				}
				sent.push(target.id);
				changes.fire({ kind: 'addRequest', request: target });
			}
		};
		const accessibility = upcastPartial<IChatAccessibilityService>({ acceptRequest: () => { sent.push('announced'); } });
		const widget: IChatWidget = Object.create(ChatWidget.prototype, {
			domNode: { value: domNode },
			viewModel: { value: { sessionResource, model, getItems: () => items } },
			input: { value: input },
			location: { value: ChatAgentLocation.Chat },
			chatService: { value: chatService },
			chatAccessibilityService: { value: accessibility },
			getSelectedModelRequestOptions: { value: () => ({}) },
			getModeRequestOptions: { value: () => ({}) },
		});
		instantiationService.set(IHostService, upcastPartial<IHostService>({ hasFocus: true }));
		instantiationService.set(IChatWidgetService, new class extends MockChatWidgetService {
			override getAllWidgets() { return [widget]; }
			override getWidgetBySessionResource() { return widget; }
		});
		instantiationService.set(IChatService, chatService);
		instantiationService.set(IChatAccessibilityService, accessibility);
		instantiationService.set(IConfigurationService, new TestConfigurationService());
		instantiationService.set(IDialogService, upcastPartial<IDialogService>({}));
		const command = CommandsRegistry.getCommand('workbench.action.chat.retry')!;
		return { retry: (...args: unknown[]) => command.handler(instantiationService, ...args), sent, active, blocked, readOnly, response, items, domNode, input };
	}

	test('a shortcut reruns only the focused chat and announces the replacement', async () => {
		const { retry, sent, domNode } = setupShortcut();
		await retry();
		domNode.blur();
		await retry();
		assert.deepStrictEqual(sent, ['last', 'announced']);
	});

	test('a stale explicit response never retries the focused last row', async () => {
		const { retry, sent, response } = setupShortcut();
		await retry(createMockResponseVM(response.sessionResource, 'older'));
		assert.deepStrictEqual(sent, []);
	});

	test('the shortcut ignores incomplete, stale and empty transcripts', async () => {
		const { retry, response, items, sent } = setupShortcut();
		response.isComplete = false;
		await retry();
		response.isComplete = true;
		response.requestId = 'older';
		await retry();
		items.pop();
		await retry();
		assert.deepStrictEqual(sent, []);
	});

	test('the shortcut ignores a notification without a Retry footer', async () => {
		const { retry, response, sent } = setupShortcut();
		Object.assign(response.response, { value: [{ kind: 'systemNotification', renderInlineTiming: true, content: new MarkdownString('Done') }] });
		await retry();
		assert.deepStrictEqual(sent, []);
	});

	test('the shortcut ignores active, blocked and read-only sessions', async () => {
		const { retry, active, blocked, readOnly, sent } = setupShortcut();
		for (const state of [active, blocked, readOnly]) {
			state.set(true, undefined);
			await retry();
			state.set(false, undefined);
		}
		assert.deepStrictEqual(sent, []);
	});

	test('a managed settings refresh starting during resend prevents mutation and announcement', async () => {
		const { retry, input, sent } = setupShortcut();
		const pending = retry();
		input.isManagedSettingsRefreshBlocked = true;
		await pending;
		assert.deepStrictEqual(sent, []);
	});

	test('retry action should not throw when using accessor synchronously', async () => {
		const sessionResource = URI.parse('test://session');
		const requestId = 'test-request-1';
		const mockRequest = createMockRequest(requestId);
		const mockResponse = createMockResponseVM(sessionResource, requestId);

		const editingSession = createMockEditingSession([]);
		const mockWidget = createMockWidget(ChatModeKind.Edit, editingSession, mockResponse);

		// Mock chat model
		const mockChatModel: Partial<IChatModel> = {
			getRequests: () => [mockRequest as IChatRequestModel],
		};

		// Create MockChatWidgetService with widget lookup override
		const mockChatWidgetService = new class extends MockChatWidgetService {
			override getWidgetBySessionResource(_resource: URI) {
				return mockWidget as IChatWidget;
			}
		};

		let resendCalled = false;
		let resendOptions: IChatSendRequestOptions | undefined;
		const mockChatService = new class extends MockChatService {
			override getSession(_sessionResource: URI) {
				return mockChatModel as IChatModel;
			}
			override async resendRequest(_request: IChatRequestModel, options?: IChatSendRequestOptions) {
				resendCalled = true;
				resendOptions = options;
			}
		};

		const mockConfigService = new TestConfigurationService();
		await mockConfigService.setUserConfiguration('chat.editing.confirmEditRequestRetry', false);

		const mockDialogService = new class extends mock<IDialogService>() {
			override async confirm(_confirmation: IConfirmation): Promise<IConfirmationResult> {
				return { confirmed: true };
			}
		};

		let acceptRequestCalled = false;
		const mockChatAccessibilityService = new class extends mock<IChatAccessibilityService>() {
			override acceptRequest(_resource: URI) {
				acceptRequestCalled = true;
			}
		};

		// Use set() instead of stub() for more direct service registration
		instantiationService.set(IChatWidgetService, mockChatWidgetService);
		instantiationService.set(IChatService, mockChatService);
		instantiationService.set(IConfigurationService, mockConfigService);
		instantiationService.set(IDialogService, mockDialogService);
		instantiationService.set(IChatAccessibilityService, mockChatAccessibilityService);

		// Get the action handler
		const commandHandler = CommandsRegistry.getCommand('workbench.action.chat.retry')?.handler;
		assert.ok(commandHandler, 'Command handler should be registered');

		// Run the action with the instantiation service acting as accessor
		await commandHandler(instantiationService, mockResponse);

		assert.ok(resendCalled, 'resendRequest should have been called');
		assert.strictEqual(resendOptions?.userSelectedModelId, 'test-model');
		assert.deepStrictEqual(resendOptions?.userSelectedModelConfiguration, { reasoningEffort: 'high' });
		assert.ok(acceptRequestCalled, 'acceptRequest should have been called');
	});

	test('retry action should work with confirmation dialog (accessor used after await)', async () => {
		const sessionResource = URI.parse('test://session');
		const requestId = 'test-request-1';
		const mockRequest = createMockRequest(requestId);
		const mockResponse = createMockResponseVM(sessionResource, requestId);

		// Create an entry that was modified by this request to trigger confirmation
		const modifiedEntry: IModifiedFileEntry = {
			modifiedURI: URI.parse('test://file.ts'),
			lastModifyingRequestId: requestId,
		} as IModifiedFileEntry;

		const editingSession = createMockEditingSession([modifiedEntry]);
		const mockWidget = createMockWidget(ChatModeKind.Edit, editingSession, mockResponse);

		// Mock chat model
		const mockChatModel: Partial<IChatModel> = {
			getRequests: () => [mockRequest as IChatRequestModel],
		};

		// Create MockChatWidgetService with widget lookup override
		const mockChatWidgetService = new class extends MockChatWidgetService {
			override getWidgetBySessionResource(_resource: URI) {
				return mockWidget as IChatWidget;
			}
		};

		let resendCalled = false;
		let resendOptions: IChatSendRequestOptions | undefined;
		const mockChatService = new class extends MockChatService {
			override getSession(_sessionResource: URI) {
				return mockChatModel as IChatModel;
			}
			override async resendRequest(_request: IChatRequestModel, options?: IChatSendRequestOptions) {
				resendCalled = true;
				resendOptions = options;
			}
		};

		// Enable confirmation dialog - this will trigger an await
		const mockConfigService = new TestConfigurationService();
		await mockConfigService.setUserConfiguration('chat.editing.confirmEditRequestRetry', true);

		let dialogShown = false;
		const mockDialogService = new class extends mock<IDialogService>() {
			override async confirm(_confirmation: IConfirmation): Promise<IConfirmationResult> {
				dialogShown = true;
				// Simulate async delay that would happen in real dialog
				await new Promise(resolve => setTimeout(resolve, 10));
				return { confirmed: true, checkboxChecked: false };
			}
		};

		let acceptRequestCalled = false;
		const mockChatAccessibilityService = new class extends mock<IChatAccessibilityService>() {
			override acceptRequest(_resource: URI) {
				acceptRequestCalled = true;
			}
		};

		// Use set() for more direct service registration
		instantiationService.set(IChatWidgetService, mockChatWidgetService);
		instantiationService.set(IChatService, mockChatService);
		instantiationService.set(IConfigurationService, mockConfigService);
		instantiationService.set(IDialogService, mockDialogService);
		instantiationService.set(IChatAccessibilityService, mockChatAccessibilityService);

		// Get the action handler
		const commandHandler = CommandsRegistry.getCommand('workbench.action.chat.retry')?.handler;
		assert.ok(commandHandler, 'Command handler should be registered');

		// Create a strict accessor that throws when used after dispose
		// This simulates the behavior of the real ServicesAccessor which becomes
		// invalid after the synchronous portion of the action handler
		let disposed = false;
		const strictAccessor = {
			get<T>(id: ServiceIdentifier<T>): T {
				if (disposed) {
					throw new Error(`Accessor was used after being disposed. Tried to get service: ${id.toString()}`);
				}
				return instantiationService.get(id);
			}
		};

		// Create a wrapper that disposes the accessor after the first await
		// by wrapping the dialog service
		const originalConfirm = mockDialogService.confirm.bind(mockDialogService);
		mockDialogService.confirm = async (confirmation: IConfirmation): Promise<IConfirmationResult> => {
			const result = await originalConfirm(confirmation);
			// Mark accessor as disposed after the await, simulating real behavior
			disposed = true;
			return result;
		};

		// Run the action - this should throw if accessor is used after the confirm await
		let threwError = false;
		let errorMessage = '';
		try {
			await commandHandler(strictAccessor, mockResponse);
		} catch (e) {
			threwError = true;
			errorMessage = (e as Error).message;
		}

		assert.ok(dialogShown, 'Dialog should have been shown');

		// The bug is that accessor.get(IChatAccessibilityService) is called after the await
		// This test should fail until the bug is fixed
		if (threwError) {
			assert.fail(`Action threw an error because accessor was used after await: ${errorMessage}`);
		}

		assert.ok(resendCalled, 'resendRequest should have been called');
		assert.strictEqual(resendOptions?.userSelectedModelId, 'test-model');
		assert.deepStrictEqual(resendOptions?.userSelectedModelConfiguration, { reasoningEffort: 'high' });
		assert.ok(acceptRequestCalled, 'acceptRequest should have been called');
	});
});
