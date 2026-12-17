/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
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
import { IChatEditingSession, IModifiedFileEntry } from '../../../common/editing/chatEditingService.js';
import { type IChatSendRequestOptions, IChatService } from '../../../common/chatService/chatService.js';
import { IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';
import { IChatResponseViewModel, IChatScheduledRequestViewModel } from '../../../common/model/chatViewModel.js';
import { ChatModeKind } from '../../../common/constants.js';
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

	function createMockResponseVM(sessionResource: URI, requestId: string, isComplete = true): IChatResponseViewModel {
		return {
			sessionResource,
			requestId,
			isComplete,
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
				sessionResource: lastResponseItem?.sessionResource,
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

	function setupRetry(response?: IChatResponseViewModel, busy = false, editingSession?: IChatEditingSession) {
		const domNode = mainWindow.document.body.appendChild(mainWindow.document.createElement('button'));
		store.add(toDisposable(() => domNode.remove()));
		domNode.focus();
		const widget = upcastPartial<IChatWidget>({ ...createMockWidget(editingSession ? ChatModeKind.Edit : ChatModeKind.Ask, editingSession, response), domNode });
		const requests = [createMockRequest('first'), createMockRequest('last')];
		const resent: string[] = [];
		instantiationService.set(IHostService, upcastPartial<IHostService>({ hasFocus: true }));
		instantiationService.set(IChatWidgetService, new class extends MockChatWidgetService {
			override getAllWidgets() {
				return [widget];
			}
			override getWidgetBySessionResource(resource: URI) {
				return isEqual(resource, response?.sessionResource) ? widget : undefined;
			}
		});
		instantiationService.set(IChatService, new class extends MockChatService {
			override getSession(resource: URI) {
				return isEqual(resource, response?.sessionResource) ? upcastPartial<IChatModel>({
					getRequests: () => requests,
					requestInProgress: observableValue('requestInProgress', busy),
				}) : undefined;
			}
			override async resendRequest(request: IChatRequestModel) {
				resent.push(request.id);
			}
		});
		instantiationService.set(IConfigurationService, new TestConfigurationService());
		instantiationService.set(IDialogService, upcastPartial<IDialogService>({}));
		instantiationService.set(IChatAccessibilityService, upcastPartial<IChatAccessibilityService>({ acceptRequest: () => { } }));
		const command = CommandsRegistry.getCommand('workbench.action.chat.retry')!;
		return { domNode, widget, requests, resent, retry: (...args: unknown[]) => command.handler(instantiationService, ...args) };
	}

	const session = URI.parse('test://session');

	test('ignores trailing scheduled rows and fully rolled-back requests', async () => {
		const response = createMockResponseVM(session, 'first');
		const { retry, resent, requests, widget } = setupRetry(response);
		requests[1] = { ...requests[1], shouldBeRemovedOnSend: { requestId: 'last' } };
		widget.viewModel!.getItems = () => [response, upcastPartial<IChatScheduledRequestViewModel>({})];
		await retry();
		assert.deepStrictEqual(resent, ['first']);
	});

	test('does not resend when a newer request arrives during snapshot restore', async () => {
		const editingSession = createMockEditingSession([]);
		const { retry, resent, requests } = setupRetry(createMockResponseVM(session, 'last'), false, editingSession);
		editingSession.restoreSnapshot = async () => { requests.push(createMockRequest('new')); };
		await retry();
		assert.deepStrictEqual([requests.at(-1)?.id, resent], ['new', []]);
	});

	test('without arguments retries the last complete response in the focused chat', async () => {
		const { retry, resent } = setupRetry(createMockResponseVM(URI.parse('test://session'), 'last'));
		await retry();
		assert.deepStrictEqual(resent, ['last']);
	});

	test('an explicit response takes precedence over the last response', async () => {
		const resource = URI.parse('test://session');
		const { retry, resent } = setupRetry(createMockResponseVM(resource, 'last'));
		await retry(createMockResponseVM(resource, 'first'));
		assert.deepStrictEqual(resent, ['first']);
	});

	test('does not fall back to another session or a previously focused chat', async () => {
		const { retry, resent, domNode } = setupRetry(createMockResponseVM(URI.parse('test://session'), 'last'));
		await retry({ sessionResource: URI.parse('test://other') });
		instantiationService.set(IHostService, upcastPartial<IHostService>({ hasFocus: false }));
		await retry();
		instantiationService.set(IHostService, upcastPartial<IHostService>({ hasFocus: true }));
		domNode.blur();
		await retry();
		assert.deepStrictEqual(resent, []);
	});

	for (const [state, response, busy] of [
		['empty', undefined, false],
		['streaming', createMockResponseVM(session, 'last', false), false],
		['busy', createMockResponseVM(session, 'last'), true],
		['showing a stale response', createMockResponseVM(session, 'first'), false],
	] as const) {
		test(`without arguments does nothing when the chat is ${state}`, async () => {
			const { retry, resent } = setupRetry(response, busy);
			await retry();
			assert.deepStrictEqual(resent, []);
		});
	}

	test('retry action should not throw when using accessor synchronously', async () => {
		const sessionResource = URI.parse('test://session');
		const requestId = 'test-request-1';
		const mockRequest = createMockRequest(requestId);
		const mockResponse = createMockResponseVM(sessionResource, requestId);

		const editingSession = createMockEditingSession([]);
		const mockWidget = createMockWidget(ChatModeKind.Edit, editingSession, mockResponse);

		// Mock chat model
		const mockChatModel: Partial<IChatModel> = {
			requestInProgress: observableValue('requestInProgress', false),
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

		const laterRequest = createMockRequest('later');
		const modifiedEntry: IModifiedFileEntry = {
			modifiedURI: URI.parse('test://file.ts'),
			lastModifyingRequestId: laterRequest.id,
		} as IModifiedFileEntry;

		const editingSession = createMockEditingSession([modifiedEntry]);
		const mockWidget = createMockWidget(ChatModeKind.Edit, editingSession, mockResponse);

		// Mock chat model
		const mockChatModel: Partial<IChatModel> = {
			requestInProgress: observableValue('requestInProgress', false),
			getRequests: () => [mockRequest, laterRequest],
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
