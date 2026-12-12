/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY, COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, IManagedSettingsService, NullManagedSettingsService, TemporaryDefaultToLocalHarnessSettingId } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IAgentsModeService, NullAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { AccountPolicyGateState, IAccountPolicyGateService } from '../../../../../services/policies/common/accountPolicyService.js';
import { spy, stub, useFakeTimers } from 'sinon';
import { DeferredPromise, disposableTimeout, installFakeRunWhenIdle, raceTimeout, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { createTestArtifactRequestPresentation } from '../../../../../../platform/artifactIntegrations/test/common/artifactIntegrationTestUtils.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { ManagedSettingsData } from '../../../../../../base/common/policy.js';
import { autorun, constObservable, ISettableObservable, observableValue, transaction, waitForState } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mockObject, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { assertSnapshot } from '../../../../../../base/test/common/snapshot.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { nullDocumentDiff } from '../../../../../../editor/common/diff/documentDiffProvider.js';
import { MessageKind } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../../platform/files/test/common/inMemoryFileService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { CloudSandboxSessionTrace } from '../../../common/cloudSandboxSessionTrace.js';
import { IStorageService, StorageScope, WillSaveStateReason } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ClassifiedEvent, IGDPRProperty, OmitMetadata, StrictPropertyCheck } from '../../../../../../platform/telemetry/common/gdprTypings.js';
import { IUserDataProfilesService, toUserDataProfile } from '../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { NullWorkbenchAssignmentService } from '../../../../../services/assignment/test/common/nullAssignmentService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IExtensionService, nullExtensionDescription } from '../../../../../services/extensions/common/extensions.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { IWorkspaceEditingService } from '../../../../../services/workspaces/common/workspaceEditing.js';
import { InMemoryTestFileService, mock, TestChatEntitlementService, TestContextService, TestExtensionService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IMcpService } from '../../../../mcp/common/mcpTypes.js';
import { TestMcpService } from '../../../../mcp/test/common/testMcpService.js';
import { AgentHostCompletionReferenceKind, ChatPasteAttachmentMetadata, IChatRequestVariableEntry, toAgentHostCompletionVariableEntry, toPasteVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { IChatVariablesService } from '../../../common/attachments/chatVariables.js';
import { IChatDebugService } from '../../../common/chatDebugService.js';
import { ChatDebugServiceImpl } from '../../../common/chatDebugServiceImpl.js';
import { ChatRequestQueueKind, ChatSendResult, IChatFollowup, IChatModelReference, IChatProgress, IChatRequestAcceptedEvent, IChatService, IChatUserActionEvent, ResponseModelState, IRemotePendingRequest } from '../../../common/chatService/chatService.js';
import { backfillTransferredModel, backfillRestoredPickerState, ChatService, rekeyIntendedModel } from '../../../common/chatService/chatServiceImpl.js';
import { ChatOpenDiagnosticsService, IChatOpenDiagnosticsService } from '../../../common/chatOpenDiagnosticsService.js';
import { IIntendedModelSelection, ModelSelectionReason } from '../../../common/modelSelection.js';
import { ChatServiceTelemetry } from '../../../common/chatService/chatServiceTelemetry.js';
import { defaultRemoteChatHistoryScheduler, IRemoteChatHistoryScheduler } from '../../../common/chatService/remoteChatSessionRestorer.js';
import { ChatRequestOriginKind } from '../../../common/chatRequestOrigin.js';
import { ChatAgentLocation, ChatModeKind } from '../../../common/constants.js';
import { ChatEditingSessionState, IChatEditingService, IChatEditingSession, IModifiedFileEntry, ModifiedFileEntryState } from '../../../common/editing/chatEditingService.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../../common/languageModels.js';
import { ChatModel, IChatModel, IChatRequestModeInfo, ISerializableChatData, ISerializableChatModelInputState } from '../../../common/model/chatModel.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ChatSessionOperationLog } from '../../../common/model/chatSessionOperationLog.js';
import { IChatSessionIndex } from '../../../common/model/chatSessionStore.js';
import { getChatSessionType, LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { ChatViewModel, isPendingDividerVM, isRequestVM, isResponseVM } from '../../../common/model/chatViewModel.js';
import { ChatAgentService, IChatAgent, IChatAgentData, IChatAgentImplementation, IChatAgentRequest, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ChatSlashCommandService, IChatSlashCommandService } from '../../../common/participants/chatSlashCommands.js';
import { IConfiguredHooksInfo, ICustomAgent, IPromptsService } from '../../../common/promptSyntax/service/promptsService.js';
import { ILanguageModelToolsService, ToolDataSource } from '../../../common/tools/languageModelToolsService.js';
import { MockChatVariablesService } from '../mockChatVariables.js';
import { MockPromptsService } from '../promptSyntax/service/mockPromptsService.js';
import { MockLanguageModelToolsService } from '../tools/mockLanguageModelToolsService.js';
import { MockChatService } from './mockChatService.js';
import { ChatSessionOptionsMap, IChatSession, IChatSessionContentProvider, IChatSessionHistoryItem, IChatSessionItem, IChatSessionServerRequest, IChatSessionsService, SessionType } from '../../../common/chatSessionsService.js';
import { IChatSessionHistoryStatus } from '../../../../../../platform/chat/common/chatSessionHistory.js';
import { MockChatSessionsService } from '../mockChatSessionsService.js';
import { AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING, COPILOT_SKILL_URI_SCHEME, TROUBLESHOOT_SKILL_PATH } from '../../../common/promptSyntax/promptTypes.js';
import { ChatRequestDynamicVariablePart, ChatRequestSlashPromptPart } from '../../../common/requestParser/chatParserTypes.js';
import { NullLanguageModelsService } from '../languageModels.js';
import { ICanvasContext } from '../../../../canvases/common/canvas.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';

const chatAgentWithUsedContextId = 'ChatProviderWithUsedContext';
const chatAgentWithUsedContext: IChatAgent = {
	id: chatAgentWithUsedContextId,
	name: chatAgentWithUsedContextId,
	extensionId: nullExtensionDescription.identifier,
	extensionVersion: undefined,
	publisherDisplayName: '',
	extensionPublisherId: '',
	extensionDisplayName: '',
	locations: [ChatAgentLocation.Chat],
	modes: [ChatModeKind.Ask],
	metadata: {},
	slashCommands: [],
	disambiguation: [],
	async invoke(request, progress, history, token) {
		progress([{
			documents: [
				{
					uri: URI.file('/test/path/to/file'),
					version: 3,
					ranges: [
						new Range(1, 1, 2, 2)
					]
				}
			],
			kind: 'usedContext'
		}]);

		return { metadata: { metadataKey: 'value' } };
	},
	async provideFollowups(sessionId, token) {
		return [{ kind: 'reply', message: 'Something else', agentId: '', tooltip: 'a tooltip' } satisfies IChatFollowup];
	},
};

const chatAgentWithMarkdownId = 'ChatProviderWithMarkdown';
const chatAgentWithMarkdown: IChatAgent = {
	id: chatAgentWithMarkdownId,
	name: chatAgentWithMarkdownId,
	extensionId: nullExtensionDescription.identifier,
	extensionVersion: undefined,
	publisherDisplayName: '',
	extensionPublisherId: '',
	extensionDisplayName: '',
	locations: [ChatAgentLocation.Chat],
	modes: [ChatModeKind.Ask],
	metadata: {},
	slashCommands: [],
	disambiguation: [],
	async invoke(request, progress, history, token) {
		progress([{ kind: 'markdownContent', content: new MarkdownString('test') }]);
		return { metadata: { metadataKey: 'value' } };
	},
	async provideFollowups(sessionId, token) {
		return [];
	},
};

function getAgentData(id: string): IChatAgentData {
	return {
		name: id,
		id: id,
		extensionId: nullExtensionDescription.identifier,
		extensionVersion: undefined,
		extensionPublisherId: '',
		publisherDisplayName: '',
		extensionDisplayName: '',
		locations: [ChatAgentLocation.Chat],
		modes: [ChatModeKind.Ask],
		metadata: {},
		slashCommands: [],
		disambiguation: [],
	};
}

suite('ChatService', () => {
	const testDisposables = new DisposableStore();

	let instantiationService: TestInstantiationService;
	let testFileService: InMemoryTestFileService;
	let editingSessionEntries: ISettableObservable<readonly IModifiedFileEntry[]>;
	let slashCommandService: ChatSlashCommandService;
	let editingSessionState: ISettableObservable<ChatEditingSessionState>;

	let chatAgentService: IChatAgentService;
	const testServices: ChatService[] = [];

	/**
	 * Ensure we wait for model disposals from all created ChatServices
	 */
	function createChatService(): ChatService {
		const service = testDisposables.add(instantiationService.createInstance(ChatService));
		testServices.push(service);
		return service;
	}

	test('canceling sandbox migration prevents send, queue and retry without removing history', async () => {
		let cancel = false;
		instantiationService.stub(IChatSessionsService, new class extends MockChatSessionsService {
			override confirmLegacySandboxMigration() { return cancel ? Promise.resolve(false) : undefined; }
		}());
		const service = createChatService();
		const model = startSessionModel(service).object;
		const initial = await service.sendRequest(model.sessionResource, 'history');
		ChatSendResult.assertSent(initial);
		await initial.data.responseCompletePromise;
		const original = model.getRequests()[0];
		cancel = true;
		const send = await service.sendRequest(model.sessionResource, 'follow-up');
		const queue = await service.sendRequest(model.sessionResource, 'queued', { queue: ChatRequestQueueKind.Queued });
		await service.resendRequest(original);
		assert.deepStrictEqual([send.kind, queue.kind, model.getPendingRequests().length, model.getRequests().map(r => r.id)], ['rejected', 'rejected', 0, [original.id]]);
	});

	function startSessionModel(service: IChatService, location: ChatAgentLocation = ChatAgentLocation.Chat): IChatModelReference {
		const ref = testDisposables.add(service.startNewLocalSession(location));
		return ref;
	}

	async function getOrRestoreModel(service: IChatService, resource: URI): Promise<IChatModel | undefined> {
		const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
		if (!ref) {
			return undefined;
		}
		return testDisposables.add(ref).object;
	}

	setup(async () => {
		instantiationService = testDisposables.add(new TestInstantiationService(new ServiceCollection(
			[IChatVariablesService, new MockChatVariablesService()],
			[IWorkbenchAssignmentService, new NullWorkbenchAssignmentService()],
			[IMcpService, new TestMcpService()],
			[IPromptsService, new MockPromptsService()],
			[ILanguageModelToolsService, testDisposables.add(new MockLanguageModelToolsService())]
		)));
		instantiationService.stub(IStorageService, testDisposables.add(new TestStorageService()));
		instantiationService.stub(IChatEntitlementService, new TestChatEntitlementService());
		instantiationService.stub(IManagedSettingsService, new NullManagedSettingsService());
		instantiationService.stub(IAccountPolicyGateService, { _serviceBrand: undefined, gateInfo: { state: AccountPolicyGateState.Inactive }, onDidChangeGateInfo: Event.None, whenInitialized: async () => { } });
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IUserDataProfilesService, { defaultProfile: toUserDataProfile('default', 'Default', URI.file('/test/userdata'), URI.file('/test/cache')) });
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IExtensionService, new TestExtensionService());
		const contextKeyService = testDisposables.add(new MockContextKeyService());
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IViewsService, new TestExtensionService());
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IAgentsModeService, new NullAgentsModeService());
		slashCommandService = testDisposables.add(instantiationService.createInstance(ChatSlashCommandService));
		instantiationService.stub(IChatSlashCommandService, slashCommandService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(ICommandService, { executeCommand: async () => undefined });
		instantiationService.stub(IChatService, new MockChatService());
		instantiationService.stub(IChatSessionsService, new MockChatSessionsService());
		instantiationService.stub(IAgentHostConnectionsService, { resolveSessionResourceIdentity: () => undefined });
		instantiationService.stub(ILanguageModelsService, new NullLanguageModelsService());
		instantiationService.stub(IEnvironmentService, { workspaceStorageHome: URI.file('/test/path/to/workspaceStorage') });
		instantiationService.stub(ILifecycleService, { onWillShutdown: Event.None });
		instantiationService.stub(IWorkspaceEditingService, { onDidEnterWorkspace: Event.None });
		instantiationService.stub(IChatDebugService, testDisposables.add(new ChatDebugServiceImpl(new TestConfigurationService(), contextKeyService)));
		instantiationService.stub(IChatOpenDiagnosticsService, testDisposables.add(new ChatOpenDiagnosticsService(new NullLogService())));
		editingSessionEntries = observableValue('editingSessionEntries', []);
		editingSessionState = observableValue('editingSessionState', ChatEditingSessionState.Idle);
		instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() {
			override startOrContinueGlobalEditingSession(): IChatEditingSession {
				return {
					state: editingSessionState,
					requestDisablement: observableValue('requestDisablement', []),
					entries: editingSessionEntries,
					dispose: () => { }
				} as unknown as IChatEditingSession;
			}
		});

		// Configure test file service with tracking and in-memory storage
		testFileService = testDisposables.add(new InMemoryTestFileService());
		instantiationService.stub(IFileService, testFileService);

		chatAgentService = testDisposables.add(instantiationService.createInstance(ChatAgentService));
		instantiationService.stub(IChatAgentService, chatAgentService);

		const agent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent('testAgent', { ...getAgentData('testAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgent(chatAgentWithUsedContextId, getAgentData(chatAgentWithUsedContextId)));
		testDisposables.add(chatAgentService.registerAgent(chatAgentWithMarkdownId, getAgentData(chatAgentWithMarkdownId)));
		testDisposables.add(chatAgentService.registerAgentImplementation('testAgent', agent));
		chatAgentService.updateAgent('testAgent', {});
	});

	teardown(async () => {
		testDisposables.clear();
		await Promise.all(testServices.map(s => s.waitForModelDisposals()));
		testServices.length = 0;
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const [policyKey, policyValue] of [
		['permissions.deny', '[]'],
		['permissions.ask', '["Shell"]'],
		['permissions.allow', '["Shell"]'],
		['permissions.defaultMode', 'manual'],
		['permissions.disableBypassPermissionsMode', 'disable'],
		['permissions.disableAssistedPermissionsMode', true],
		['sandbox.enabled', false],
		['sandbox.allowBypass', false],
		['sandbox.sandboxMcpServers', true],
	] as const) {
		test(`${policyKey}=${policyValue} unblocks Local after non-empty deny rules are removed`, async () => {
			const changes = testDisposables.add(new Emitter<void>());
			let settings: ManagedSettingsData = { 'permissions.deny': '["Shell"]' };
			instantiationService.stub(IManagedSettingsService, {
				_serviceBrand: undefined, onDidChangeManagedSettings: changes.event,
				getManagedSettingValue: key => settings[key],
				getManagedSettings: () => settings,
			});
			const service = createChatService();
			const model = startSessionModel(service).object;
			const before = model.isInputBlocked.get();
			settings = { [policyKey]: policyValue };
			changes.fire();
			const result = await service.sendRequest(model.sessionResource, 'Continue in Local');
			ChatSendResult.assertSent(result);
			await result.data.responseCompletePromise;
			const history: ISerializableChatData = JSON.parse(JSON.stringify(model));
			const restoredService = createChatService();
			const restored = testDisposables.add(restoredService.loadSessionFromData(history)).object;
			const resumed = await restoredService.sendRequest(restored.sessionResource, 'Continue restored Local');
			ChatSendResult.assertSent(resumed);
			await resumed.data.responseCompletePromise;
			assert.deepStrictEqual({ before, after: [model.isInputBlocked.get(), restored.isInputBlocked.get()], restoredHistory: restored.getRequests().length }, {
				before: true, after: [false, false], restoredHistory: 2,
			});
		});
	}

	for (const [policyKey, policyValue] of [
		['permissions.deny', '["Shell"]'],
		['sandbox.enabled', true],
		[COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, false],
	] as const) {
		const allowsEscapeHatch = policyKey !== COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY;
		test(`${policyKey} ${allowsEscapeHatch ? 'allows' : 'blocks'} Local with the enterprise escape hatch and blocks it on withdrawal`, async () => {
			const changes = testDisposables.add(new Emitter<void>());
			let optOut = true;
			const getSettings = (): ManagedSettingsData => ({ [policyKey]: policyValue, [COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY]: optOut });
			instantiationService.stub(IManagedSettingsService, {
				_serviceBrand: undefined, onDidChangeManagedSettings: changes.event,
				getManagedSettingValue: key => getSettings()[key],
				getManagedSettings: getSettings,
			});
			const service = createChatService();
			const model = startSessionModel(service).object;
			const result = await service.sendRequest(model.sessionResource, 'Local escape hatch');
			if (ChatSendResult.isSent(result)) {
				await result.data.responseCompletePromise;
			}
			const history: ISerializableChatData = JSON.parse(JSON.stringify(model));
			const restored = testDisposables.add(service.loadSessionFromData(history)).object;
			const allowed = [model.isInputBlocked.get(), restored.isInputBlocked.get()];
			optOut = false;
			changes.fire();
			const blocked = await service.sendRequest(restored.sessionResource, 'withdrawn escape hatch');
			assert.deepStrictEqual({
				result: result.kind, allowed, blocked: blocked.kind,
				history: restored.getRequests().length,
				inputBlocked: [model.isInputBlocked.get(), restored.isInputBlocked.get()],
			}, { result: allowsEscapeHatch ? 'sent' : 'rejected', allowed: [!allowsEscapeHatch, !allowsEscapeHatch], blocked: 'rejected', history: allowsEscapeHatch ? 1 : 0, inputBlocked: [true, true] });
		});

		test(`${policyKey} blocks existing and restored Local requests without deleting history`, async () => {
			const changes = testDisposables.add(new Emitter<void>());
			let rules: string | boolean | undefined;
			instantiationService.stub(IManagedSettingsService, {
				_serviceBrand: undefined, onDidChangeManagedSettings: changes.event,
				getManagedSettingValue: key => key === policyKey ? rules : undefined,
				getManagedSettings: () => rules === undefined ? {} : { [policyKey]: rules },
			});
			const service = createChatService();
			const model = startSessionModel(service).object;
			const initial = await service.sendRequest(model.sessionResource, 'history');
			ChatSendResult.assertSent(initial);
			await initial.data.responseCompletePromise;
			const history: ISerializableChatData = JSON.parse(JSON.stringify(model));
			rules = policyValue;
			changes.fire();
			const invoke = spy(chatAgentService, 'invokeAgent');
			testDisposables.add(toDisposable(() => invoke.restore()));
			const existingResult = await service.sendRequest(model.sessionResource, 'blocked');
			const queuedResult = await service.sendRequest(model.sessionResource, 'blocked queue', { queue: ChatRequestQueueKind.Queued });
			await service.resendRequest(model.getRequests()[0]);
			const restored = testDisposables.add(service.loadSessionFromData(history)).object;
			const restoredResult = await service.sendRequest(restored.sessionResource, 'blocked restore');
			const blocked = { existing: model.isInputBlocked.get(), restored: restored.isInputBlocked.get(), calls: invoke.callCount };
			rules = undefined;
			changes.fire();
			assert.deepStrictEqual({
				results: [existingResult.kind, queuedResult.kind, restoredResult.kind], blocked,
				history: [model.getRequests().length, restored.getRequests().length],
				unblocked: [model.isInputBlocked.get(), restored.isInputBlocked.get()],
			}, { results: ['rejected', 'rejected', 'rejected'], blocked: { existing: true, restored: true, calls: 0 }, history: [1, 1], unblocked: [false, false] });
		});

		test(`${policyKey} resolves before Local activation and sending`, async () => {
			const ready = new DeferredPromise<void>();
			const changes = testDisposables.add(new Emitter<void>());
			let rules: string | boolean | undefined = undefined;
			instantiationService.stub(IAccountPolicyGateService, {
				_serviceBrand: undefined, gateInfo: { state: AccountPolicyGateState.Inactive }, onDidChangeGateInfo: Event.None, whenInitialized: () => ready.p,
			});
			instantiationService.stub(IManagedSettingsService, {
				_serviceBrand: undefined, onDidChangeManagedSettings: changes.event,
				getManagedSettingValue: key => key === policyKey ? rules : undefined,
				getManagedSettings: () => rules === undefined ? {} : { [policyKey]: rules },
			});
			const service = createChatService();
			const activate = spy(service, 'activateDefaultAgent');
			testDisposables.add(toDisposable(() => activate.restore()));
			const model = startSessionModel(service).object;
			const pending = service.sendRequest(model.sessionResource, 'do not start Local');
			const before = activate.callCount;
			rules = policyValue;
			changes.fire();
			ready.complete();
			const result = await pending;
			assert.deepStrictEqual({ before, after: activate.callCount, result: result.kind, requests: model.getRequests().length }, { before: 0, after: 0, result: 'rejected', requests: 0 });
		});

		for (const location of [ChatAgentLocation.Chat, ChatAgentLocation.Terminal]) {
			test(`${policyKey} cannot be bypassed by a Local ${location} session`, async () => {
				instantiationService.stub(IManagedSettingsService, {
					_serviceBrand: undefined, onDidChangeManagedSettings: Event.None,
					getManagedSettingValue: key => key === policyKey ? policyValue : undefined,
					getManagedSettings: () => ({ [policyKey]: policyValue }),
				});
				const service = createChatService();
				const model = startSessionModel(service, location).object;
				const result = await service.sendRequest(model.sessionResource, 'must not bypass policy');
				assert.deepStrictEqual({
					result: result.kind, blocked: model.isInputBlocked.get(), requests: model.getRequests().length,
				}, { result: 'rejected', blocked: true, requests: 0 });
			});
		}

		test(`${policyKey} Local request blocking reacts to the effective configuration policy escape hatch`, async () => {
			const configuration = new TestConfigurationService();
			testDisposables.add(configuration.onDidChangeConfigurationEmitter);
			let optOut = false;
			const inspection = stub(configuration, 'inspect').callThrough();
			inspection.withArgs(TemporaryDefaultToLocalHarnessSettingId).callsFake(() => ({ policyValue: optOut }));
			testDisposables.add(toDisposable(() => inspection.restore()));
			instantiationService.stub(IConfigurationService, configuration);
			instantiationService.stub(IManagedSettingsService, {
				_serviceBrand: undefined, onDidChangeManagedSettings: Event.None,
				getManagedSettingValue: key => key === policyKey ? policyValue : undefined,
				getManagedSettings: () => ({ [policyKey]: policyValue }),
			});
			const service = createChatService();
			const model = startSessionModel(service).object;
			const blocked = model.isInputBlocked.get();
			optOut = true;
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.DEFAULT,
				affectsConfiguration: key => key === TemporaryDefaultToLocalHarnessSettingId,
				affectedKeys: new Set([TemporaryDefaultToLocalHarnessSettingId]),
				change: { keys: [TemporaryDefaultToLocalHarnessSettingId], overrides: [] },
			});
			const result = await service.sendRequest(model.sessionResource, 'policy escape hatch');
			if (ChatSendResult.isSent(result)) {
				await result.data.responseCompletePromise;
			}
			assert.deepStrictEqual({ result: result.kind, blocked, inputBlocked: model.isInputBlocked.get(), requests: model.getRequests().length }, {
				result: allowsEscapeHatch ? 'sent' : 'rejected', blocked: true, inputBlocked: !allowsEscapeHatch, requests: allowsEscapeHatch ? 1 : 0,
			});
		});

		test(`${policyKey} preserves editor inline activation, sending and retry while policy initializes`, async () => {
			const ready = new DeferredPromise<void>();
			instantiationService.stub(IAccountPolicyGateService, {
				_serviceBrand: undefined, gateInfo: { state: AccountPolicyGateState.Inactive }, onDidChangeGateInfo: Event.None, whenInitialized: () => ready.p,
			});
			instantiationService.stub(IManagedSettingsService, {
				_serviceBrand: undefined, onDidChangeManagedSettings: Event.None,
				getManagedSettingValue: key => key === policyKey ? policyValue : undefined,
				getManagedSettings: () => ({ [policyKey]: policyValue }),
			});
			testDisposables.add(chatAgentService.registerAgent('inlineAgent', { ...getAgentData('inlineAgent'), isDefault: true, locations: [ChatAgentLocation.EditorInline] }));
			let invocations = 0;
			testDisposables.add(chatAgentService.registerAgentImplementation('inlineAgent', {
				async invoke() { invocations++; return {}; },
			}));
			const service = createChatService();
			const activate = spy(service, 'activateDefaultAgent');
			testDisposables.add(toDisposable(() => activate.restore()));
			try {
				const model = startSessionModel(service, ChatAgentLocation.EditorInline).object;
				const result = await service.sendRequest(model.sessionResource, 'Edit this file');
				ChatSendResult.assertSent(result);
				await result.data.responseCompletePromise;
				await service.resendRequest(model.getRequests()[0]);
				await waitForState(model.requestInProgress, inProgress => !inProgress);
				assert.deepStrictEqual({
					blocked: model.isInputBlocked.get(), activated: activate.calledWith(ChatAgentLocation.EditorInline), invocations,
				}, { blocked: false, activated: true, invocations: 2 });
			} finally {
				ready.complete();
			}
		});

		for (const phase of ['before', 'during']) {
			test(`${policyKey} blocks Local execution when policy arrives ${phase} MCP autostart`, async () => {
				const changes = testDisposables.add(new Emitter<void>());
				let rules: string | boolean | undefined;
				const applyPolicy = () => {
					rules = policyValue;
					changes.fire();
				};
				instantiationService.stub(IManagedSettingsService, {
					_serviceBrand: undefined, onDidChangeManagedSettings: changes.event,
					getManagedSettingValue: key => key === policyKey ? rules : undefined,
					getManagedSettings: () => rules === undefined ? {} : { [policyKey]: rules },
				});
				const extensionService = new TestExtensionService();
				const activate = stub(extensionService, 'activateByEvent').callsFake(async () => {
					if (phase === 'before') {
						applyPolicy();
					}
				});
				testDisposables.add(toDisposable(() => activate.restore()));
				instantiationService.stub(IExtensionService, extensionService);
				let autostarts = 0;
				instantiationService.stub(IMcpService, new class extends TestMcpService {
					override autostart() {
						autostarts++;
						applyPolicy();
						return super.autostart();
					}
				});
				const invoke = spy(chatAgentService, 'invokeAgent');
				testDisposables.add(toDisposable(() => invoke.restore()));
				const service = createChatService();
				const model = startSessionModel(service).object;
				const result = await service.sendRequest(model.sessionResource, 'policy race');
				ChatSendResult.assertSent(result);
				await result.data.responseCompletePromise;
				assert.deepStrictEqual({
					autostarts, invocations: invoke.callCount, blocked: model.isInputBlocked.get(),
					hasError: !!model.getRequests()[0]?.response?.result?.errorDetails,
				}, { autostarts: phase === 'before' ? 0 : 1, invocations: 0, blocked: true, hasError: true });
			});
		}
	}

	for (const adopt of [false, true]) {
		test(`correlates remote pending requests through ${adopt ? 'adoption between owners' : 'send and completion'}`, async () => {
			const sessionType = 'remote-private-host-copilotcli';
			const source = URI.from({ scheme: sessionType, path: '/source', fragment: 'peer-one' });
			const target = URI.from({ scheme: sessionType, path: '/target', fragment: 'peer-two' });
			const sessions = new MockChatSessionsService();
			sessions.setContributions([{ type: sessionType, name: 'Remote', displayName: 'Remote', description: '', agentHostProviderId: 'copilotcli' }]);
			testDisposables.add(sessions.registerChatSessionContentProvider(sessionType, {
				provideChatSessionContent: async resource => ({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose() { } }),
			}));
			instantiationService.stub(IChatSessionsService, sessions);
			instantiationService.stub(IAgentHostConnectionsService, {
				resolveSessionResourceIdentity: resource => ({ connectionAuthority: 'private-host', backendSession: resource.with({ scheme: 'copilotcli', fragment: '' }) }),
			});
			const events: Record<string, unknown>[] = [];
			instantiationService.stub(ITelemetryService, {
				publicLog2: (name, data) => {
					if (name === 'chat.pendingRequestChange' && data) {
						events.push(data);
					}
				},
			});
			const started = new DeferredPromise<void>();
			const complete = new DeferredPromise<void>();
			testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, {
				async invoke() { started.complete(); await complete.p; return {}; },
			}));
			const service = createChatService();
			const sourceRef = await service.acquireOrLoadSession(source, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(sourceRef);
			testDisposables.add(sourceRef);
			const targetRef = await service.acquireOrLoadSession(target, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(targetRef);
			testDisposables.add(targetRef);
			const sent = await service.sendRequest(source, 'test', { agentId: sessionType });
			ChatSendResult.assertSent(sent);
			try {
				await started.p;
				if (adopt) {
					const request = sourceRef.object.getRequests().at(-1);
					assert.ok(request);
					await service.adoptRequest(target, request);
				}
			} finally {
				complete.complete();
				await sent.data.responseCompletePromise;
			}
			const selected = events.filter(event => adopt ? event.source === 'adoptRequest' : event.source === 'sendRequest' || event.source === 'sendRequestComplete');
			assert.deepStrictEqual(selected.map(event => ({
				action: event.action, source: event.source, agentSessionId: event.agentSessionId, chatSessionId: event.chatSessionId,
			})), adopt ? [
				{ action: 'remove', source: 'adoptRequest', agentSessionId: 'source', chatSessionId: 'source#peer-one' },
				{ action: 'add', source: 'adoptRequest', agentSessionId: 'target', chatSessionId: 'target#peer-two' },
			] : [
				{ action: 'add', source: 'sendRequest', agentSessionId: 'source', chatSessionId: 'source#peer-one' },
				{ action: 'remove', source: 'sendRequestComplete', agentSessionId: 'source', chatSessionId: 'source#peer-one' },
			]);
			if (adopt) {
				await service.cancelCurrentRequestForSession(target, 'testCleanup');
			}
		});
	}

	test('propagates Agents Voice Mode input to the participant request', async () => {
		const captured = new DeferredPromise<boolean | undefined>();
		testDisposables.add(chatAgentService.registerAgent('voiceAgent', getAgentData('voiceAgent')));
		testDisposables.add(chatAgentService.registerAgentImplementation('voiceAgent', {
			async invoke(request) {
				captured.complete(request.isVoiceModeInput);
				return {};
			},
		}));
		const service = createChatService();
		const model = startSessionModel(service).object;

		await service.sendRequest(model.sessionResource, 'voice request', {
			agentId: 'voiceAgent',
			isVoiceModeInput: true,
		});

		assert.strictEqual(await captured.p, true);
	});

	for (const preserveRequestId of [false, true]) {
		for (const replacement of [{}, { 'copilot.visibility': 'internal', opaque: true }]) {
			test(`ordinary resend retains replaced Agent Host metadata with preserveRequestId=${preserveRequestId}, empty=${Object.keys(replacement).length === 0}`, async () => {
				const invoke = spy(chatAgentService, 'invokeAgent');
				testDisposables.add(toDisposable(() => invoke.restore()));
				const service = createChatService();
				const model = testDisposables.add(startSessionModel(service)).object;
				const metadata = { 'copilot.visibility': 'internal', opaque: false };
				const sent = await service.sendRequest(model.sessionResource, 'display prompt', { metadata });
				ChatSendResult.assertSent(sent);
				await sent.data.responseCompletePromise;
				const original = model.getRequests()[0];
				await service.resendRequest(original, undefined, preserveRequestId);
				const resent = model.getRequests()[0];
				const retained = resent.agentHostMetadata;
				await service.resendRequest(resent, { metadata: replacement }, preserveRequestId);
				const replaced = model.getRequests()[0];
				const storedReplacement = replaced.agentHostMetadata;
				await service.resendRequest(replaced, undefined, preserveRequestId);
				assert.deepStrictEqual({
					sent: invoke.getCalls().map(call => call.args[1].metadata),
					retained,
					storedReplacement,
					storedAfterRetry: model.getRequests()[0].agentHostMetadata,
					serialized: model.toJSON().requests[0].agentHostMetadata,
					sameId: resent.id === original.id,
				}, { sent: [metadata, metadata, replacement, replacement], retained: metadata, storedReplacement: replacement, storedAfterRetry: replacement, serialized: replacement, sameId: preserveRequestId });
			});
		}
	}

	test('acceptance counts submissions once, not rejections, system messages, retries or queue drains', async () => {
		const service = createChatService();
		const model = startSessionModel(service).object;
		const modeInfo: IChatRequestModeInfo = { kind: undefined, isBuiltin: true, modeInstructions: undefined, telemetryModeId: undefined, applyCodeBlockSuggestionId: undefined };
		const accepted: { isNewSession: boolean; modeInfo?: IChatRequestModeInfo }[] = [];
		testDisposables.add(service.onDidAcceptRequest(event => accepted.push({ isNewSession: event.isNewSession, modeInfo: event.modeInfo })));
		await service.sendRequest(model.sessionResource, '');
		const first = await service.sendRequest(model.sessionResource, 'first', { modeInfo });
		ChatSendResult.assertSent(first);
		await first.data.responseCompletePromise;
		await service.resendRequest(model.getRequests()[0]);
		const system = await service.sendRequest(model.sessionResource, 'system', { isSystemInitiated: true });
		ChatSendResult.assertSent(system);
		await system.data.responseCompletePromise;
		await service.sendRequest(model.sessionResource, 'queued', { queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		await service.sendRequest(model.sessionResource, 'steering', { queue: ChatRequestQueueKind.Steering, pauseQueue: true });
		service.processPendingRequests(model.sessionResource);
		await timeout(10);
		assert.deepStrictEqual(accepted, [
			{ isNewSession: true, modeInfo },
			{ isNewSession: false, modeInfo: undefined },
			{ isNewSession: false, modeInfo: undefined },
		]);
	});

	test('acceptance exposes the Agent Host origin of delegated submissions', async () => {
		const service = createChatService();
		const model = startSessionModel(service).object;
		const accepted: IChatRequestAcceptedEvent['agentHostMessageOrigin'][] = [];
		testDisposables.add(service.onDidAcceptRequest(event => accepted.push(event.agentHostMessageOrigin)));
		for (const agentHostMessageOrigin of [undefined, { kind: MessageKind.Agent }]) {
			const sent = await service.sendRequest(model.sessionResource, 'hello', { agentHostMessageOrigin });
			ChatSendResult.assertSent(sent);
			await sent.data.responseCompletePromise;
		}
		await service.sendRequest(model.sessionResource, 'queued', { queue: ChatRequestQueueKind.Queued, pauseQueue: true, agentHostMessageOrigin: { kind: MessageKind.Tool } });
		assert.deepStrictEqual(accepted, [undefined, { kind: MessageKind.Agent }, { kind: MessageKind.Tool }]);
	});

	async function createSurveySession(sessionType: string, provider?: string) {
		const sessions = new MockChatSessionsService();
		sessions.setContributions([{ type: sessionType, name: 'Test', displayName: 'Test', description: '', agentHostProviderId: provider }]);
		testDisposables.add(sessions.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async resource => ({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose() { } }),
		}));
		instantiationService.stub(IChatSessionsService, sessions);
		const commands = stub(instantiationService.get(ICommandService), 'executeCommand').resolves(undefined);
		testDisposables.add(toDisposable(() => commands.restore()));
		const service = createChatService();
		const model = sessionType === SessionType.Local ? startSessionModel(service).object
			: await getOrRestoreModel(service, URI.from({ scheme: sessionType, path: '/survey' }));
		assert.ok(model);
		assert.strictEqual(commands.callCount, 0);
		return { service, model, commands };
	}

	for (const { sessionType, provider, signals } of [
		{ sessionType: SessionType.AgentHostCopilot, provider: 'copilotcli', signals: true },
		{ sessionType: 'remote-ssh-machine-copilot', provider: 'copilot', signals: true },
		{ sessionType: 'opaque-host-session', provider: 'copilot', signals: true },
		{ sessionType: SessionType.CloudSandbox, provider: 'copilot', signals: true },
		{ sessionType: SessionType.CopilotCLI, provider: undefined, signals: false },
		{ sessionType: SessionType.Local, provider: undefined, signals: false },
		{ sessionType: SessionType.AgentHostClaude, provider: 'claude', signals: false },
		{ sessionType: SessionType.AgentHostCodex, provider: 'codex', signals: false },
		{ sessionType: 'remote-unknown-copilotcli', provider: undefined, signals: false },
	]) {
		test(`survey usage filters by registered provider: ${sessionType}`, async () => {
			const { service, model, commands } = await createSurveySession(sessionType, provider);
			const sent = await service.sendRequest(model.sessionResource, 'hello');
			ChatSendResult.assertSent(sent);
			await sent.data.responseCompletePromise;
			assert.deepStrictEqual(commands.args, signals ? [['github.copilot.survey.signalUsage', 'agent.copilot']] : []);
		});
	}

	test('survey usage counts accepted Agent Host submissions, not retries, system messages or queue drains', async () => {
		const { service, model, commands } = await createSurveySession(SessionType.AgentHostCopilot, 'copilotcli');
		await service.sendRequest(model.sessionResource, '');
		const first = await service.sendRequest(model.sessionResource, 'first');
		ChatSendResult.assertSent(first);
		await first.data.responseCompletePromise;
		await service.resendRequest(model.getRequests()[0]);
		for (const options of [{ isSystemInitiated: true }, { hideFromTranscript: true }]) {
			const sent = await service.sendRequest(model.sessionResource, 'background', options);
			ChatSendResult.assertSent(sent);
			await sent.data.responseCompletePromise;
		}
		await service.sendRequest(model.sessionResource, 'queued', { queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		await service.sendRequest(model.sessionResource, 'steering', { queue: ChatRequestQueueKind.Steering, pauseQueue: true });
		service.processPendingRequests(model.sessionResource);
		await timeout(10);
		assert.deepStrictEqual(commands.args, Array.from({ length: 3 }, () => ['github.copilot.survey.signalUsage', 'agent.copilot']));
	});

	test('survey usage bridge failure is logged without failing or retrying the submission', async () => {
		const { service, model, commands } = await createSurveySession(SessionType.AgentHostCopilot, 'copilotcli');
		const error = new Error('Extension unavailable');
		commands.rejects(error);
		const warning = spy(instantiationService.get(ILogService), 'warn');
		testDisposables.add(toDisposable(() => warning.restore()));
		const sent = await service.sendRequest(model.sessionResource, 'hello');
		ChatSendResult.assertSent(sent);
		await sent.data.responseCompletePromise;
		assert.deepStrictEqual({
			calls: commands.callCount,
			logged: warning.calledWith('[CopilotSurvey] Failed to signal Copilot harness usage', error),
		}, { calls: 1, logged: true });
	});

	test('only the first accepted message starts a session even when queued or removed', async () => {
		const service = createChatService();
		const model = startSessionModel(service).object;
		const accepted: boolean[] = [];
		testDisposables.add(service.onDidAcceptRequest(event => accepted.push(event.isNewSession)));
		await service.sendRequest(model.sessionResource, 'queued first', { queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		const pending = model.getPendingRequests()[0];
		service.removePendingRequest(model.sessionResource, pending.request.id);
		await service.sendRequest(model.sessionResource, 'replacement', { queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		assert.deepStrictEqual(accepted, [true, false]);
	});

	for (const excludedKind of ['system', 'hidden'] as const) {
		for (const historyState of ['completed', 'queued', 'restored'] as const) {
			test(`first eligible user submission starts a session after a ${historyState} ${excludedKind} request`, async () => {
				let service = createChatService();
				let model = startSessionModel(service).object;
				const accepted: boolean[] = [];
				testDisposables.add(service.onDidAcceptRequest(event => accepted.push(event.isNewSession)));
				const result = await service.sendRequest(model.sessionResource, 'excluded request', {
					isSystemInitiated: excludedKind === 'system',
					hideFromTranscript: excludedKind === 'hidden',
					queue: historyState === 'queued' ? ChatRequestQueueKind.Queued : undefined,
					pauseQueue: true,
				});
				if (historyState === 'queued') {
					assert.ok(ChatSendResult.isQueued(result));
				} else {
					ChatSendResult.assertSent(result);
					await result.data.responseCompletePromise;
				}
				if (historyState === 'restored') {
					const data: ISerializableChatData = JSON.parse(JSON.stringify(model));
					service = createChatService();
					model = testDisposables.add(service.loadSessionFromData(data)).object;
					assert.strictEqual(model.getRequests().length, 1);
					testDisposables.add(service.onDidAcceptRequest(event => accepted.push(event.isNewSession)));
				}
				for (const message of ['first user request', 'follow-up']) {
					const queued = await service.sendRequest(model.sessionResource, message, { queue: ChatRequestQueueKind.Queued, pauseQueue: true });
					assert.ok(ChatSendResult.isQueued(queued));
				}
				assert.deepStrictEqual(accepted, [true, false]);
			});
		}
	}

	test('restored visible user history is not counted as a new session', async () => {
		const original = createChatService();
		const originalModel = startSessionModel(original).object;
		const first = await original.sendRequest(originalModel.sessionResource, 'first user request');
		ChatSendResult.assertSent(first);
		await first.data.responseCompletePromise;

		const restored = createChatService();
		const data: ISerializableChatData = JSON.parse(JSON.stringify(originalModel));
		const model = testDisposables.add(restored.loadSessionFromData(data)).object;
		assert.strictEqual(model.getRequests().length, 1);
		const accepted: boolean[] = [];
		testDisposables.add(restored.onDidAcceptRequest(event => accepted.push(event.isNewSession)));
		const followUp = await restored.sendRequest(model.sessionResource, 'follow-up');
		ChatSendResult.assertSent(followUp);
		await followUp.data.responseCompletePromise;
		assert.deepStrictEqual(accepted, [false]);
	});

	test('retains submitted model configuration for sent, queued and steering requests', async () => {
		const service = createChatService();
		const model = testDisposables.add(startSessionModel(service)).object;
		const modelId = 'agent-host-copilot:claude-opus-4.8';
		const modelConfiguration = { reasoningEffort: 'xhigh', contextSize: 200_000 };
		for (const queue of [undefined, ChatRequestQueueKind.Queued, ChatRequestQueueKind.Steering]) {
			const result = await service.sendRequest(model.sessionResource, 'hello', {
				queue,
				pauseQueue: true,
				userSelectedModelId: modelId,
				userSelectedModelConfiguration: modelConfiguration,
			});
			if (queue === undefined) {
				ChatSendResult.assertSent(result);
				await result.data.responseCompletePromise;
			} else {
				assert.ok(ChatSendResult.isQueued(result));
			}
		}
		const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
		const expected = { modelId, modelConfiguration };
		assert.deepStrictEqual({
			requests: viewModel.getItems().filter(isRequestVM).map(request => ({ modelId: request.modelId, modelConfiguration: request.modelConfiguration })),
			pending: model.getPendingRequests().map(request => ({
				modelId: request.sendOptions.userSelectedModelId,
				modelConfiguration: request.sendOptions.userSelectedModelConfiguration,
			})),
		}, {
			requests: [expected, expected, expected],
			pending: [expected, expected],
		});
	});

	test('slash commands can share ids across non-overlapping session types', async () => {
		const slashCommandService = testDisposables.add(instantiationService.createInstance(ChatSlashCommandService));
		const executions: string[] = [];
		const progress = { report: (_progress: IChatProgress) => { } };

		testDisposables.add(slashCommandService.registerSlashCommand({
			command: 'switch',
			detail: 'Local switch',
			locations: [ChatAgentLocation.Chat],
			sessionTypes: ['local'],
		}, async () => {
			executions.push('local');
		}));

		testDisposables.add(slashCommandService.registerSlashCommand({
			command: 'switch',
			detail: 'Remote switch',
			locations: [ChatAgentLocation.Chat],
			sessionTypes: ['remote'],
		}, async () => {
			executions.push('remote');
		}));

		assert.strictEqual(slashCommandService.hasCommand('switch', 'local'), true);
		assert.strictEqual(slashCommandService.hasCommand('switch', 'remote'), true);
		assert.strictEqual(slashCommandService.hasCommand('switch', 'other'), false);

		await slashCommandService.executeCommand('switch', '', progress, [], ChatAgentLocation.Chat, LocalChatSessionUri.forSession('local-session'), CancellationToken.None);
		await slashCommandService.executeCommand('switch', '', progress, [], ChatAgentLocation.Chat, URI.from({ scheme: 'remote', path: '/session' }), CancellationToken.None);

		assert.deepStrictEqual(executions, ['local', 'remote']);
	});

	test('runs silent slash completion only after fork command success', async () => {
		const service = createChatService();
		const model = startSessionModel(service).object;
		const started = new DeferredPromise<void>();
		const gate = new DeferredPromise<void>();
		let completed = 0;

		testDisposables.add(slashCommandService.registerSlashCommand({
			command: 'fork',
			detail: 'Fork',
			silent: true,
			locations: [ChatAgentLocation.Chat],
		}, async () => {
			started.complete();
			await gate.p;
		}));

		const sending = service.sendRequest(model.sessionResource, '/fork source draft', {
			onDidExecuteSlashCommand: () => completed++,
		});
		await started.p;
		assert.strictEqual(completed, 0, 'the source draft must remain while the fork command is unresolved');
		gate.complete();
		const result = await sending;
		assert.ok(result?.kind === 'sent');
		await result.data.responseCompletePromise;
		assert.strictEqual(completed, 1);
	});

	test('does not run silent slash completion when fork command rejects', async () => {
		const service = createChatService();
		const model = startSessionModel(service).object;
		const started = new DeferredPromise<void>();
		const gate = new DeferredPromise<void>();
		let completed = 0;

		testDisposables.add(slashCommandService.registerSlashCommand({
			command: 'fork',
			detail: 'Fork',
			silent: true,
			locations: [ChatAgentLocation.Chat],
		}, async () => {
			started.complete();
			await gate.p;
		}));

		const sending = service.sendRequest(model.sessionResource, '/fork source draft', {
			onDidExecuteSlashCommand: () => completed++,
		});
		await started.p;
		assert.strictEqual(completed, 0);
		gate.error(new Error('fork rejected'));
		const result = await sending;
		assert.ok(result?.kind === 'sent');
		await result.data.responseCompletePromise;
		assert.strictEqual(completed, 0, 'a rejected fork must retain the source draft');
	});

	test('slash commands reject overlapping session types for the same id', () => {
		const slashCommandService = testDisposables.add(instantiationService.createInstance(ChatSlashCommandService));
		const command = async () => undefined;

		testDisposables.add(slashCommandService.registerSlashCommand({
			command: 'switch',
			detail: 'Local switch',
			locations: [ChatAgentLocation.Chat],
			sessionTypes: ['local', 'remote'],
		}, command));

		assert.throws(() => slashCommandService.registerSlashCommand({
			command: 'switch',
			detail: 'Remote switch',
			locations: [ChatAgentLocation.Chat],
			sessionTypes: ['remote', 'other'],
		}, command));
	});

	test('slash commands without session types apply to all session types', async () => {
		const slashCommandService = testDisposables.add(instantiationService.createInstance(ChatSlashCommandService));
		const executions: string[] = [];
		const progress = { report: (_progress: IChatProgress) => { } };

		testDisposables.add(slashCommandService.registerSlashCommand({
			command: 'switch',
			detail: 'All sessions switch',
			locations: [ChatAgentLocation.Chat],
		}, async () => {
			executions.push('all');
		}));

		assert.strictEqual(slashCommandService.hasCommand('switch', 'local'), true);
		assert.strictEqual(slashCommandService.hasCommand('switch', 'remote'), true);

		await slashCommandService.executeCommand('switch', '', progress, [], ChatAgentLocation.Chat, LocalChatSessionUri.forSession('local-session'), CancellationToken.None);
		await slashCommandService.executeCommand('switch', '', progress, [], ChatAgentLocation.Chat, URI.from({ scheme: 'remote', path: '/session' }), CancellationToken.None);

		assert.deepStrictEqual(executions, ['all', 'all']);
		assert.throws(() => slashCommandService.registerSlashCommand({
			command: 'switch',
			detail: 'Remote switch',
			locations: [ChatAgentLocation.Chat],
			sessionTypes: ['remote'],
		}, async () => undefined));
	});

	test('retrieveSession', async () => {
		const testService = createChatService();
		// Don't add refs to testDisposables so we can control disposal
		const session1Ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const session1 = session1Ref.object as ChatModel;
		session1.addRequest({ parts: [], text: 'request 1' }, { variables: [] }, 0);

		const session2Ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const session2 = session2Ref.object as ChatModel;
		session2.addRequest({ parts: [], text: 'request 2' }, { variables: [] }, 0);

		// Dispose refs to trigger persistence to file service
		session1Ref.dispose();
		session2Ref.dispose();

		// Wait for async persistence to complete
		await testService.waitForModelDisposals();

		// Verify that sessions were written to the file service
		assert.strictEqual(testFileService.writeOperations.length, 2, 'Should have written 2 sessions to file service');

		const session1WriteOp = testFileService.writeOperations.find((op: { resource: URI; content: string }) =>
			op.content.includes('request 1'));
		const session2WriteOp = testFileService.writeOperations.find((op: { resource: URI; content: string }) =>
			op.content.includes('request 2'));

		assert.ok(session1WriteOp, 'Session 1 should have been written to file service');
		assert.ok(session2WriteOp, 'Session 2 should have been written to file service');

		// Create a new service instance to simulate app restart
		const testService2 = createChatService();

		// Retrieve sessions and verify they're loaded from file service
		const retrieved1 = await getOrRestoreModel(testService2, session1.sessionResource);
		const retrieved2 = await getOrRestoreModel(testService2, session2.sessionResource);

		assert.ok(retrieved1, 'Should retrieve session 1');
		assert.ok(retrieved2, 'Should retrieve session 2');
		assert.deepStrictEqual(retrieved1.getRequests()[0]?.message.text, 'request 1');
		assert.deepStrictEqual(retrieved2.getRequests()[0]?.message.text, 'request 2');
	});

	test('reports modified edit keep-alive holders', () => {
		const testService = createChatService();
		instantiationService.stub(IChatService, testService);
		const rootRef = testService.startNewLocalSession(ChatAgentLocation.Chat, { debugOwner: 'ChatServiceTest#root' });

		const modifiedEntry = new class extends mock<IModifiedFileEntry>() {
			override state = constObservable(ModifiedFileEntryState.Modified);
		}();

		editingSessionEntries.set([modifiedEntry], undefined);

		assert.deepStrictEqual(testService.getChatModelReferenceDebugInfo().models.map(model => ({
			createdBy: model.createdBy,
			holders: model.holders,
			hasPendingEdits: model.hasPendingEdits,
			referenceCount: model.referenceCount,
		})), [{
			createdBy: 'ChatServiceTest#root',
			holders: [
				{ holder: 'ChatModel#modifiedEditsKeepAlive', count: 1 },
				{ holder: 'ChatServiceTest#root', count: 1 }
			],
			hasPendingEdits: true,
			referenceCount: 2,
		}]);

		editingSessionEntries.set([], undefined);
		assert.deepStrictEqual(testService.getChatModelReferenceDebugInfo().models.map(model => ({
			holders: model.holders,
			hasPendingEdits: model.hasPendingEdits,
			referenceCount: model.referenceCount,
		})), [{
			holders: [{ holder: 'ChatServiceTest#root', count: 1 }],
			hasPendingEdits: false,
			referenceCount: 1,
		}]);

		rootRef.dispose();
	});

	test('addCompleteRequest', async () => {
		const testService = createChatService();

		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;
		assert.strictEqual(model.getRequests().length, 0);

		await testService.addCompleteRequest(model.sessionResource, 'test request', undefined, 0, { message: 'test response' });
		assert.strictEqual(model.getRequests().length, 1);
		assert.ok(model.getRequests()[0].response);
		assert.strictEqual(model.getRequests()[0].response?.response.toString(), 'test response');
	});

	test('sendRequest allows empty message with explicit file attachment', async () => {
		const testService = createChatService();

		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;
		const fileEntry: IChatRequestVariableEntry = { kind: 'file', id: 'file', name: 'README.md', value: URI.file('/test/README.md') };
		const response = await testService.sendRequest(model.sessionResource, '', { attachedContext: [fileEntry] });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		assert.strictEqual(model.getRequests().length, 1);
		assert.strictEqual(model.getRequests()[0].message.text, '');
		assert.deepStrictEqual(model.getRequests()[0].variableData.variables, [fileEntry]);
	});

	test('sendRequest allows empty message with a handed-off explicit file snapshot', async () => {
		const testService = createChatService();
		const model = testDisposables.add(startSessionModel(testService)).object;
		const attachment = toPasteVariableEntry('Unsaved file', 'Current draft contents', {
			_meta: { [ChatPasteAttachmentMetadata.FileSnapshot]: true },
		});
		const response = await testService.sendRequest(model.sessionResource, '', { attachedContext: [attachment] });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		assert.deepStrictEqual(model.getRequests().map(request => ({
			text: request.message.text, attachments: request.variableData.variables,
		})), [{ text: '', attachments: [attachment] }]);
	});

	test('sendRequest rejects empty message without explicit file attachment', async () => {
		const testService = createChatService();

		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;
		const workspaceEntry: IChatRequestVariableEntry = { kind: 'workspace', id: 'workspace', name: 'workspace', value: 'workspace' };

		assert.deepStrictEqual(await testService.sendRequest(model.sessionResource, ''), { kind: 'rejected', reason: 'Empty message' });
		assert.deepStrictEqual(await testService.sendRequest(model.sessionResource, '', { attachedContext: [workspaceEntry] }), { kind: 'rejected', reason: 'Empty message' });
		assert.strictEqual(model.getRequests().length, 0);
	});

	test('sendRequest fails', async () => {
		const testService = createChatService();

		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;
		const response = await testService.sendRequest(model.sessionResource, `@${chatAgentWithUsedContextId} test request`);
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		await assertSnapshot(toSnapshotExportData(model));
	});

	test('passes request metadata to the participant without adding it to the prompt', async () => {
		const requests: { message: string; metadata: Record<string, unknown> | undefined }[] = [];
		testDisposables.add(chatAgentService.registerAgent('metadataAgent', getAgentData('metadataAgent')));
		testDisposables.add(chatAgentService.registerAgentImplementation('metadataAgent', {
			async invoke(request) {
				requests.push({ message: request.message, metadata: request.metadata });
				return {};
			},
		}));
		const service = createChatService();
		const model = startSessionModel(service).object;
		const metadata = { 'test.request': { enabled: true } };
		const response = await service.sendRequest(model.sessionResource, 'hello', { agentId: 'metadataAgent', metadata });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		assert.deepStrictEqual(requests, [{ message: 'hello', metadata }]);
	});

	test('history', async () => {
		const historyLengthAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				return {
					metadata: { historyLength: history.length }
				};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('defaultAgent', { ...getAgentData('defaultAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgent('agent2', getAgentData('agent2')));
		testDisposables.add(chatAgentService.registerAgentImplementation('defaultAgent', historyLengthAgent));
		testDisposables.add(chatAgentService.registerAgentImplementation('agent2', historyLengthAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		// Send a request to default agent
		const response = await testService.sendRequest(model.sessionResource, `test request`, { agentId: 'defaultAgent' });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		assert.strictEqual(model.getRequests().length, 1);
		assert.strictEqual(model.getRequests()[0].response?.result?.metadata?.historyLength, 0);

		// Send a request to agent2- it can't see the default agent's message
		const response2 = await testService.sendRequest(model.sessionResource, `test request`, { agentId: 'agent2' });
		ChatSendResult.assertSent(response2);
		await response2.data.responseCompletePromise;
		assert.strictEqual(model.getRequests().length, 2);
		assert.strictEqual(model.getRequests()[1].response?.result?.metadata?.historyLength, 0);

		// Send a request to defaultAgent - the default agent can see agent2's message
		const response3 = await testService.sendRequest(model.sessionResource, `test request`, { agentId: 'defaultAgent' });
		ChatSendResult.assertSent(response3);
		await response3.data.responseCompletePromise;
		assert.strictEqual(model.getRequests().length, 3);
		assert.strictEqual(model.getRequests()[2].response?.result?.metadata?.historyLength, 2);
	});

	test('can serialize', async () => {
		testDisposables.add(chatAgentService.registerAgentImplementation(chatAgentWithUsedContextId, chatAgentWithUsedContext));
		chatAgentService.updateAgent(chatAgentWithUsedContextId, {});
		const testService = createChatService();

		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;
		assert.strictEqual(model.getRequests().length, 0);

		await assertSnapshot(toSnapshotExportData(model));

		const response = await testService.sendRequest(model.sessionResource, `@${chatAgentWithUsedContextId} test request`);
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		assert.strictEqual(model.getRequests().length, 1);

		const response2 = await testService.sendRequest(model.sessionResource, `test request 2`);
		ChatSendResult.assertSent(response2);
		await response2.data.responseCompletePromise;
		assert.strictEqual(model.getRequests().length, 2);

		await assertSnapshot(toSnapshotExportData(model));
	});

	test('can deserialize', async () => {
		let serializedChatData: ISerializableChatData;
		testDisposables.add(chatAgentService.registerAgentImplementation(chatAgentWithUsedContextId, chatAgentWithUsedContext));

		// create the first service, send request, get response, and serialize the state
		{  // serapate block to not leak variables in outer scope
			const testService = createChatService();

			const chatModel1Ref = testDisposables.add(startSessionModel(testService));
			const chatModel1 = chatModel1Ref.object;
			assert.strictEqual(chatModel1.getRequests().length, 0);

			const response = await testService.sendRequest(chatModel1.sessionResource, `@${chatAgentWithUsedContextId} test request`);
			ChatSendResult.assertSent(response);

			await response.data.responseCompletePromise;

			serializedChatData = JSON.parse(JSON.stringify(chatModel1));
		}

		// try deserializing the state into a new service

		const testService2 = createChatService();

		const chatModel2Ref = testService2.loadSessionFromData(serializedChatData);
		assert(chatModel2Ref);
		testDisposables.add(chatModel2Ref);
		const chatModel2 = chatModel2Ref.object;

		await assertSnapshot(toSnapshotExportData(chatModel2));
	});

	test('loadSessionFromData applies creation metadata to the model and telemetry', async () => {
		const providerInvokedEvents: Record<string, unknown>[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown> | undefined): void {
				if (eventName === 'interactiveSessionProviderInvoked' && data) {
					providerInvokedEvents.push(data);
				}
			}
		});
		const testService = createChatService();
		const sourceRef = startSessionModel(testService);
		const forkedData = sourceRef.object.toJSON();
		forkedData.sessionId = 'forked-session';

		const forkedRef = testDisposables.add(testService.loadSessionFromData(forkedData, 'ChatServiceTest#forkedSession', 'currentSession'));
		const response = await testService.sendRequest(forkedRef.object.sessionResource, 'hello');
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		assert.deepStrictEqual({
			modelSelectionReason: forkedRef.object.sessionTypeSelectionReason,
			telemetrySelectionReasons: providerInvokedEvents.map(event => event.sessionTypeSelectionReason),
		}, {
			modelSelectionReason: 'currentSession',
			telemetrySelectionReasons: ['currentSession'],
		});
	});

	test('can deserialize with response', async () => {
		let serializedChatData: ISerializableChatData;
		testDisposables.add(chatAgentService.registerAgentImplementation(chatAgentWithMarkdownId, chatAgentWithMarkdown));

		{
			const testService = createChatService();

			const chatModel1Ref = testDisposables.add(startSessionModel(testService));
			const chatModel1 = chatModel1Ref.object;
			assert.strictEqual(chatModel1.getRequests().length, 0);

			const response = await testService.sendRequest(chatModel1.sessionResource, `@${chatAgentWithUsedContextId} test request`);
			ChatSendResult.assertSent(response);

			await response.data.responseCompletePromise;

			serializedChatData = JSON.parse(JSON.stringify(chatModel1));
		}

		// try deserializing the state into a new service

		const testService2 = createChatService();

		const chatModel2Ref = testService2.loadSessionFromData(serializedChatData);
		assert(chatModel2Ref);
		testDisposables.add(chatModel2Ref);
		const chatModel2 = chatModel2Ref.object;

		await assertSnapshot(toSnapshotExportData(chatModel2));
	});

	test('can serialize and deserialize implicit request flag', async () => {
		let serializedChatData: ISerializableChatData;

		{
			const testService = createChatService();
			const chatModel1Ref = testDisposables.add(startSessionModel(testService));
			const chatModel1 = chatModel1Ref.object;

			const response = await testService.sendRequest(chatModel1.sessionResource, 'test implicit request', { isSystemInitiated: true });
			ChatSendResult.assertSent(response);
			await response.data.responseCompletePromise;

			assert.strictEqual(chatModel1.getRequests().length, 1);
			assert.strictEqual(chatModel1.getRequests()[0].isSystemInitiated, true);

			serializedChatData = JSON.parse(JSON.stringify(chatModel1));
			assert.strictEqual(serializedChatData.requests.length, 1);
			assert.strictEqual(serializedChatData.requests[0].isSystemInitiated, true);
		}

		const testService2 = createChatService();
		const chatModel2Ref = testService2.loadSessionFromData(serializedChatData);
		assert(chatModel2Ref);
		testDisposables.add(chatModel2Ref);
		const chatModel2 = chatModel2Ref.object;

		assert.strictEqual(chatModel2.getRequests().length, 1);
		assert.strictEqual(chatModel2.getRequests()[0].isSystemInitiated, true);
	});

	test('can serialize and deserialize a request hidden from the transcript', async () => {
		let serializedChatData: ISerializableChatData;
		{
			const testService = createChatService();
			const chatModelRef = testDisposables.add(startSessionModel(testService));
			const response = await testService.sendRequest(chatModelRef.object.sessionResource, 'hidden request', { hideFromTranscript: true });
			ChatSendResult.assertSent(response);
			await response.data.responseCompletePromise;

			const request = chatModelRef.object.getRequests()[0];
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, chatModelRef.object, undefined));
			assert.deepStrictEqual({
				request: request.isHiddenFromTranscript,
				response: request.response?.isHiddenFromTranscript,
				visibleItems: viewModel.getItems().length,
			}, {
				request: true,
				response: true,
				visibleItems: 0,
			});
			serializedChatData = JSON.parse(JSON.stringify(chatModelRef.object));
		}

		const testService = createChatService();
		const restored = testDisposables.add(testService.loadSessionFromData(serializedChatData)!);
		const request = restored.object.getRequests()[0];
		const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, restored.object, undefined));
		assert.deepStrictEqual({
			request: request.isHiddenFromTranscript,
			response: request.response?.isHiddenFromTranscript,
			visibleItems: viewModel.getItems().length,
		}, {
			request: true,
			response: true,
			visibleItems: 0,
		});
	});

	test('can serialize and deserialize a request origin', () => {
		const sourceSessionResource = URI.parse('agent-host-codex:/source-thread');
		const testService = createChatService();
		const chatModelRef = testDisposables.add(startSessionModel(testService));
		const chatModel = chatModelRef.object as ChatModel;
		chatModel.addRequest(
			{ parts: [], text: 'delegated request' },
			{ variables: [] },
			0,
			undefined, // modeInfo
			undefined, // chatAgent
			undefined, // slashCommand
			undefined, // confirmation
			undefined, // locationData
			undefined, // attachments
			undefined, // isCompleteAddedRequest
			undefined, // modelId
			undefined, // userSelectedTools
			undefined, // id
			undefined, // isSystemInitiated
			undefined, // systemInitiatedLabel
			undefined, // terminalExecutionId
			undefined, // isTerminalCommand
			undefined, // timestamp
			undefined, // hideFromTranscript
			{
				kind: ChatRequestOriginKind.Delegation,
				sourceSessionResource,
			},
		);
		const serialized: ISerializableChatData = JSON.parse(JSON.stringify(chatModel));

		const restored = testDisposables.add(createChatService().loadSessionFromData(serialized)!);

		assert.deepStrictEqual(restored.object.getRequests()[0].origin, {
			kind: ChatRequestOriginKind.Delegation,
			sourceSessionResource,
		});
	});

	test('hidden queued requests remain absent from the transcript', async () => {
		const requestStarted = new DeferredPromise<void>();
		const completeRequest = new DeferredPromise<void>();
		const slowAgent: IChatAgentImplementation = {
			async invoke() {
				requestStarted.complete();
				await completeRequest.p;
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent('slowHiddenQueueAgent', { ...getAgentData('slowHiddenQueueAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowHiddenQueueAgent', slowAgent));
		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const active = await testService.sendRequest(model.sessionResource, 'active request', { agentId: 'slowHiddenQueueAgent' });
		ChatSendResult.assertSent(active);
		await requestStarted.p;
		const queued = await testService.sendRequest(model.sessionResource, 'hidden queued request', {
			agentId: 'slowHiddenQueueAgent',
			queue: ChatRequestQueueKind.Queued,
			hideFromTranscript: true,
		});
		assert.ok(ChatSendResult.isQueued(queued));
		const pendingRequest = model.getPendingRequests()[0].request;
		const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
		const visibleItems = viewModel.getItems();

		assert.deepStrictEqual({
			hidden: pendingRequest.isHiddenFromTranscript,
			hasPendingRequest: visibleItems.some(item => item.id === pendingRequest.id),
			hasPendingDivider: visibleItems.some(isPendingDividerVM),
		}, {
			hidden: true,
			hasPendingRequest: false,
			hasPendingDivider: false,
		});

		completeRequest.complete();
		await active.data.responseCompletePromise;
	});

	test('acquireExistingSession keeps model alive for steering request after refs released', async () => {
		const testService = createChatService();
		const modelRef = startSessionModel(testService);
		const sessionResource = modelRef.object.sessionResource;

		// Acquire a keep-alive reference (what the fix does)
		const keepAliveRef = testDisposables.add(testService.acquireExistingSession(sessionResource, 'test#keepAlive')!);
		assert.ok(keepAliveRef, 'acquireExistingSession should return a reference');

		// Release the original reference to simulate user navigating away
		modelRef.dispose();
		await testService.waitForModelDisposals();

		// Model should still be accessible because keepAliveRef holds it
		const response = await testService.sendRequest(sessionResource, 'terminal completed', {
			queue: ChatRequestQueueKind.Steering,
			isSystemInitiated: true,
		});
		assert.strictEqual(response.kind, 'queued');

		// Clean up
		keepAliveRef.dispose();
	});

	test('onDidDisposeSession', async () => {
		const testService = createChatService();
		const modelRef = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const model = modelRef.object;

		let reason: string | undefined;
		testDisposables.add(testService.onDidDisposeSession(e => {
			for (const resource of e.sessionResources) {
				if (resource.toString() === model.sessionResource.toString()) {
					reason = e.reason;
				}
			}
		}));

		modelRef.dispose();
		await testService.waitForModelDisposals();
		assert.strictEqual(reason, 'disposed');
	});

	test('disposing a session cancels pending followups', async () => {
		let followupsToken: CancellationToken | undefined;
		const followupsCancelled = new DeferredPromise<IChatFollowup[]>();
		const followupsAgent: IChatAgentImplementation = {
			async invoke() {
				return {};
			},
			provideFollowups(request, result, history, token) {
				followupsToken = token;
				testDisposables.add(token.onCancellationRequested(() => followupsCancelled.complete([])));
				return followupsCancelled.p;
			},
		};

		testDisposables.add(chatAgentService.registerAgent('followupsAgent', { ...getAgentData('followupsAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('followupsAgent', followupsAgent));

		const testService = createChatService();
		const modelRef = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const response = await testService.sendRequest(modelRef.object.sessionResource, 'test request', { agentId: 'followupsAgent' });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		assert.ok(followupsToken);
		assert.strictEqual(followupsToken.isCancellationRequested, false);

		modelRef.dispose();
		await testService.waitForModelDisposals();

		assert.strictEqual(followupsToken.isCancellationRequested, true);
	});

	test('steering message queued triggers setYieldRequested', async () => {
		const requestStarted = new DeferredPromise<void>();
		const completeRequest = new DeferredPromise<void>();
		let setYieldRequestedCalled = false;

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				requestStarted.complete();
				await completeRequest.p;
				return {};
			},
			setYieldRequested(requestId: string, value: boolean) {
				setYieldRequestedCalled = true;
			},
		};

		testDisposables.add(chatAgentService.registerAgent('slowAgent', { ...getAgentData('slowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowAgent', slowAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		// Start a request that will wait
		const response = await testService.sendRequest(model.sessionResource, 'first request', { agentId: 'slowAgent' });
		ChatSendResult.assertSent(response);

		// Wait for the agent to start processing
		await requestStarted.p;

		// Queue a steering message while the first request is still in progress
		const steeringResponse = await testService.sendRequest(model.sessionResource, 'steering message', {
			agentId: 'slowAgent',
			queue: ChatRequestQueueKind.Steering
		});
		assert.strictEqual(steeringResponse.kind, 'queued');

		// setYieldRequested should have been called on the agent
		assert.strictEqual(setYieldRequestedCalled, true, 'setYieldRequested should be called when a steering message is queued');

		// Complete the first request
		completeRequest.complete();
		await response.data.responseCompletePromise;
	});

	test('clears a forwarded yield request when the request ends', async () => {
		const firstStarted = new DeferredPromise<void>();
		const completeFirst = new DeferredPromise<void>();
		const messagesByRequestId = new Map<string, string>();
		const forwarded: { requestId: string; value: boolean }[] = [];
		testDisposables.add(chatAgentService.registerAgent('yieldAgent', { ...getAgentData('yieldAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('yieldAgent', {
			async invoke(request) {
				messagesByRequestId.set(request.requestId, request.message);
				if (messagesByRequestId.size === 1) {
					firstStarted.complete();
					await completeFirst.p;
				}
				return {};
			},
			setYieldRequested(requestId, value) {
				forwarded.push({ requestId, value });
			},
		}));

		const testService = createChatService();
		const model = testDisposables.add(startSessionModel(testService)).object;
		const first = await testService.sendRequest(model.sessionResource, 'first request', { agentId: 'yieldAgent' });
		ChatSendResult.assertSent(first);
		await firstStarted.p;
		const steering = await testService.sendRequest(model.sessionResource, 'steering message', { agentIdSilent: 'yieldAgent', queue: ChatRequestQueueKind.Steering });
		assert.ok(ChatSendResult.isQueued(steering));
		completeFirst.complete();
		await first.data.responseCompletePromise;
		const sent = await steering.deferred;
		ChatSendResult.assertSent(sent);
		await sent.data.responseCompletePromise;

		assert.deepStrictEqual(forwarded.map(({ requestId, value }) => ({ message: messagesByRequestId.get(requestId), value })), [
			{ message: 'first request', value: false },
			{ message: 'first request', value: true },
			{ message: 'first request', value: false },
			{ message: 'steering message', value: false },
		]);
	});

	for (const duringActiveRequest of [true, false]) {
		test(`system notifications retain their provenance after ${duringActiveRequest ? 'steering an active' : 'resuming an idle'} task`, async () => {
			const started = new DeferredPromise<void>();
			const complete = new DeferredPromise<void>();
			const invocations: { message: string; isSystemInitiated: boolean; history: { message: string; isSystemInitiated: boolean }[] }[] = [];
			const canceled: string[] = [];
			const agentId = 'notificationAgent';
			testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(agentId, {
				async invoke(request, _progress, history, token) {
					invocations.push({
						message: request.message,
						isSystemInitiated: !!request.isSystemInitiated,
						history: history.map(entry => ({ message: entry.request.message, isSystemInitiated: !!entry.request.isSystemInitiated })),
					});
					testDisposables.add(token.onCancellationRequested(() => canceled.push(request.message)));
					if (invocations.length === 1) {
						started.complete();
						await complete.p;
					}
					return {};
				},
			}));
			const service = createChatService();
			const model = startSessionModel(service).object;
			const first = await service.sendRequest(model.sessionResource, 'task', { agentId });
			ChatSendResult.assertSent(first);
			await started.p;
			if (!duringActiveRequest) {
				complete.complete();
				await first.data.responseCompletePromise;
			}

			const notification = '[Terminal terminal-1 notification: command completed.]\nTerminal output:\nNOTIFY-DONE';
			const pending = await service.sendRequest(model.sessionResource, notification, { agentId, queue: ChatRequestQueueKind.Steering, isSystemInitiated: true });
			if (duringActiveRequest) {
				assert.ok(ChatSendResult.isQueued(pending));
				complete.complete();
				await first.data.responseCompletePromise;
			}
			const sent = ChatSendResult.isQueued(pending) ? await pending.deferred : pending;
			ChatSendResult.assertSent(sent);
			await sent.data.responseCompletePromise;
			const nextPending = await service.sendRequest(model.sessionResource, 'next notification', { agentId, queue: ChatRequestQueueKind.Steering, isSystemInitiated: true });
			const next = ChatSendResult.isQueued(nextPending) ? await nextPending.deferred : nextPending;
			ChatSendResult.assertSent(next);
			await next.data.responseCompletePromise;
			service.processPendingRequests(model.sessionResource);

			assert.deepStrictEqual({ invocations, canceled, pending: model.getPendingRequests().length }, {
				invocations: [
					{ message: 'task', isSystemInitiated: false, history: [] },
					{ message: notification, isSystemInitiated: true, history: [{ message: 'task', isSystemInitiated: false }] },
					{ message: 'next notification', isSystemInitiated: true, history: [{ message: 'task', isSystemInitiated: false }, { message: notification, isSystemInitiated: true }] },
				],
				canceled: [],
				pending: 0,
			});
		});
	}

	for (const { kind, sendOptions, expectedRequest, expectedInvocation } of [
		{
			kind: 'terminal system notification',
			sendOptions: { queue: ChatRequestQueueKind.Steering, isSystemInitiated: true, systemInitiatedLabel: '`npm run build` completed', terminalExecutionId: 'terminal-1' },
			expectedRequest: { isSystemInitiated: true, systemInitiatedLabel: '`npm run build` completed', terminalExecutionId: 'terminal-1', isHiddenFromTranscript: false },
			expectedInvocation: { isSystemInitiated: true, hideFromTranscript: undefined },
		},
		{
			kind: 'request hidden from the transcript',
			sendOptions: { hideFromTranscript: true },
			expectedRequest: { isSystemInitiated: undefined, systemInitiatedLabel: undefined, terminalExecutionId: undefined, isHiddenFromTranscript: true },
			expectedInvocation: { isSystemInitiated: undefined, hideFromTranscript: true },
		},
	]) {
		for (const preserveRequestId of [false, true]) {
			test(`retrying a ${kind} keeps its provenance with preserveRequestId=${preserveRequestId}`, async () => {
				const invocations: { isSystemInitiated?: boolean; hideFromTranscript?: boolean }[] = [];
				const agentId = 'notificationAgent';
				testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true }));
				testDisposables.add(chatAgentService.registerAgentImplementation(agentId, {
					async invoke(request) {
						invocations.push({ isSystemInitiated: request.isSystemInitiated, hideFromTranscript: request.hideFromTranscript });
						return {};
					},
				}));
				const service = createChatService();
				const model = testDisposables.add(startSessionModel(service)).object;
				const pending = await service.sendRequest(model.sessionResource, '[Terminal terminal-1 notification: command completed.]', { agentIdSilent: agentId, ...sendOptions });
				const sent = ChatSendResult.isQueued(pending) ? await pending.deferred : pending;
				ChatSendResult.assertSent(sent);
				await sent.data.responseCompletePromise;

				const original = model.getRequests()[0];
				await service.resendRequest(original, { attempt: original.attempt + 1 }, preserveRequestId);

				const retried = model.getRequests()[0];
				assert.deepStrictEqual({
					requests: model.getRequests().length,
					retried: { isSystemInitiated: retried.isSystemInitiated, systemInitiatedLabel: retried.systemInitiatedLabel, terminalExecutionId: retried.terminalExecutionId, isHiddenFromTranscript: retried.isHiddenFromTranscript },
					invocations,
				}, { requests: 1, retried: expectedRequest, invocations: [expectedInvocation, expectedInvocation] });
			});
		}
	}

	test('retrying a system notification uses the caller\'s provenance overrides over the original request', async () => {
		const invocations: { isSystemInitiated?: boolean; hideFromTranscript?: boolean }[] = [];
		const agentId = 'notificationAgent';
		testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(agentId, {
			async invoke(request) {
				invocations.push({ isSystemInitiated: request.isSystemInitiated, hideFromTranscript: request.hideFromTranscript });
				return {};
			},
		}));
		const service = createChatService();
		const model = testDisposables.add(startSessionModel(service)).object;
		const sent = await service.sendRequest(model.sessionResource, '[Terminal terminal-1 notification: command completed.]', {
			agentIdSilent: agentId,
			isSystemInitiated: true,
			systemInitiatedLabel: '`npm run build` completed',
			terminalExecutionId: 'terminal-1',
			hideFromTranscript: true,
		});
		ChatSendResult.assertSent(sent);
		await sent.data.responseCompletePromise;

		const original = model.getRequests()[0];
		await service.resendRequest(original, {
			attempt: original.attempt + 1,
			isSystemInitiated: false,
			systemInitiatedLabel: '`npm test` completed',
			terminalExecutionId: 'terminal-2',
			hideFromTranscript: false,
		});

		const retried = model.getRequests()[0];
		assert.deepStrictEqual({
			requests: model.getRequests().length,
			retried: { isSystemInitiated: retried.isSystemInitiated, systemInitiatedLabel: retried.systemInitiatedLabel, terminalExecutionId: retried.terminalExecutionId, isHiddenFromTranscript: retried.isHiddenFromTranscript },
			invocations,
		}, {
			requests: 1,
			retried: { isSystemInitiated: false, systemInitiatedLabel: '`npm test` completed', terminalExecutionId: 'terminal-2', isHiddenFromTranscript: false },
			invocations: [{ isSystemInitiated: true, hideFromTranscript: true }, { isSystemInitiated: false, hideFromTranscript: false }],
		});
	});

	for (const { name, firstIsSystem, secondIsSystem, expectedInvocations, expectedYields, expectedLabel } of [
		{ name: 'two notifications', firstIsSystem: true, secondIsSystem: true, expectedInvocations: [{ message: 'message 1\n\nmessage 2', isSystemInitiated: true }], expectedYields: ['task'], expectedLabel: 'Terminal completed' },
		{ name: 'notification then user input', firstIsSystem: true, secondIsSystem: false, expectedInvocations: [{ message: 'message 1', isSystemInitiated: true }, { message: 'message 2', isSystemInitiated: false }], expectedYields: ['task', 'message 1'], expectedLabel: undefined },
		{ name: 'user input then notification', firstIsSystem: false, secondIsSystem: true, expectedInvocations: [{ message: 'message 1', isSystemInitiated: false }, { message: 'message 2', isSystemInitiated: true }], expectedYields: ['task', 'message 1'], expectedLabel: 'Terminal completed' },
	]) {
		test(`steering batches preserve user turn boundaries: ${name}`, async () => {
			const started = new DeferredPromise<void>();
			const complete = new DeferredPromise<void>();
			const invoked: { message: string; isSystemInitiated: boolean }[] = [];
			const messagesByRequestId = new Map<string, string>();
			const yieldedRequestIds: string[] = [];
			const agentId = 'notificationAgent';
			testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(agentId, {
				async invoke(request) {
					messagesByRequestId.set(request.requestId, request.message);
					invoked.push({ message: request.message, isSystemInitiated: !!request.isSystemInitiated });
					if (invoked.length === 1) {
						started.complete();
						await complete.p;
					}
					return {};
				},
				setYieldRequested(requestId, value) {
					if (value) {
						yieldedRequestIds.push(requestId);
					}
				},
			}));
			const service = createChatService();
			const model = startSessionModel(service).object;
			const first = await service.sendRequest(model.sessionResource, 'task', { agentId });
			ChatSendResult.assertSent(first);
			await started.p;
			const pending = [];
			for (const [i, isSystemInitiated] of [firstIsSystem, secondIsSystem].entries()) {
				const result = await service.sendRequest(model.sessionResource, `message ${i + 1}`, {
					agentIdSilent: agentId,
					queue: ChatRequestQueueKind.Steering,
					isSystemInitiated,
					systemInitiatedLabel: isSystemInitiated ? 'Terminal completed' : undefined,
				});
				assert.ok(ChatSendResult.isQueued(result));
				pending.push(result);
			}
			complete.complete();
			await first.data.responseCompletePromise;
			for (const queued of pending) {
				const result = await queued.deferred;
				ChatSendResult.assertSent(result);
				await result.data.responseCompletePromise;
			}
			assert.deepStrictEqual({ invoked, yields: yieldedRequestIds.map(id => messagesByRequestId.get(id)), label: model.lastRequest?.systemInitiatedLabel, pending: model.getPendingRequests().length }, {
				invoked: [{ message: 'task', isSystemInitiated: false }, ...expectedInvocations],
				yields: expectedYields,
				label: expectedLabel,
				pending: 0,
			});
		});
	}

	test('multiple steering messages are combined into a single request', async () => {
		const requestStarted = new DeferredPromise<void>();
		const completeRequest = new DeferredPromise<void>();
		const invokedRequests: string[] = [];

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				invokedRequests.push(request.message);
				if (invokedRequests.length === 1) {
					requestStarted.complete();
					await completeRequest.p;
				}
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('slowAgent', { ...getAgentData('slowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowAgent', slowAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		// Start a request that will wait
		const response = await testService.sendRequest(model.sessionResource, 'first request', { agentId: 'slowAgent' });
		ChatSendResult.assertSent(response);

		// Wait for the agent to start processing
		await requestStarted.p;

		// Queue 3 steering messages while the first request is in progress
		const steering1 = await testService.sendRequest(model.sessionResource, 'steering1', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Steering });
		const steering2 = await testService.sendRequest(model.sessionResource, 'steering2', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Steering });
		const steering3 = await testService.sendRequest(model.sessionResource, 'steering3', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Steering });
		assert.ok(ChatSendResult.isQueued(steering1));
		assert.ok(ChatSendResult.isQueued(steering2));
		assert.ok(ChatSendResult.isQueued(steering3));

		// Complete the first request - should trigger processing of combined steering requests
		completeRequest.complete();
		await response.data.responseCompletePromise;

		// Wait for all deferred promises to resolve
		await steering1.deferred;
		await steering2.deferred;
		await steering3.deferred;

		// Should have only invoked 2 requests: the initial and the combined steering
		assert.strictEqual(invokedRequests.length, 2, 'Should have only 2 invocations (initial + combined steering)');
		// The combined message includes all steering texts joined with \n\n
		assert.ok(invokedRequests[1].includes('steering1'), 'Combined message should include steering1');
		assert.ok(invokedRequests[1].includes('steering2'), 'Combined message should include steering2');
		assert.ok(invokedRequests[1].includes('steering3'), 'Combined message should include steering3');
		assert.ok(invokedRequests[1].includes('\n\n'), 'Combined message should use \\n\\n as separator');
	});

	test('steering message on a streamed (activeResponseCallback) session dispatches immediately, mid-turn', async () => {
		// True mid-turn steering: a steering message sent while a streamed turn is in progress is
		// dispatched to the participant immediately (which POSTs the steer server-side), instead of
		// waiting for the turn to complete.
		const sessionType = 'remote-streamed-steer';
		const sessionResource = URI.from({ scheme: sessionType, path: '/streamed-session' });

		const isCompleteObs: ISettableObservable<boolean> = observableValue('isComplete', false);

		const mockSessionsService = new MockChatSessionsService();
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: (resource: URI): Promise<IChatSession> => Promise.resolve({
				sessionResource: resource,
				// History ends with a request, so the session has an in-progress (cancellable) turn.
				history: [{ type: 'request', prompt: 'initial task', participant: sessionType }],
				progressObs: constObservable<IChatProgress[]>([]),
				isCompleteObs,
				interruptActiveResponseCallback: async () => false,
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const invokedMessages: string[] = [];
		const steeringInvoked = new DeferredPromise<void>();
		const agent: IChatAgentImplementation = {
			async invoke(request) {
				invokedMessages.push(request.message);
				steeringInvoked.complete();
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, agent));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const steering = await testService.sendRequest(sessionResource, 'steering message', { agentId: sessionType, queue: ChatRequestQueueKind.Steering });
		assert.ok(ChatSendResult.isQueued(steering));

		// Dispatched immediately, without the streamed turn completing (isCompleteObs stays false).
		await steeringInvoked.p;
		await steering.deferred;
		await timeout(0); // let the post-dispatch tracking restore run

		assert.strictEqual(invokedMessages.filter(m => m.includes('steering message')).length, 1, 'steering message should be dispatched exactly once, immediately');
		const model = testService.getSession(sessionResource) as ChatModel;
		assert.strictEqual(model.getPendingRequests().length, 0, 'steering message should be dispatched, not left queued');

		// In-progress tracking is preserved for the still-active stream: a plain send is rejected.
		const plain = await testService.sendRequest(sessionResource, 'plain message', { agentId: sessionType });
		assert.strictEqual(plain.kind, 'rejected');

		// Completing the streamed turn must not re-dispatch the already-sent steering message.
		isCompleteObs.set(true, undefined);
		await timeout(0);
		assert.strictEqual(invokedMessages.filter(m => m.includes('steering message')).length, 1, 'steering message must not be dispatched again on completion');
	});

	test('queued (non-steering) message is flushed when a streamed (activeResponseCallback) turn completes (fix for cloud-session queue limbo)', async () => {
		// A non-steering queued message is not dispatched mid-turn; it must be flushed when the
		// streamed turn completes (previously it was stranded in the pending queue forever).
		const sessionType = 'remote-streamed-queue';
		const sessionResource = URI.from({ scheme: sessionType, path: '/streamed-session' });

		const isCompleteObs: ISettableObservable<boolean> = observableValue('isComplete', false);

		const mockSessionsService = new MockChatSessionsService();
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: (resource: URI): Promise<IChatSession> => Promise.resolve({
				sessionResource: resource,
				history: [{ type: 'request', prompt: 'initial task', participant: sessionType }],
				progressObs: constObservable<IChatProgress[]>([]),
				isCompleteObs,
				interruptActiveResponseCallback: async () => false,
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const invokedMessages: string[] = [];
		const invoked = new DeferredPromise<void>();
		const agent: IChatAgentImplementation = {
			async invoke(request) {
				invokedMessages.push(request.message);
				invoked.complete();
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, agent));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const queued = await testService.sendRequest(sessionResource, 'queued message', { agentId: sessionType, queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(queued));

		const model = testService.getSession(sessionResource) as ChatModel;
		assert.strictEqual(model.getPendingRequests().length, 1, 'queued message should wait while the streamed turn is in progress');

		isCompleteObs.set(true, undefined);
		await invoked.p;

		assert.ok(invokedMessages.some(m => m.includes('queued message')), 'queued message should be sent once the streamed turn completes');
		assert.strictEqual(model.getPendingRequests().length, 0, 'no pending requests should remain after the flush');
	});

	for (const savedAgent of [false, true]) {
		for (const explicitModel of [undefined, 'opus']) {
			test(`required agent forwards the validated ${explicitModel ? 'explicit' : 'saved'} model (${savedAgent ? 'restored' : 'submitted'} agent)`, async () => {
				const uri = URI.file('/workspace/required.agent.md');
				const prompts = new MockPromptsService();
				prompts.setCustomModes([upcastPartial<ICustomAgent>({ uri, enabled: true, model: ['sonnet', 'opus'], modelPolicy: 'required' })]);
				instantiationService.stub(IPromptsService, prompts);
				const metadata: ILanguageModelChatMetadata = {
					id: 'sonnet', name: 'Sonnet', vendor: 'copilot', version: '1.0', family: 'sonnet',
					extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024,
					isDefaultForLocation: {},
				};
				instantiationService.stub(ILanguageModelsService, new class extends NullLanguageModelsService {
					override getLanguageModelIds(): string[] { return ['sonnet', 'opus']; }
					override lookupLanguageModel(id: string): ILanguageModelChatMetadata | undefined {
						return ['sonnet', 'opus'].includes(id) ? { ...metadata, id, name: id } : undefined;
					}
				});
				const receivedModels: (string | undefined)[] = [];
				const agentId = 'requiredModelAgent';
				testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true, modes: [ChatModeKind.Ask, ChatModeKind.Agent] }));
				testDisposables.add(chatAgentService.registerAgentImplementation(agentId, {
					async invoke(request) {
						receivedModels.push(request.userSelectedModelId);
						return {};
					},
				}));
				const service = createChatService();
				const model = startSessionModel(service).object;
				model.inputModel.setState({
					selectedModel: { identifier: 'sonnet', metadata },
					...(savedAgent ? { mode: { id: uri.toString(), kind: ChatModeKind.Agent } } : {}),
				});
				const result = await service.sendRequest(model.sessionResource, 'Send with the required model', {
					agentId, userSelectedModelId: explicitModel,
					...(savedAgent ? {} : {
						modeInfo: { kind: ChatModeKind.Agent, isBuiltin: false, modeInstructions: { uri, name: 'Required', content: '', toolReferences: [] }, telemetryModeId: 'custom', applyCodeBlockSuggestionId: undefined },
					}),
				});
				ChatSendResult.assertSent(result);
				await result.data.responseCompletePromise;
				assert.deepStrictEqual(receivedModels, [explicitModel ?? 'sonnet']);
			});
		}

		test(`required agent blocks a direct send without changing the draft (${savedAgent ? 'restored' : 'submitted'} agent)`, async () => {
			const uri = URI.file('/workspace/required.agent.md');
			const prompts = new MockPromptsService();
			prompts.setCustomModes([upcastPartial<ICustomAgent>({ uri, enabled: true, model: ['sonnet'], modelPolicy: 'required' })]);
			instantiationService.stub(IPromptsService, prompts);
			const service = createChatService();
			const model = startSessionModel(service).object;
			model.inputModel.setState({ inputText: 'Keep my draft', ...(savedAgent ? { mode: { id: uri.toString(), kind: ChatModeKind.Agent } } : {}) });
			await assert.rejects(() => service.sendRequest(model.sessionResource, 'Do not send', savedAgent ? {} : {
				modeInfo: { kind: ChatModeKind.Agent, isBuiltin: false, modeInstructions: { uri, name: 'Required', content: '', toolReferences: [] }, telemetryModeId: 'custom', applyCodeBlockSuggestionId: undefined },
			}), /No model required by the selected agent is currently available/);
			assert.deepStrictEqual({ draft: model.inputModel.state.get()?.inputText, requests: model.getRequests().length }, { draft: 'Keep my draft', requests: 0 });
		});
	}

	test('disabled Claude hooks hint is shown once per workspace (fix for #295079)', async () => {
		// Set up a prompts service that reports disabled Claude hooks
		const mockPromptsService = new class extends MockPromptsService {
			override getHooks(_token: CancellationToken): Promise<IConfiguredHooksInfo> {
				return Promise.resolve({ hooks: {}, hasDisabledClaudeHooks: true });
			}
		}();
		instantiationService.stub(IPromptsService, mockPromptsService);

		const storageService = instantiationService.get(IStorageService);
		const disabledHintsKey = 'chat.disabledClaudeHooks.notification';

		// Before any request, the storage key should not be set
		assert.strictEqual(storageService.getBoolean(disabledHintsKey, StorageScope.WORKSPACE), undefined);

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		// Disabled hooks are reported for every request, but the hint should only be shown once per workspace.
		const response = await testService.sendRequest(model.sessionResource, 'test request');
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		// The hint should have been shown, and the key set to true
		assert.strictEqual(storageService.getBoolean(disabledHintsKey, StorageScope.WORKSPACE), true, 'Flag should be set after showing the hint');

		// Verify the response contains the disabledClaudeHooks part
		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1);
		const responseParts = requests[0].response?.response.value ?? [];
		const hasHookHint = responseParts.some(part => part.kind === 'disabledClaudeHooks');
		assert.ok(hasHookHint, 'Response should contain the disabledClaudeHooks hint');

		// Sending another request should NOT show the hint again (shown only once per workspace)
		const response2 = await testService.sendRequest(model.sessionResource, 'second request');
		ChatSendResult.assertSent(response2);
		await response2.data.responseCompletePromise;

		const requests2 = model.getRequests();
		assert.strictEqual(requests2.length, 2);
		const responseParts2 = requests2[1].response?.response.value ?? [];
		const hasHookHint2 = responseParts2.some(part => part.kind === 'disabledClaudeHooks');
		assert.ok(!hasHookHint2, 'Response should NOT contain the disabledClaudeHooks hint on second request');
	});

	test('disabled Claude hooks hint is not consumed when no disabled hooks (fix for #295079)', async () => {
		// Set up a prompts service that simulates the setup agent first pass (no disabled hooks)
		// followed by the real resent request (with disabled hooks).
		const mockPromptsService = new class extends MockPromptsService {
			private _callCount = 0;
			override getHooks(_token: CancellationToken): Promise<IConfiguredHooksInfo> {
				this._callCount++;
				// First call (setup agent): no disabled hooks
				// Second call (real request after resend): disabled hooks present
				return Promise.resolve({ hooks: {}, hasDisabledClaudeHooks: this._callCount > 1 });
			}
		}();
		instantiationService.stub(IPromptsService, mockPromptsService);

		const storageService = instantiationService.get(IStorageService);
		const disabledHintsKey = 'chat.disabledClaudeHooks.notification';

		// First request: no disabled hooks (simulates setup agent pass)
		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const response = await testService.sendRequest(model.sessionResource, 'first request');
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		// Flag should NOT be set because no hint was shown
		assert.strictEqual(storageService.getBoolean(disabledHintsKey, StorageScope.WORKSPACE), undefined, 'Flag should not be set when no disabled hooks');

		const firstRequest = model.getRequests()[0];
		assert.ok(firstRequest, 'Expected the initial request to exist before resend');
		const structuralChanges: string[] = [];
		testDisposables.add(model.onDidChange(event => {
			if (event.kind === 'removeRequest' || event.kind === 'addRequest') {
				structuralChanges.push(event.kind);
			}
		}));

		// Resend the original request: now disabled hooks are present (simulates resend after setup)
		await testService.resendRequest(firstRequest, undefined, true);

		// Now the flag should be set and the hint shown
		assert.strictEqual(storageService.getBoolean(disabledHintsKey, StorageScope.WORKSPACE), true, 'Flag should be set after showing the hint');

		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1, 'Resend should replace the original request');
		assert.strictEqual(requests[0].id, firstRequest.id, 'Preserved resend should keep the original request id');
		assert.strictEqual(requests[0], firstRequest, 'Preserved resend should reuse the original request model');
		assert.deepStrictEqual(structuralChanges, [], 'Preserved resend should not remove and recreate the transcript row');
		const responseParts2 = requests[0].response?.response.value ?? [];
		const hasHookHint2 = responseParts2.some(part => part.kind === 'disabledClaudeHooks');
		assert.ok(hasHookHint2, 'Response should contain the disabledClaudeHooks hint on second request');
	});

	test('resendRequest honors an agent selected outside the parsed request', async () => {
		const retryAgentId = 'retryAgent';
		const invokedRequestIds: string[] = [];
		testDisposables.add(chatAgentService.registerAgent(retryAgentId, getAgentData(retryAgentId)));
		testDisposables.add(chatAgentService.registerAgentImplementation(retryAgentId, {
			async invoke(request) {
				invokedRequestIds.push(request.requestId);
				return {};
			},
		}));
		testDisposables.add(chatAgentService.registerChatParticipantDetectionProvider(1, {
			provideParticipantDetection: async () => ({ participant: 'testAgent' }),
		}));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;
		const response = await testService.sendRequest(model.sessionResource, 'retry me', { agentIdSilent: retryAgentId });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		const firstRequest = model.getRequests()[0];

		await testService.resendRequest(firstRequest, { agentId: retryAgentId }, true);

		assert.deepStrictEqual({
			invokedRequestIds,
			requestIds: model.getRequests().map(request => request.id),
		}, {
			invokedRequestIds: [firstRequest.id, firstRequest.id],
			requestIds: [firstRequest.id],
		});
	});

	test('cancelCurrentRequestForSession waits for response completion', async () => {
		const requestStarted = new DeferredPromise<void>();
		const completeRequest = new DeferredPromise<void>();

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				requestStarted.complete();
				const listener = token.onCancellationRequested(() => {
					listener.dispose();
					// Simulate some cleanup delay before completing
					setTimeout(() => completeRequest.complete(), 10);
				});
				await completeRequest.p;
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('slowAgent', { ...getAgentData('slowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowAgent', slowAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const response = await testService.sendRequest(model.sessionResource, 'test request', { agentId: 'slowAgent' });
		ChatSendResult.assertSent(response);

		await requestStarted.p;

		// Cancel and await - should wait for the response to complete
		await testService.cancelCurrentRequestForSession(model.sessionResource, 'test');

		// After cancel resolves, the response model should have a result
		const lastRequest = model.getRequests()[0];
		assert.ok(lastRequest.response, 'Response should exist after cancellation completes');
		assert.strictEqual(lastRequest.response.state, ResponseModelState.Cancelled, 'Response should be in Cancelled state');
	});

	test('cancelCurrentRequestForSession returns after timeout if response does not complete', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const requestStarted = new DeferredPromise<void>();
		const completeRequest = new DeferredPromise<void>();

		const hangingAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				requestStarted.complete();
				// Wait for external signal, ignoring cancellation to simulate a hung agent
				await completeRequest.p;
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('hangingAgent', { ...getAgentData('hangingAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('hangingAgent', hangingAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const response = await testService.sendRequest(model.sessionResource, 'test request', { agentId: 'hangingAgent' });
		ChatSendResult.assertSent(response);

		await requestStarted.p;

		// Cancel should return after timeout even though the agent has not completed.
		// Use faked timers so raceTimeout's 1s setTimeout fires instantly.
		await testService.cancelCurrentRequestForSession(model.sessionResource, 'test');

		// Let the agent finish so the test cleans up properly
		completeRequest.complete();
		await response.data.responseCompletePromise;
	}));

	test('pending requests can be removed from one session and re-sent on another', async () => {
		const requestStarted = new DeferredPromise<void>();
		const completeRequest = new DeferredPromise<void>();
		const invokedMessages: string[] = [];

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				invokedMessages.push(request.message);
				if (invokedMessages.length === 1) {
					requestStarted.complete();
					await completeRequest.p;
				}
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('slowAgent', { ...getAgentData('slowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowAgent', slowAgent));

		const testService = createChatService();
		const sourceRef = testDisposables.add(startSessionModel(testService));
		const source = sourceRef.object;

		// Start a blocking request on source
		const response = await testService.sendRequest(source.sessionResource, 'first request', { agentId: 'slowAgent' });
		ChatSendResult.assertSent(response);
		await requestStarted.p;

		// Queue a request while the first is in progress
		const queued = await testService.sendRequest(source.sessionResource, 'queued request', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(queued));

		// Remove the queued request from source
		const pendingId = source.getPendingRequests()[0].request.id;
		testService.removePendingRequest(source.sessionResource, pendingId);
		assert.strictEqual(source.getPendingRequests().length, 0);

		// Re-send it on a new target session through the normal queue path
		const targetRef = testDisposables.add(startSessionModel(testService));
		const target = targetRef.object;
		const resent = await testService.sendRequest(target.sessionResource, 'queued request', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		assert.ok(ChatSendResult.isQueued(resent));
		assert.strictEqual(target.getPendingRequests().length, 1);

		// Complete the first request so the source loop finishes
		completeRequest.complete();
		await response.data.responseCompletePromise;

		// Process the target queue — the re-sent request should be invoked
		testService.processPendingRequests(target.sessionResource);
		const result = await resent.deferred;
		assert.ok(ChatSendResult.isSent(result));
		await result.data.responseCompletePromise;

		// The agent should have been invoked twice: first request + re-sent queued request
		assert.strictEqual(invokedMessages.length, 2);
		assert.ok(invokedMessages[1].includes('queued request'));
	});

	test('syncPendingRequestsFromRemote adds, reorders and removes pending requests preserving ids', async () => {
		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		testService.syncPendingRequestsFromRemote(model.sessionResource, [
			{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, message: 'first remote message' },
			{ id: 'remote-2', kind: ChatRequestQueueKind.Queued, message: 'second remote message' },
		]);
		assert.deepStrictEqual(
			model.getPendingRequests().map(p => ({ id: p.request.id, kind: p.kind, text: p.request.message.text })),
			[
				{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, text: 'first remote message' },
				{ id: 'remote-2', kind: ChatRequestQueueKind.Queued, text: 'second remote message' },
			],
		);

		const firstRequest = model.getPendingRequests()[0].request;

		// Reorder, drop one, add a steering message and update text of the survivor.
		testService.syncPendingRequestsFromRemote(model.sessionResource, [
			{ id: 'remote-steer', kind: ChatRequestQueueKind.Steering, message: 'steer now' },
			{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, message: 'first remote message' },
		]);
		assert.deepStrictEqual(
			model.getPendingRequests().map(p => ({ id: p.request.id, kind: p.kind, text: p.request.message.text })),
			[
				{ id: 'remote-steer', kind: ChatRequestQueueKind.Steering, text: 'steer now' },
				{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, text: 'first remote message' },
			],
		);
		assert.strictEqual(model.getPendingRequests()[1].request, firstRequest, 'unchanged messages should not be rebuilt');

		testService.syncPendingRequestsFromRemote(model.sessionResource, []);
		assert.strictEqual(model.getPendingRequests().length, 0);
	});

	test('syncPendingRequestsFromRemote atomically emits the final state and no-ops when it already matches', async () => {
		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		testService.syncPendingRequestsFromRemote(model.sessionResource, [
			{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, message: 'old remote message' },
			{ id: 'remote-2', kind: ChatRequestQueueKind.Queued, message: 'removed remote message' },
		]);

		const snapshots: { id: string; kind: ChatRequestQueueKind; text: string }[][] = [];
		testDisposables.add(model.onDidChangePendingRequests(() => {
			snapshots.push(model.getPendingRequests().map(p => ({ id: p.request.id, kind: p.kind, text: p.request.message.text })));
		}));

		const remote = [
			{ id: 'remote-steer', kind: ChatRequestQueueKind.Steering, message: 'steer now' },
			{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, message: 'updated remote message' },
		];
		testService.syncPendingRequestsFromRemote(model.sessionResource, remote);
		testService.syncPendingRequestsFromRemote(model.sessionResource, remote);

		assert.deepStrictEqual(snapshots, [[
			{ id: 'remote-steer', kind: ChatRequestQueueKind.Steering, text: 'steer now' },
			{ id: 'remote-1', kind: ChatRequestQueueKind.Queued, text: 'updated remote message' },
		]]);
	});

	test('syncPendingRequestsFromRemote re-renders a pending request whose text is replaced in place', () => {
		const service = createChatService();
		const model = testDisposables.add(startSessionModel(service)).object;
		const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
		const remote = { id: 'remote-1', kind: ChatRequestQueueKind.Queued, message: 'write the alphabet in reverse' };
		const pendingRow = () => {
			const row = viewModel.getItems().filter(isRequestVM).find(item => item.id === remote.id);
			assert.ok(row, `Expected a request row with id ${remote.id}`);
			return { dataId: row.dataId, text: row.messageText };
		};

		service.syncPendingRequestsFromRemote(model.sessionResource, [remote]);
		const original = pendingRow();
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...remote, message: 'write a to u' }]);
		const replaced = pendingRow();
		service.syncPendingRequestsFromRemote(model.sessionResource, [remote]);
		const restored = pendingRow();

		// The list reuses a rendered row while its dataId is unchanged, so every text change must produce a new dataId.
		assert.deepStrictEqual({
			texts: [original.text, replaced.text, restored.text],
			distinctDataIds: new Set([original.dataId, replaced.dataId, restored.dataId]).size,
		}, {
			texts: ['write the alphabet in reverse', 'write a to u', 'write the alphabet in reverse'],
			distinctDataIds: 3,
		});
	});

	test('syncPendingRequestsFromRemote preserves request ids and updates delegated message metadata', () => {
		const testService = createChatService();
		const model = testDisposables.add(startSessionModel(testService)).object;
		const request = {
			id: 'remote-delegated', kind: ChatRequestQueueKind.Queued, message: 'Delegated message',
			modelId: 'agent-host-copilot:claude-opus-4.8', modelConfiguration: { reasoningEffort: 'high' },
			agentHostMessageOrigin: { kind: MessageKind.Agent },
		};
		const firstMetadata = { 'test.provenance': { source: 'first' } };
		const secondMetadata = { 'test.provenance': { source: 'second' } };
		testService.syncPendingRequestsFromRemote(model.sessionResource, [{ ...request, metadata: firstMetadata }]);
		const first = model.getPendingRequests()[0];
		testService.syncPendingRequestsFromRemote(model.sessionResource, [{ ...request, metadata: secondMetadata }]);
		const second = model.getPendingRequests()[0];
		testService.syncPendingRequestsFromRemote(model.sessionResource, [{ ...request, metadata: { ...secondMetadata } }]);
		const unchanged = model.getPendingRequests()[0];
		testService.syncPendingRequestsFromRemote(model.sessionResource, [request]);
		assert.deepStrictEqual({
			first: first.sendOptions.metadata,
			second: second.sendOptions.metadata,
			unchanged: unchanged === second,
			requestIds: [first.request.id, second.request.id],
			cleared: model.getPendingRequests()[0].sendOptions.metadata,
			modelId: second.sendOptions.userSelectedModelId,
			modelConfiguration: second.sendOptions.userSelectedModelConfiguration,
		}, {
			first: firstMetadata, second: secondMetadata, unchanged: true, requestIds: [request.id, request.id], cleared: undefined,
			modelId: request.modelId, modelConfiguration: request.modelConfiguration,
		});
	});

	test('syncPendingRequestsFromRemote updates and removes artifact action snapshots without rebuilding unchanged requests', () => {
		const service = createChatService();
		const model = testDisposables.add(startSessionModel(service)).object;
		const request: IRemotePendingRequest = {
			id: 'remote-artifact', kind: ChatRequestQueueKind.Queued, message: 'Analyse the scorecard.',
			isSystemInitiated: true, agentHostMessageOrigin: { kind: MessageKind.SystemNotification },
		};
		const firstPresentation = createTestArtifactRequestPresentation();
		const secondPresentation = createTestArtifactRequestPresentation({ source: 'manual' });
		let changes = 0;
		testDisposables.add(model.onDidChangePendingRequests(() => changes++));
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...request, requestSource: 'artifactIntegration', artifactRequest: firstPresentation }]);
		const first = model.getPendingRequests()[0].request;
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...request, requestSource: 'artifactIntegration', artifactRequest: secondPresentation }]);
		const second = model.getPendingRequests()[0].request;
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...request, requestSource: 'artifactIntegration', artifactRequest: structuredClone(secondPresentation) }]);
		const unchanged = model.getPendingRequests()[0].request === second;
		service.syncPendingRequestsFromRemote(model.sessionResource, [request]);
		const cleared = model.getPendingRequests()[0].request;
		assert.deepStrictEqual({
			changes, unchanged,
			first: first.artifactRequest, second: second.artifactRequest, cleared: cleared.artifactRequest,
			sources: [first.requestSource, second.requestSource, cleared.requestSource],
			ids: [first.id, second.id, cleared.id],
			messages: [first.message.text, second.message.text, cleared.message.text],
		}, {
			changes: 3, unchanged: true,
			first: firstPresentation, second: secondPresentation, cleared: undefined,
			sources: ['artifactIntegration', 'artifactIntegration', undefined],
			ids: [request.id, request.id, request.id],
			messages: [request.message, request.message, request.message],
		});
	});

	test('remote pending requests reconcile model-only edits and preserve selections on legacy text updates', async () => {
		const service = createChatService();
		const model = testDisposables.add(startSessionModel(service)).object;
		const modelId = 'agent-host-copilot:claude-opus-4.8';
		const modelConfiguration = { reasoningEffort: 'xhigh' };
		const remote = [
			{ id: 'steer', kind: ChatRequestQueueKind.Steering, message: 'steer', modelId, modelConfiguration },
			{ id: 'queue', kind: ChatRequestQueueKind.Queued, message: 'queue', modelId, modelConfiguration },
		];
		let changes = 0;
		testDisposables.add(model.onDidChangePendingRequests(() => changes++));
		service.syncPendingRequestsFromRemote(model.sessionResource, remote);
		const original = model.getPendingRequests()[0];
		service.syncPendingRequestsFromRemote(model.sessionResource, remote.map(request => ({ ...request, modelConfiguration: { ...modelConfiguration } })));
		const unchanged = model.getPendingRequests()[0] === original;
		service.syncPendingRequestsFromRemote(model.sessionResource, [
			{ ...remote[0], modelConfiguration: { reasoningEffort: 'max' } },
			{ ...remote[1], modelId: 'agent-host-copilot:auto', modelConfiguration: undefined },
		]);
		service.syncPendingRequestsFromRemote(model.sessionResource, [
			{ id: 'steer', kind: ChatRequestQueueKind.Steering, message: 'edited steer' },
			{ id: 'queue', kind: ChatRequestQueueKind.Queued, message: 'edited queue' },
		]);

		assert.deepStrictEqual({
			unchanged,
			changes,
			requests: model.getPendingRequests().map(pending => ({
				message: pending.request.message.text,
				modelId: pending.request.modelId,
				modelConfiguration: pending.request.modelConfiguration,
				sentModelId: pending.sendOptions.userSelectedModelId,
				sentModelConfiguration: pending.sendOptions.userSelectedModelConfiguration,
			})),
		}, {
			unchanged: true,
			changes: 3,
			requests: [
				{ message: 'edited steer', modelId, modelConfiguration: { reasoningEffort: 'max' }, sentModelId: modelId, sentModelConfiguration: { reasoningEffort: 'max' } },
				{ message: 'edited queue', modelId: 'agent-host-copilot:auto', modelConfiguration: undefined, sentModelId: 'agent-host-copilot:auto', sentModelConfiguration: undefined },
			],
		});
	});

	test('sendPendingRequestImmediately cancels current and sends the queued message on local sessions', async () => {
		const firstStarted = new DeferredPromise<void>();
		const secondInvoked = new DeferredPromise<void>();
		const invokedMessages: string[] = [];

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				invokedMessages.push(request.message);
				if (invokedMessages.length === 1) {
					firstStarted.complete();
					await new Promise<void>(resolve => {
						const listener = token.onCancellationRequested(() => { listener.dispose(); resolve(); });
					});
				} else {
					secondInvoked.complete();
				}
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('slowAgent', { ...getAgentData('slowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowAgent', slowAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const response = await testService.sendRequest(model.sessionResource, 'first request', { agentId: 'slowAgent' });
		ChatSendResult.assertSent(response);
		await firstStarted.p;

		const queued = await testService.sendRequest(model.sessionResource, 'queued message', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(queued));

		const pendingId = model.getPendingRequests()[0].request.id;
		await testService.sendPendingRequestImmediately(model.sessionResource, pendingId);
		await secondInvoked.p;

		assert.strictEqual(invokedMessages.length, 2);
		assert.ok(invokedMessages[1].includes('queued message'));
		assert.strictEqual(model.getPendingRequests().length, 0);
	});

	test('sendPendingRequestImmediately does not ask a queued message to yield to steering behind it', async () => {
		const firstStarted = new DeferredPromise<void>();
		const invokedMessages: string[] = [];
		const messagesByRequestId = new Map<string, string>();
		const yieldedRequestIds: string[] = [];
		testDisposables.add(chatAgentService.registerAgent('sendNowAgent', { ...getAgentData('sendNowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('sendNowAgent', {
			async invoke(request, _progress, _history, token) {
				messagesByRequestId.set(request.requestId, request.message);
				invokedMessages.push(request.message);
				if (invokedMessages.length === 1) {
					firstStarted.complete();
					await new Promise<void>(resolve => {
						const listener = token.onCancellationRequested(() => { listener.dispose(); resolve(); });
					});
				}
				return {};
			},
			setYieldRequested(requestId, value) {
				if (value) {
					yieldedRequestIds.push(requestId);
				}
			},
		}));

		const testService = createChatService();
		const model = testDisposables.add(startSessionModel(testService)).object;
		const first = await testService.sendRequest(model.sessionResource, 'first request', { agentId: 'sendNowAgent' });
		ChatSendResult.assertSent(first);
		await firstStarted.p;

		const steering = await testService.sendRequest(model.sessionResource, 'steering message', { agentIdSilent: 'sendNowAgent', queue: ChatRequestQueueKind.Steering });
		const queued = await testService.sendRequest(model.sessionResource, 'queued message', { agentIdSilent: 'sendNowAgent', queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(steering) && ChatSendResult.isQueued(queued));
		await testService.sendPendingRequestImmediately(model.sessionResource, model.getPendingRequests()[1].request.id);
		for (const pending of [queued, steering]) {
			const result = await pending.deferred;
			ChatSendResult.assertSent(result);
			await result.data.responseCompletePromise;
		}

		assert.deepStrictEqual({ invokedMessages, yields: yieldedRequestIds.map(id => messagesByRequestId.get(id)) }, {
			invokedMessages: ['first request', 'queued message', 'steering message'],
			yields: ['first request'],
		});
	});

	for (const action of ['stop', 'send now'] as const) {
		test(`${action === 'stop' ? 'stopping a request drops' : 'sending a queued message now keeps'} the system notifications queued while it ran`, async () => {
			const firstStarted = new DeferredPromise<void>();
			const invokedMessages: string[] = [];
			const agentId = 'stopAgent';
			testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(agentId, {
				async invoke(request, _progress, _history, token) {
					invokedMessages.push(request.message);
					if (invokedMessages.length === 1) {
						firstStarted.complete();
						await new Promise<void>(resolve => {
							const listener = token.onCancellationRequested(() => { listener.dispose(); resolve(); });
						});
					}
					return {};
				},
			}));

			const testService = createChatService();
			const model = testDisposables.add(startSessionModel(testService)).object;
			const first = await testService.sendRequest(model.sessionResource, 'first request', { agentId });
			ChatSendResult.assertSent(first);
			await firstStarted.p;

			const notificationText = '[Terminal terminal-1 notification: command completed.]\nTerminal output:\nDONE';
			const steering = await testService.sendRequest(model.sessionResource, 'steering message', { agentIdSilent: agentId, queue: ChatRequestQueueKind.Steering });
			const notification = await testService.sendRequest(model.sessionResource, notificationText, { agentIdSilent: agentId, queue: ChatRequestQueueKind.Steering, isSystemInitiated: true, terminalExecutionId: 'terminal-1' });
			assert.ok(ChatSendResult.isQueued(steering) && ChatSendResult.isQueued(notification));

			if (action === 'stop') {
				await testService.cancelCurrentRequestForSession(model.sessionResource, 'cancelAction');
				await first.data.responseCompletePromise;

				// The user's own message stays queued; the notification for the stopped request is gone.
				assert.deepStrictEqual({
					notification: await notification.deferred,
					pending: model.getPendingRequests().map(pending => pending.request.message.text),
					invokedMessages,
				}, {
					notification: { kind: 'rejected', reason: 'Request was removed from queue' },
					pending: ['steering message'],
					invokedMessages: ['first request'],
				});
			} else {
				await testService.sendPendingRequestImmediately(model.sessionResource, model.getPendingRequests()[0].request.id);
				for (const pending of [steering, notification]) {
					const result = await pending.deferred;
					ChatSendResult.assertSent(result);
					await result.data.responseCompletePromise;
				}

				assert.deepStrictEqual({ invokedMessages, pending: model.getPendingRequests().length }, {
					invokedMessages: ['first request', 'steering message', notificationText],
					pending: 0,
				});
			}
		});
	}

	test('stopping a request in a streamed session keeps the user\'s steering message queued while dropping a system notification', async () => {
		// A streamed contributed session sends queued steering right away when no real request is running.
		// Dropping the notification on stop must not count as such a change and send the user's message.
		const sessionType = 'remote-streamed-stop';
		const sessionResource = URI.from({ scheme: sessionType, path: '/streamed-session' });
		const mockSessionsService = new MockChatSessionsService();
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: (resource: URI): Promise<IChatSession> => Promise.resolve({
				sessionResource: resource,
				history: [
					{ type: 'request', prompt: 'initial task', participant: sessionType },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Done') }], participant: sessionType },
				],
				progressObs: constObservable<IChatProgress[]>([]),
				isCompleteObs: constObservable(true),
				interruptActiveResponseCallback: async () => true,
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const firstStarted = new DeferredPromise<void>();
		const invokedMessages: string[] = [];
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, {
			async invoke(request, _progress, _history, token) {
				invokedMessages.push(request.message);
				if (invokedMessages.length === 1) {
					firstStarted.complete();
					await new Promise<void>(resolve => {
						const listener = token.onCancellationRequested(() => { listener.dispose(); resolve(); });
					});
				}
				return {};
			},
		}));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);
		const model = testService.getSession(sessionResource) as ChatModel;

		const first = await testService.sendRequest(sessionResource, 'first request', { agentIdSilent: sessionType });
		ChatSendResult.assertSent(first);
		await firstStarted.p;
		const steering = await testService.sendRequest(sessionResource, 'steering message', { agentIdSilent: sessionType, queue: ChatRequestQueueKind.Steering });
		const notification = await testService.sendRequest(sessionResource, '[Terminal terminal-1 notification: command completed.]', { agentIdSilent: sessionType, queue: ChatRequestQueueKind.Steering, isSystemInitiated: true });
		assert.ok(ChatSendResult.isQueued(steering) && ChatSendResult.isQueued(notification));

		await testService.cancelCurrentRequestForSession(sessionResource, 'cancelAction');
		await first.data.responseCompletePromise;
		await timeout(0);

		const pending = model.getPendingRequests().map(request => request.request.message.text);
		for (const pendingRequest of [...model.getPendingRequests()]) {
			testService.removePendingRequest(sessionResource, pendingRequest.request.id);
		}
		assert.deepStrictEqual({ invokedMessages, pending, notification: await notification.deferred }, {
			invokedMessages: ['first request'],
			pending: ['steering message'],
			notification: { kind: 'rejected', reason: 'Request was removed from queue' },
		});
	});

	test('does not locally dequeue pending requests for remote agent host sessions', async () => {
		const sessionType = 'remote-neat-cat-copilotcli';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session-server-managed-queue' });

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Remote Agent Host',
			displayName: 'Remote Agent Host',
			description: 'Remote Agent Host',
			agentHostProviderId: 'copilotcli',
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const invokedMessages: string[] = [];
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, {
			async invoke(request) {
				invokedMessages.push(request.message);
				return {};
			},
		}));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const result = await testService.sendRequest(sessionResource, 'queued message', { agentIdSilent: sessionType, queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(result));
		await timeout(0);

		const model = testService.getSession(sessionResource) as ChatModel;
		const pendingRequests = model.getPendingRequests();
		const actual = {
			invokedMessages,
			pendingMessages: pendingRequests.map(request => request.request.message.text),
		};
		for (const pendingRequest of pendingRequests) {
			testService.removePendingRequest(sessionResource, pendingRequest.request.id);
		}

		assert.deepStrictEqual(actual, {
			invokedMessages: [],
			pendingMessages: ['queued message'],
		});
	});

	for (const outcome of ['delayed', 'existing', 'failed', 'canceled', 'removed', 'disposed', 'disposedBeforeStart', 'removedFromQueue'] as const) {
		test(`correlates a consumed server queue entry with its exact response: ${outcome}`, async () => {
			const sessionType = 'remote-neat-cat-copilotcli';
			const sessionResource = URI.from({ scheme: sessionType, path: '/consumed-queue' });
			const mockSessionsService = new MockChatSessionsService();
			mockSessionsService.setContributions([{
				type: sessionType, name: 'Remote Agent Host', displayName: 'Remote Agent Host',
				description: 'Remote Agent Host', agentHostProviderId: 'copilotcli',
			}]);
			testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
				provideChatSessionContent: async resource => ({
					sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { },
				}),
			}));
			instantiationService.stub(IChatSessionsService, mockSessionsService);
			const agent = { ...getAgentData(sessionType), isDefault: true };
			testDisposables.add(chatAgentService.registerAgent(sessionType, agent));
			testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, {
				async invoke() { assert.fail('The server-managed queue must not be sent locally'); },
			}));
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const queued = await service.sendRequest(sessionResource, 'queued', { agentIdSilent: sessionType, queue: ChatRequestQueueKind.Queued });
			assert.ok(ChatSendResult.isQueued(queued));
			const pendingId = model.getPendingRequests()[0].request.id;
			const addRequest = (id: string) => model.addRequest(
				{ parts: [], text: id }, { variables: [] }, 0, undefined, agent,
				undefined, undefined, undefined, undefined, undefined, undefined, undefined, id,
			);
			const existing = outcome === 'existing' ? addRequest('server-turn') : undefined;
			existing?.response!.complete();
			if (outcome !== 'removedFromQueue') {
				service.consumePendingRequest(sessionResource, pendingId, 'server-turn');
			}
			service.syncPendingRequestsFromRemote(sessionResource, []);
			if (outcome === 'disposedBeforeStart' || outcome === 'removedFromQueue') {
				if (outcome === 'disposedBeforeStart') {
					model.dispose();
				}
				assert.strictEqual((await queued.deferred).kind, 'rejected');
				return;
			}
			let resolved = false;
			void queued.deferred.then(() => { resolved = true; });
			addRequest('unrelated').response!.complete();
			await timeout(0);
			const resolvedBeforeMatchingRequest = resolved;
			const request = existing ?? addRequest('server-turn');
			const sent = await queued.deferred;
			ChatSendResult.assertSent(sent);
			const response = await sent.data.responseCreatedPromise;
			let complete = false;
			const completion = sent.data.responseCompletePromise.then(() => {
				complete = true;
				return 'complete';
			}, error => {
				assert.ok(isCancellationError(error));
				return 'canceled';
			});
			await timeout(0);
			const completeBeforeResponse = complete;
			if (outcome === 'removed') {
				model.removeRequest(request.id);
			} else if (outcome === 'disposed') {
				model.dispose();
			} else if (outcome === 'canceled') {
				model.cancelRequest(request);
			} else if (outcome !== 'existing') {
				if (outcome === 'failed') {
					model.setResponse(request, { errorDetails: { message: 'Remote failure' } });
				}
				request.response!.complete();
			}
			assert.deepStrictEqual({
				resolvedBeforeMatchingRequest, completeBeforeResponse, exactResponse: response === request.response,
				completion: await completion, canceled: response.isCanceled, error: response.result?.errorDetails?.message,
			}, {
				resolvedBeforeMatchingRequest: outcome === 'existing', completeBeforeResponse: outcome === 'existing', exactResponse: true,
				completion: outcome === 'removed' || outcome === 'disposed' ? 'canceled' : 'complete',
				canceled: outcome === 'canceled', error: outcome === 'failed' ? 'Remote failure' : undefined,
			});
		});
	}

	test('does not locally dequeue an agent host queue when a streamed turn completes after its contribution is unregistered', async () => {
		// When a remote connection is replaced, its session contribution is
		// unregistered before its sessions complete their in-flight turn. The
		// queue still belongs to the host, so completing must not send it.
		const sessionType = 'remote-neat-cat-copilotcli';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session-unregistered-queue' });
		const isCompleteObs = observableValue('isComplete', false);

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Remote Agent Host',
			displayName: 'Remote Agent Host',
			description: 'Remote Agent Host',
			agentHostProviderId: 'copilotcli',
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [{ type: 'request', prompt: 'in progress', participant: sessionType }],
				onWillDispose: Event.None,
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs,
				interruptActiveResponseCallback: async () => true,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const invokedMessages: string[] = [];
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, {
			async invoke(request) {
				invokedMessages.push(request.message);
				return {};
			},
		}));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const result = await testService.sendRequest(sessionResource, 'queued message', { agentIdSilent: sessionType, queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(result));

		mockSessionsService.setContributions([]);
		isCompleteObs.set(true, undefined);
		await timeout(0);

		const model = testService.getSession(sessionResource) as ChatModel;
		const pendingRequests = model.getPendingRequests();
		const actual = {
			invokedMessages,
			pendingMessages: pendingRequests.map(request => request.request.message.text),
		};
		for (const pendingRequest of pendingRequests) {
			testService.removePendingRequest(sessionResource, pendingRequest.request.id);
		}

		assert.deepStrictEqual(actual, {
			invokedMessages: [],
			pendingMessages: ['queued message'],
		});
	});

	for (const kind of [ChatRequestQueueKind.Queued, ChatRequestQueueKind.Steering]) {
		for (const { actor, reject } of [
			...Object.values(MessageKind).map(actor => ({ actor, reject: false })),
			{ actor: MessageKind.SystemNotification, reject: true },
			{ actor: MessageKind.Automation, reject: true },
		]) {
			test(`remote ${kind} ${actor} routing and provenance survive ${reject ? 'requeue after rejected resend' : 'immediate resend'}`, async () => {
				const sessionType = 'agent-host-copilot';
				const sessionResource = URI.from({ scheme: sessionType, path: '/remote-send-immediately' });
				const mockSessionsService = new MockChatSessionsService();
				mockSessionsService.setContributions([{
					type: sessionType, name: 'Agent Host', displayName: 'Agent Host', description: 'Agent Host', agentHostProviderId: 'copilot',
				}]);
				testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
					provideChatSessionContent: resource => Promise.resolve({
						sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { },
					}),
				}));
				instantiationService.stub(IChatSessionsService, mockSessionsService);
				const invoked = new DeferredPromise<IChatAgentRequest>();
				const implementation: IChatAgentImplementation = {
					async invoke(request) {
						invoked.complete(request);
						return {};
					},
				};
				testDisposables.add(chatAgentService.registerAgent('fallbackAgent', { ...getAgentData('fallbackAgent'), isDefault: true }));
				testDisposables.add(chatAgentService.registerAgentImplementation('fallbackAgent', implementation));
				testDisposables.add(chatAgentService.registerAgent(sessionType, getAgentData(sessionType)));
				testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, implementation));
				const service = createChatService();
				const ref = await service.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const metadata = { 'vscode.chat.systemInitiatedLabel': 'Background task completed', 'test.request': { enabled: true } };
				const isSystemInitiated = actor === MessageKind.SystemNotification;
				service.syncPendingRequestsFromRemote(sessionResource, [{
					id: 'remote-1', kind, message: 'remote message',
					agentHostMessageOrigin: { kind: actor }, metadata, isSystemInitiated, systemInitiatedLabel: 'Background task completed',
				}]);
				const pending = ref.object.getPendingRequests()[0];
				const pendingPresentation = { isSystemInitiated: pending.request.isSystemInitiated, label: pending.request.systemInitiatedLabel };

				if (reject) {
					instantiationService.stub(IChatAgentService, 'getDefaultAgent', () => undefined);
				}
				await service.sendPendingRequestImmediately(sessionResource, pending.request.id);
				if (reject) {
					const requeued = ref.object.getPendingRequests()[0];
					assert.deepStrictEqual({
						kind: requeued.kind,
						agentIdSilent: requeued.sendOptions.agentIdSilent,
						origin: requeued.sendOptions.agentHostMessageOrigin,
						metadata: requeued.sendOptions.metadata,
						isSystemInitiated: requeued.request.isSystemInitiated,
						label: requeued.request.systemInitiatedLabel,
					}, {
						kind, agentIdSilent: sessionType, origin: { kind: actor }, metadata, isSystemInitiated, label: 'Background task completed',
					});
					return;
				}
				const request = await invoked.p;

				assert.deepStrictEqual({
					pendingPresentation,
					agentId: request.agentId,
					message: request.message,
					origin: request.agentHostMessageOrigin,
					metadata: request.metadata,
					isSystemInitiated: request.isSystemInitiated,
					pendingCount: ref.object.getPendingRequests().length,
				}, {
					pendingPresentation: { isSystemInitiated, label: 'Background task completed' },
					agentId: sessionType,
					message: 'remote message',
					origin: { kind: actor },
					metadata,
					isSystemInitiated,
					pendingCount: 0,
				});
			});
		}
	}

	test('remote pending requests reconcile provenance-only changes and clear removed metadata', () => {
		const service = createChatService();
		const model = testDisposables.add(startSessionModel(service)).object;
		const remote = { id: 'remote-1', kind: ChatRequestQueueKind.Queued, message: 'same text' };
		const metadata = { 'vscode.chat.systemInitiatedLabel': 'Background task completed' };
		let changes = 0;
		testDisposables.add(model.onDidChangePendingRequests(() => changes++));
		service.syncPendingRequestsFromRemote(model.sessionResource, [remote]);
		const system = { ...remote, agentHostMessageOrigin: { kind: MessageKind.SystemNotification }, metadata, isSystemInitiated: true, systemInitiatedLabel: 'Background task completed' };
		service.syncPendingRequestsFromRemote(model.sessionResource, [system]);
		const systemRequest = model.getPendingRequests()[0];
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...system, metadata: { ...metadata } }]);
		const unchanged = model.getPendingRequests()[0] === systemRequest;
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...remote, message: 'legacy text update' }]);
		const legacyUpdate = model.getPendingRequests()[0];
		service.syncPendingRequestsFromRemote(model.sessionResource, [{
			...remote, agentHostMessageOrigin: { kind: MessageKind.User }, isSystemInitiated: false,
		}]);
		const userRequest = model.getPendingRequests()[0];
		const automated = { ...remote, agentHostMessageOrigin: { kind: MessageKind.Automation }, isSystemInitiated: false };
		service.syncPendingRequestsFromRemote(model.sessionResource, [automated]);
		service.syncPendingRequestsFromRemote(model.sessionResource, [{ ...automated, metadata }]);
		const metadataUpdate = model.getPendingRequests()[0];

		assert.deepStrictEqual({
			changes,
			unchanged,
			legacyOrigin: legacyUpdate.sendOptions.agentHostMessageOrigin,
			legacyMetadata: legacyUpdate.sendOptions.metadata,
			legacySystem: legacyUpdate.request.isSystemInitiated,
			origin: userRequest.sendOptions.agentHostMessageOrigin,
			metadata: userRequest.sendOptions.metadata,
			label: userRequest.request.systemInitiatedLabel,
			isSystemInitiated: userRequest.request.isSystemInitiated,
			updatedOrigin: metadataUpdate.sendOptions.agentHostMessageOrigin,
			updatedMetadata: metadataUpdate.sendOptions.metadata,
		}, {
			changes: 6,
			unchanged: true,
			legacyOrigin: { kind: MessageKind.SystemNotification },
			legacyMetadata: metadata,
			legacySystem: true,
			origin: { kind: MessageKind.User },
			metadata: undefined,
			label: undefined,
			isSystemInitiated: false,
			updatedOrigin: { kind: MessageKind.Automation },
			updatedMetadata: metadata,
		});
	});

	test('sendPendingRequestImmediately re-sends a steering message as a turn on agent host sessions', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session-send-immediately' });

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Agent Host',
			displayName: 'Agent Host',
			description: 'Agent Host',
			agentHostProviderId: 'copilot',
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const firstStarted = new DeferredPromise<void>();
		const secondInvoked = new DeferredPromise<void>();
		const invokedMessages: string[] = [];

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				invokedMessages.push(request.message);
				if (invokedMessages.length === 1) {
					firstStarted.complete();
					await new Promise<void>(resolve => {
						const listener = token.onCancellationRequested(() => { listener.dispose(); resolve(); });
					});
				} else {
					secondInvoked.complete();
				}
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, slowAgent));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const response = await testService.sendRequest(sessionResource, 'first request', { agentId: sessionType });
		ChatSendResult.assertSent(response);
		await firstStarted.p;

		// Steering stays pending here since agent host queues are server-managed.
		const steering = await testService.sendRequest(sessionResource, 'steering message', { agentId: sessionType, queue: ChatRequestQueueKind.Steering });
		assert.ok(ChatSendResult.isQueued(steering));

		const model = testService.getSession(sessionResource) as ChatModel;
		assert.strictEqual(model.getPendingRequests().length, 1);
		const pendingId = model.getPendingRequests()[0].request.id;

		// Must cancel the current turn AND send the steering message (was dropped before).
		await testService.sendPendingRequestImmediately(sessionResource, pendingId);
		await secondInvoked.p;

		assert.strictEqual(invokedMessages.length, 2);
		assert.ok(invokedMessages[1].includes('steering message'));
		assert.strictEqual(model.getPendingRequests().length, 0);
	});

	test('race condition: processNextPendingRequest dequeues before commit handler runs', async () => {
		// This reproduces the race where:
		// 1. Request 1 completes → .finally() calls processNextPendingRequest immediately
		// 2. processNextPendingRequest dequeues queued-request-1 and starts it on the OLD session
		// 3. Commit event arrives later → only sees remaining queued requests (one was already dequeued)
		// The fix: detect the in-flight request on the old session, cancel it, and re-send on the new session.

		const invocationOrder: string[] = [];
		const firstRequestStarted = new DeferredPromise<void>();
		const firstRequestGate = new DeferredPromise<void>();

		const slowAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				invocationOrder.push(request.message);

				if (invocationOrder.length === 1) {
					// First request — block until we say go
					firstRequestStarted.complete();
					await firstRequestGate.p;
				}
				// All subsequent requests complete immediately
				return {};
			},
		};

		testDisposables.add(chatAgentService.registerAgent('slowAgent', { ...getAgentData('slowAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('slowAgent', slowAgent));

		const testService = createChatService();
		const sourceRef = testDisposables.add(startSessionModel(testService));
		const source = sourceRef.object;

		// Step 1: Send request 1 (blocks on firstRequestGate)
		const response1 = await testService.sendRequest(source.sessionResource, 'request-1', { agentId: 'slowAgent' });
		ChatSendResult.assertSent(response1);
		await firstRequestStarted.p;

		// Step 2: Queue 3 more requests while request 1 is in progress
		const q1 = await testService.sendRequest(source.sessionResource, 'queued-1', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued });
		const q2 = await testService.sendRequest(source.sessionResource, 'queued-2', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued });
		const q3 = await testService.sendRequest(source.sessionResource, 'queued-3', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued });
		assert.ok(ChatSendResult.isQueued(q1));
		assert.ok(ChatSendResult.isQueued(q2));
		assert.ok(ChatSendResult.isQueued(q3));
		assert.strictEqual(source.getPendingRequests().length, 3);
		assert.strictEqual(source.getRequests().length, 1, 'Only request-1 should be a real request');

		// Step 3: Complete request 1 → .finally() runs processNextPendingRequest
		// This dequeues "queued-1" and starts it on the source (old) session
		firstRequestGate.complete();
		await response1.data.responseCompletePromise;

		// processNextPendingRequest dequeued one from the queue synchronously
		assert.strictEqual(source.getPendingRequests().length, 2, 'Should have 2 remaining after auto-dequeue');

		// Yield to let the dequeued request's async chain progress (extension activation, addRequest, etc.)
		await new Promise(resolve => setTimeout(resolve, 0));

		// Step 4: Simulate what _resendPendingRequests does (the commit handler)
		// This is the recovery: cancel the in-flight, remove remaining, re-send all on target
		const targetRef = testDisposables.add(startSessionModel(testService));
		const target = targetRef.object;

		// Cancel whatever is in-flight on the old session
		await testService.cancelCurrentRequestForSession(source.sessionResource);

		// Remove remaining pending requests from old session
		const remaining = [...source.getPendingRequests()];
		for (const p of remaining) {
			testService.removePendingRequest(source.sessionResource, p.request.id);
		}
		assert.strictEqual(source.getPendingRequests().length, 0);

		// Re-send ALL 3 on the target through the normal queue path
		const resent1 = await testService.sendRequest(target.sessionResource, 'queued-1', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		const resent2 = await testService.sendRequest(target.sessionResource, 'queued-2', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		const resent3 = await testService.sendRequest(target.sessionResource, 'queued-3', { agentId: 'slowAgent', queue: ChatRequestQueueKind.Queued, pauseQueue: true });
		assert.ok(ChatSendResult.isQueued(resent1));
		assert.ok(ChatSendResult.isQueued(resent2));
		assert.ok(ChatSendResult.isQueued(resent3));
		assert.strictEqual(target.getPendingRequests().length, 3, 'Target should have all 3 queued requests');

		// Step 5: Process the target queue and verify all 3 get sent
		testService.processPendingRequests(target.sessionResource);
		const result1 = await resent1.deferred;
		assert.ok(ChatSendResult.isSent(result1));
		await result1.data.responseCompletePromise;

		const result2 = await resent2.deferred;
		assert.ok(ChatSendResult.isSent(result2));
		await result2.data.responseCompletePromise;

		const result3 = await resent3.deferred;
		assert.ok(ChatSendResult.isSent(result3));
		await result3.data.responseCompletePromise;

		// Verify the agent received all 3 queued messages on the target session
		const queuedInvocations = invocationOrder.filter(m => m.includes('queued-'));
		assert.ok(queuedInvocations.length >= 3, `Expected at least 3 queued invocations, got ${queuedInvocations.length}`);
		const lastThree = queuedInvocations.slice(-3);
		assert.ok(lastThree[0].includes('queued-1'));
		assert.ok(lastThree[1].includes('queued-2'));
		assert.ok(lastThree[2].includes('queued-3'));
	});

	test('external sessions from transient surfaces are not persisted to chat history (inline chat)', async () => {
		// Inline chat and terminal chat create throwaway agent-host sessions. Their
		// resources are not local, so they used to fall into the external-session
		// persistence path and show up in the chat session list.
		const remoteScheme = 'transient-surface-provider';

		const mockSessionsService = new MockChatSessionsService();
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(remoteScheme, {
			provideChatSessionContent: (resource: URI) => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const agent: IChatAgentImplementation = { async invoke() { return {}; } };
		testDisposables.add(chatAgentService.registerAgent(remoteScheme, { ...getAgentData(remoteScheme), locations: [ChatAgentLocation.Chat, ChatAgentLocation.EditorInline], isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(remoteScheme, agent));

		const testService = createChatService();

		const send = async (resource: URI, location: ChatAgentLocation) => {
			const ref = await testService.acquireOrLoadSession(resource, location, CancellationToken.None);
			assert.ok(ref);
			const response = await testService.sendRequest(resource, 'hello', { agentId: remoteScheme });
			ChatSendResult.assertSent(response);
			await response.data.responseCompletePromise;
			ref.dispose();
		};

		const inlineResource = URI.from({ scheme: remoteScheme, path: '/inline-session' });
		const panelResource = URI.from({ scheme: remoteScheme, path: '/panel-session' });
		await send(inlineResource, ChatAgentLocation.EditorInline);
		await send(panelResource, ChatAgentLocation.Chat);
		await Promise.all(testServices.map(service => service.waitForModelDisposals()));

		assert.deepStrictEqual(
			{
				inline: !!await testService.getMetadataForSession(inlineResource),
				panel: !!await testService.getMetadataForSession(panelResource),
			},
			{ inline: false, panel: true }
		);
	});

	test('acquireOrLoadSession returns undefined when remote provider is not registered (fix for #301203)', async () => {
		const unregisteredScheme = 'unregistered-provider';
		const sessionResource = URI.from({ scheme: unregisteredScheme, path: '/orphaned-session' });

		// Use a mock sessions service with NO content provider registered for the scheme
		const mockSessionsService = new MockChatSessionsService();
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.strictEqual(ref, undefined, 'Should return undefined when no provider is registered');
	});

	test('sendRequest on untitled remote session propagates creation metadata to new model', async () => {
		const remoteScheme = 'remoteProvider';
		const untitledResource = URI.from({ scheme: remoteScheme, path: '/untitled-test-session' });
		const realResource = URI.from({ scheme: remoteScheme, path: '/real-session-123' });
		const providerInvokedEvents: Record<string, unknown>[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown> | undefined): void {
				if (eventName === 'interactiveSessionProviderInvoked' && data) {
					providerInvokedEvents.push(data);
				}
			}
		});

		// Set up the mock chat sessions service
		const mockSessionsService = new MockChatSessionsService();

		// Register a content provider so loadRemoteSession can resolve sessions
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(remoteScheme, {
			provideChatSessionContent: (_resource: URI, _token: CancellationToken) => {
				return Promise.resolve({
					sessionResource: _resource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => { },
				});
			},
		}));

		// Set session options for the untitled resource
		mockSessionsService.setSessionOption(untitledResource, 'model', 'claude-3.5-sonnet');
		mockSessionsService.setSessionOption(untitledResource, 'repo', 'my-repo');

		// Override createNewChatSessionItem to return a real resource
		mockSessionsService.createNewChatSessionItem = async () => ({
			resource: realResource,
			label: 'Test Session',
			timing: { created: Date.now(), lastRequestStarted: undefined, lastRequestEnded: undefined },
		});

		instantiationService.stub(IChatSessionsService, mockSessionsService);

		// Register the remote agent
		const remoteAgent: IChatAgentImplementation = {
			async invoke(request, progress, history, token) {
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent(remoteScheme, { ...getAgentData(remoteScheme), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(remoteScheme, remoteAgent));

		const testService = createChatService();

		// Load the untitled session to create the initial model
		const untitledRef = await testService.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None, undefined, 'rememberedSelection');
		assert.ok(untitledRef, 'Should load untitled session');
		testDisposables.add(untitledRef);

		// Send a request - this triggers the untitled → real session conversion
		const response = await testService.sendRequest(untitledResource, 'hello', { agentId: remoteScheme });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		// The new model (with real resource) should have initialSessionOptions set
		const newModel = testService.getSession(realResource) as ChatModel;
		assert.ok(newModel, 'New model should exist at the real resource');
		assert.deepStrictEqual({
			sessionOptions: ChatSessionOptionsMap.toStrValueArray(mockSessionsService.getSessionOptions(realResource)),
			modelSelectionReason: newModel.sessionTypeSelectionReason,
			telemetrySelectionReasons: providerInvokedEvents.map(event => event.sessionTypeSelectionReason),
		}, {
			sessionOptions: [
				{ optionId: 'model', value: 'claude-3.5-sonnet' },
				{ optionId: 'repo', value: 'my-repo' },
			],
			modelSelectionReason: 'rememberedSelection',
			telemetrySelectionReasons: ['rememberedSelection'],
		});
	});

	suite('untitled session materialization is idempotent/serialized (avoids duplicate sessions)', () => {
		const remoteScheme = 'remoteProvider';

		/**
		 * Registers a content provider + default agent for `remoteScheme`, wires the
		 * given `createNewChatSessionItem`/`invoke` implementations, and returns a
		 * freshly created (but not-yet-acquired) ChatService plus an untitled resource.
		 */
		function setupUntitledRemote(opts: {
			createItem: IChatSessionsService['createNewChatSessionItem'];
			invoke?: IChatAgentImplementation['invoke'];
			provideContent?: IChatSessionContentProvider['provideChatSessionContent'];
		}): { service: ChatService; untitledResource: URI; mockSessionsService: MockChatSessionsService } {
			const mockSessionsService = new MockChatSessionsService();
			testDisposables.add(mockSessionsService.registerChatSessionContentProvider(remoteScheme, {
				provideChatSessionContent: opts.provideContent ?? ((resource: URI) => Promise.resolve({
					sessionResource: resource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => { },
				})),
			}));
			mockSessionsService.createNewChatSessionItem = opts.createItem;
			instantiationService.stub(IChatSessionsService, mockSessionsService);

			const remoteAgent: IChatAgentImplementation = { invoke: opts.invoke ?? (async () => ({})) };
			testDisposables.add(chatAgentService.registerAgent(remoteScheme, {
				...getAgentData(remoteScheme),
				isDefault: true,
				modes: [ChatModeKind.Ask, ChatModeKind.Agent],
			}));
			testDisposables.add(chatAgentService.registerAgentImplementation(remoteScheme, remoteAgent));

			const service = createChatService();
			const untitledResource = URI.from({ scheme: remoteScheme, path: '/untitled-materialize' });
			return { service, untitledResource, mockSessionsService };
		}

		function realItem(resource: URI): IChatSessionItem {
			return { resource, label: 'Test Session', timing: { created: Date.now(), lastRequestStarted: undefined, lastRequestEnded: undefined } };
		}

		function builtinModeInfo(kind: ChatModeKind.Ask | ChatModeKind.Agent) {
			return {
				kind,
				isBuiltin: true,
				modeInstructions: undefined,
				telemetryModeId: kind,
				applyCodeBlockSuggestionId: undefined,
			} as const;
		}

		test('carries the selected mode from the untitled session to the materialized session', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-mode' });
			const selectedMode = { id: 'file:///workspace/data.agent.md', kind: ChatModeKind.Agent };
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => realItem(realResource),
			});
			const untitledRef = (await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!;
			testDisposables.add(untitledRef);
			untitledRef.object.inputModel.setState({ mode: { id: ChatModeKind.Agent, kind: ChatModeKind.Agent } });
			const result = await service.sendRequest(untitledResource, 'hello', {
				agentId: remoteScheme,
				modeInfo: {
					kind: selectedMode.kind,
					isBuiltin: false,
					modeInstructions: {
						uri: URI.parse(selectedMode.id),
						name: 'Data',
						content: '',
						toolReferences: [],
					},
					telemetryModeId: 'custom',
					applyCodeBlockSuggestionId: undefined,
				},
			});
			ChatSendResult.assertSent(result);
			await result.data.responseCompletePromise;

			assert.deepStrictEqual((service.getSession(realResource) as ChatModel).inputModel.state.get()?.mode, selectedMode);
		});

		test('carries the untitled mode when the materialized request is queued', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-queued-mode' });
			const selectedMode = { id: 'file:///workspace/data.agent.md', kind: ChatModeKind.Agent };
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => realItem(realResource),
			});
			const untitledRef = (await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!;
			testDisposables.add(untitledRef);
			untitledRef.object.inputModel.setState({ mode: selectedMode });

			const result = await service.sendRequest(untitledResource, 'hello', {
				agentId: remoteScheme,
				queue: ChatRequestQueueKind.Queued,
				pauseQueue: true,
			});
			const realModel = service.getSession(realResource) as ChatModel;

			assert.deepStrictEqual({
				resultKind: result.kind,
				mode: realModel.inputModel.state.get()?.mode,
				pendingRequestCount: realModel.getPendingRequests().length,
			}, {
				resultKind: 'queued',
				mode: selectedMode,
				pendingRequestCount: 1,
			});
		});

		test('does not carry the mode when a queued late send fails to enqueue', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-rejected-queued-mode' });
			const askMode = builtinModeInfo(ChatModeKind.Ask);
			const agentMode = builtinModeInfo(ChatModeKind.Agent);
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => realItem(realResource),
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const first = await service.sendRequest(untitledResource, 'first', { agentId: remoteScheme, modeInfo: askMode });
			ChatSendResult.assertSent(first);
			await first.data.responseCompletePromise;
			const realModel = service.getSession(realResource) as ChatModel;

			await assert.rejects(service.sendRequest(untitledResource, 'second', {
				agentId: 'missingQueuedAgent',
				modeInfo: agentMode,
				queue: ChatRequestQueueKind.Queued,
				pauseQueue: true,
			}), /Unknown agent/);

			assert.deepStrictEqual({
				mode: realModel.inputModel.state.get()?.mode,
				pendingRequestCount: realModel.getPendingRequests().length,
			}, {
				mode: { id: askMode.kind, kind: askMode.kind },
				pendingRequestCount: 0,
			});
		});

		test('two concurrent sends create a single real session and reject the duplicate', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-concurrent' });
			const askMode = builtinModeInfo(ChatModeKind.Ask);
			const agentMode = builtinModeInfo(ChatModeKind.Agent);
			let createCount = 0;
			// Keep the agent turn pending so the first send's request stays in
			// `_pendingRequests`, making the converged second send's rejection
			// deterministic.
			const agentGate = new DeferredPromise<void>();
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => { createCount++; return realItem(realResource); },
				invoke: async () => { await agentGate.p; return {}; },
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			// Fire two sends on the same untitled resource without awaiting between
			// them, so both reach the materialization path concurrently.
			const p1 = service.sendRequest(untitledResource, 'hello', { agentId: remoteScheme, modeInfo: askMode });
			const p2 = service.sendRequest(untitledResource, 'hello', { agentId: remoteScheme, modeInfo: agentMode });
			const [r1, r2] = await Promise.all([p1, p2]);
			const acceptedMode = ChatSendResult.isSent(r1) ? askMode : agentMode;

			assert.strictEqual(createCount, 1, 'createNewChatSessionItem must run exactly once');
			assert.deepStrictEqual([r1.kind, r2.kind].sort(), ['rejected', 'sent'], 'one send is accepted, the duplicate is rejected');
			assert.ok(service.getSession(realResource), 'exactly one real session is materialized');
			assert.deepStrictEqual((service.getSession(realResource) as ChatModel).inputModel.state.get()?.mode, {
				id: acceptedMode.kind,
				kind: acceptedMode.kind,
			});
			assert.deepStrictEqual(service.getPendingRequestSessionTypes(), [remoteScheme]);

			agentGate.complete();
			const sent = ChatSendResult.isSent(r1) ? r1 : r2;
			ChatSendResult.assertSent(sent);
			await sent.data.responseCompletePromise;
			assert.deepStrictEqual(service.getPendingRequestSessionTypes(), []);
		});

		test('a concurrent load of the real session joins the materialization load', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-concurrent-load' });
			const realContentRequested = new DeferredPromise<void>();
			const realContent = new DeferredPromise<IChatSession>();
			let realResolutions = 0;
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => realItem(realResource),
				provideContent: resource => {
					if (resource.toString() !== realResource.toString()) {
						return Promise.resolve({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { } });
					}
					realResolutions++;
					realContentRequested.complete();
					return realContent.p;
				},
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const sending = service.sendRequest(untitledResource, 'hello', { agentId: remoteScheme });
			await realContentRequested.p;
			const loading = service.acquireOrLoadSession(realResource, ChatAgentLocation.Chat, CancellationToken.None);
			realContent.complete({
				sessionResource: realResource,
				history: [{ type: 'request', id: 'request-0', prompt: 'Prompt 0', participant: remoteScheme }],
				onWillDispose: Event.None,
				dispose: () => { },
			});
			const [result, ref] = await Promise.all([sending, loading]);
			assert.ok(ref);
			testDisposables.add(ref);
			ChatSendResult.assertSent(result);
			await result.data.responseCompletePromise;

			assert.deepStrictEqual({
				realResolutions,
				sameModel: service.getSession(realResource) === ref.object,
				requests: ref.object.getRequests().map(request => request.message.text),
			}, {
				realResolutions: 1,
				sameModel: true,
				requests: ['Prompt 0', `@${remoteScheme} hello`],
			});
		});

		test('reports the session type while materializing the first request', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-pending' });
			const materialization = new DeferredPromise<IChatSessionItem>();
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => materialization.p,
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const pending = () => ({ sessionTypes: service.getPendingRequestSessionTypes(), requests: service.getInFlightRequests() });
			const send = service.sendRequest(untitledResource, 'hello', { agentId: remoteScheme });
			const whileMaterializing = pending();

			materialization.complete(realItem(realResource));
			const result = await send;
			const inProgress = pending();
			const requestId = service.getSession(realResource)?.getRequests().at(-1)?.id;
			ChatSendResult.assertSent(result);
			await result.data.responseCompletePromise;

			assert.deepStrictEqual({ hasRequest: requestId !== undefined, whileMaterializing, inProgress, completed: pending() }, {
				hasRequest: true,
				whileMaterializing: { sessionTypes: [remoteScheme], requests: [{ sessionType: remoteScheme, requestId: undefined }] },
				inProgress: { sessionTypes: [remoteScheme], requests: [{ sessionType: remoteScheme, requestId }] },
				completed: { sessionTypes: [], requests: [] },
			});
		});

		test('materialization rejects a send when the real session is read-only', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-read-only' });
			let invokeCount = 0;
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => realItem(realResource),
				invoke: async () => { invokeCount++; return {}; },
				provideContent: resource => Promise.resolve({
					sessionResource: resource,
					history: [],
					onWillDispose: Event.None,
					isReadOnly: constObservable(resource.toString() === realResource.toString()),
					dispose: () => { },
				}),
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const result = await service.sendRequest(untitledResource, 'hello', { agentId: remoteScheme });
			const realModel = service.getSession(realResource);

			assert.deepStrictEqual({
				result,
				invokeCount,
				requestCount: realModel?.getRequests().length,
			}, {
				result: { kind: 'rejected', reason: 'Session is read-only', newSessionResource: realResource },
				invokeCount: 0,
				requestCount: 0,
			});
		});

		test('a late send still addressed to the untitled resource re-targets the real session', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-late' });
			const askMode = builtinModeInfo(ChatModeKind.Ask);
			const agentMode = builtinModeInfo(ChatModeKind.Agent);
			let createCount = 0;
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => { createCount++; return realItem(realResource); },
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const r1 = await service.sendRequest(untitledResource, 'first', { agentId: remoteScheme, modeInfo: askMode });
			ChatSendResult.assertSent(r1);
			await r1.data.responseCompletePromise;

			const realModel = service.getSession(realResource) as ChatModel;
			assert.ok(realModel, 'real session exists after first send');
			const requestsAfterFirst = realModel.getRequests().length;

			// A second send arriving on the stale untitled resource (before the UI
			// swapped to the real resource) must NOT materialize a second session,
			// and must report the real resource as the new session so the caller
			// swaps its UI to the real session (mirroring the first send).
			const r2 = await service.sendRequest(untitledResource, 'second', { agentId: remoteScheme, modeInfo: agentMode });
			ChatSendResult.assertSent(r2);
			await r2.data.responseCompletePromise;

			assert.strictEqual(createCount, 1, 'no second materialization for a stale untitled send');
			assert.strictEqual(r2.newSessionResource?.toString(), realResource.toString(), 'late re-target reports the real resource as the new session');
			assert.strictEqual(realModel.getRequests().length, requestsAfterFirst + 1, 'second request is routed to the real session');
			assert.deepStrictEqual(realModel.inputModel.state.get()?.mode, { id: agentMode.kind, kind: agentMode.kind });
		});

		test('a late send to a read-only materialized session reports the real resource', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-late-read-only' });
			const isReadOnly = observableValue<boolean>('isReadOnly', false);
			let invokeCount = 0;
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => realItem(realResource),
				invoke: async () => { invokeCount++; return {}; },
				provideContent: resource => Promise.resolve({
					sessionResource: resource,
					history: [],
					onWillDispose: Event.None,
					isReadOnly,
					dispose: () => { },
				}),
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const first = await service.sendRequest(untitledResource, 'first', { agentId: remoteScheme });
			ChatSendResult.assertSent(first);
			await first.data.responseCompletePromise;
			isReadOnly.set(true, undefined);

			const second = await service.sendRequest(untitledResource, 'second', { agentId: remoteScheme });

			assert.deepStrictEqual({
				second,
				invokeCount,
			}, {
				second: { kind: 'rejected', reason: 'Session is read-only', newSessionResource: realResource },
				invokeCount: 1,
			});
		});

		test('a failed materialization does not poison the latch (retry re-attempts)', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-retry' });
			let createCount = 0;
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => {
					createCount++;
					if (createCount === 1) {
						throw new Error('boom');
					}
					return realItem(realResource);
				},
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			await assert.rejects(service.sendRequest(untitledResource, 'first', { agentId: remoteScheme }), /boom/);

			// The in-flight entry must have been cleared so a retry materializes.
			const r2 = await service.sendRequest(untitledResource, 'second', { agentId: remoteScheme });
			ChatSendResult.assertSent(r2);
			await r2.data.responseCompletePromise;

			assert.strictEqual(createCount, 2, 'retry re-attempts materialization');
			assert.ok(service.getSession(realResource), 'retry produces the real session');
		});

		test('a concurrent waiter does not inherit the first send\'s materialization failure', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-shared-failure' });
			let createCount = 0;
			const gate = new DeferredPromise<void>();
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => { createCount++; await gate.p; throw new Error('boom'); },
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			const p1 = service.sendRequest(untitledResource, 'first', { agentId: remoteScheme });
			const p2 = service.sendRequest(untitledResource, 'second', { agentId: remoteScheme });
			gate.complete();

			const firstOutcome = await p1.then(() => 'resolved', () => 'rejected');
			const r2 = await p2;

			assert.strictEqual(firstOutcome, 'rejected', 'the originating send surfaces the failure');
			ChatSendResult.assertSent(r2);
			assert.strictEqual(createCount, 1, 'the waiter did not start a second materialization');
			assert.ok(!service.getSession(realResource), 'no real session was created');
			await r2.data.responseCompletePromise;
		});

		test('disposing a materialized untitled session clears its re-target mapping', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-dispose' });
			let createCount = 0;
			const { service, untitledResource } = setupUntitledRemote({
				createItem: async () => { createCount++; return realItem(realResource); },
			});
			const untitledRef = (await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!;

			const r1 = await service.sendRequest(untitledResource, 'first', { agentId: remoteScheme });
			ChatSendResult.assertSent(r1);
			await r1.data.responseCompletePromise;
			assert.ok(service.getSession(realResource), 'real session exists after first send');

			// Disposing the untitled session (the UI swap in production) must drop
			// the untitled→real mapping so it cannot grow unbounded or redirect.
			untitledRef.dispose();
			await timeout(0);

			await assert.rejects(
				service.sendRequest(untitledResource, 'second', { agentId: remoteScheme }),
				/Unknown session/,
				'the stale untitled resource no longer re-targets the real session',
			);

			// The real session remains usable.
			const r3 = await service.sendRequest(realResource, 'third', { agentId: remoteScheme });
			ChatSendResult.assertSent(r3);
			await r3.data.responseCompletePromise;
			assert.strictEqual(createCount, 1, 'no extra materialization occurred');
		});

		test('a load failure after alias registration does not poison the late-send re-target', async () => {
			const realResource = URI.from({ scheme: remoteScheme, path: '/real-loadfail' });
			let createCount = 0;
			let failRealLoad = true;
			const { service, untitledResource, mockSessionsService } = setupUntitledRemote({
				createItem: async () => { createCount++; return realItem(realResource); },
				// Fail the first load of the real session (e.g. provider raced/unregistered),
				// then succeed so a retry can complete.
				provideContent: (resource: URI) => {
					if (resource.toString() === realResource.toString() && failRealLoad) {
						failRealLoad = false;
						return Promise.reject(new Error('load boom'));
					}
					return Promise.resolve({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { } });
				},
			});
			testDisposables.add((await service.acquireOrLoadSession(untitledResource, ChatAgentLocation.Chat, CancellationToken.None))!);

			// First send registers the inverse alias, then the real session's load
			// fails. The forward mapping must NOT have been published (it is only
			// published after a successful load), so nothing re-targets a session
			// that was never created.
			await assert.rejects(service.sendRequest(untitledResource, 'first', { agentId: remoteScheme }), /load boom/);
			assert.strictEqual(mockSessionsService.getMaterializedSessionResource(untitledResource), undefined, 'no poisoned untitled→real mapping after a load failure');

			// A subsequent send must NOT throw `Unknown session` (the poisoning
			// symptom); it re-materializes cleanly now that the load succeeds.
			const r2 = await service.sendRequest(untitledResource, 'second', { agentId: remoteScheme });
			ChatSendResult.assertSent(r2);
			await r2.data.responseCompletePromise;
			assert.strictEqual(createCount, 2, 'second send re-materializes after the failed attempt');
			assert.ok(service.getSession(realResource), 'second send produces the real session');
		});
	});

	test('sendRequest passes agent host session capabilities to the request parser', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session' });

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Agent Host',
			displayName: 'Agent Host',
			description: 'Agent Host',
			capabilities: { supportsPromptAttachments: true },
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const promptsService = mockObject<IPromptsService>()({ _serviceBrand: undefined });
		promptsService.isValidSlashCommandName.callsFake((command: string) => command === 'skill');
		instantiationService.stub(IPromptsService, promptsService);

		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, { async invoke() { return {}; } }));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const response = await testService.sendRequest(sessionResource, '/skill plan', { agentId: sessionType });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		const model = testService.getSession(sessionResource) as ChatModel;
		assert.deepStrictEqual(model.getRequests()[0].message.parts.map(part => ({
			kind: part.kind,
			text: part instanceof ChatRequestSlashPromptPart ? part.name : undefined,
		})), [
			{ kind: 'agent', text: undefined },
			{ kind: 'text', text: undefined },
			{ kind: 'prompt', text: 'skill' },
			{ kind: 'text', text: undefined },
		]);
	});

	test('sendRequest redacts remote session type in provider invoked telemetry', async () => {
		const sessionType = 'remote-private-machine.example-codex-openai';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session' });
		const providerInvokedEvents: Record<string, unknown>[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown> | undefined): void {
				if (eventName === 'interactiveSessionProviderInvoked' && data) {
					providerInvokedEvents.push(data);
				}
			}
		});

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Remote Agent Host',
			displayName: 'Remote Agent Host',
			description: 'Remote Agent Host',
			agentHostProviderId: 'codex-openai',
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		instantiationService.stub(IWorkspaceContextService, new TestContextService(testWorkspace(URI.from({ scheme: 'vscode-vfs', authority: 'test', path: '/workspace' }))));
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			'chat.defaultToCopilotHarness': true,
			'chat.editor.preferCopilotHarness': true,
			'chat.editor.localAgent.enabled': false,
			'chat.copilotHarnessIntroduction.mode': 'afterRequest',
		}));

		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, { async invoke() { return {}; } }));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None, undefined, 'computedDefault');
		assert.ok(ref);
		testDisposables.add(ref);

		const response = await testService.sendRequest(sessionResource, 'hello', { agentId: sessionType });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		const secondResponse = await testService.sendRequest(sessionResource, 'second request', { agentId: sessionType });
		ChatSendResult.assertSent(secondResponse);
		await secondResponse.data.responseCompletePromise;
		assert.ok(!JSON.stringify(providerInvokedEvents).includes('private-machine.example'));

		assert.deepStrictEqual(providerInvokedEvents.map(event => ({
			sessionType: event.sessionType,
			provider: event.provider,
			isAgentHostSession: event.isAgentHostSession,
			requestIndex: event.requestIndex,
			sessionTypeSelectionReason: event.sessionTypeSelectionReason,
			isVirtualWorkspace: event.isVirtualWorkspace,
			settingDefaultToCopilotHarness: event.settingDefaultToCopilotHarness,
			settingPreferCopilotHarness: event.settingPreferCopilotHarness,
			settingLocalAgentEnabled: event.settingLocalAgentEnabled,
			settingCopilotHarnessIntroductionMode: event.settingCopilotHarnessIntroductionMode,
			hasRequestId: typeof event.requestId === 'string',
		})), [{ sessionType: 'remote-agent-host', provider: 'codex-openai', isAgentHostSession: true, requestIndex: 0, sessionTypeSelectionReason: 'computedDefault', isVirtualWorkspace: true, settingDefaultToCopilotHarness: true, settingPreferCopilotHarness: true, settingLocalAgentEnabled: false, settingCopilotHarnessIntroductionMode: 'afterRequest', hasRequestId: true }, { sessionType: 'remote-agent-host', provider: 'codex-openai', isAgentHostSession: true, requestIndex: 1, sessionTypeSelectionReason: 'computedDefault', isVirtualWorkspace: true, settingDefaultToCopilotHarness: true, settingPreferCopilotHarness: true, settingLocalAgentEnabled: false, settingCopilotHarnessIntroductionMode: 'afterRequest', hasRequestId: true }]);
	});

	test('user action telemetry distinguishes agent host sessions from local sessions', () => {
		const telemetryEvents: { readonly name: string; readonly isAgentHostSession: boolean }[] = [];
		class TestTelemetryService extends NullTelemetryServiceShape {
			override publicLog2<E extends ClassifiedEvent<OmitMetadata<T>> = never, T extends IGDPRProperty = never>(name?: string, data?: StrictPropertyCheck<T, E>): void {
				const isAgentHostSession = data && typeof data === 'object' ? Reflect.get(data, 'isAgentHostSession') : undefined;
				if ((name === 'chatEditHunk' || name === 'chatEditSession') && typeof isAgentHostSession === 'boolean') {
					telemetryEvents.push({ name, isAgentHostSession });
				}
			}
		}
		const telemetry = new ChatServiceTelemetry(new TestTelemetryService());
		const sessionAction = {
			action: {
				kind: 'chatEditingSessionAction',
				uri: URI.file('/test/file.ts'),
				outcome: 'accepted',
				hasRemainingEdits: false,
			},
			agentId: 'agent',
			command: undefined,
			requestId: 'request',
			result: undefined,
		} satisfies Omit<IChatUserActionEvent, 'sessionResource'>;
		const action = {
			action: {
				kind: 'chatEditingHunkAction',
				uri: URI.file('/test/file.ts'),
				lineCount: 1,
				linesAdded: 1,
				linesRemoved: 0,
				outcome: 'accepted',
				hasRemainingEdits: false,
			},
			agentId: 'agent',
			command: undefined,
			requestId: 'request',
			result: undefined,
		} satisfies Omit<IChatUserActionEvent, 'sessionResource'>;

		telemetry.notifyUserAction({ ...sessionAction, sessionResource: URI.from({ scheme: SessionType.AgentHostCopilot, path: '/session' }) });
		telemetry.notifyUserAction({ ...sessionAction, sessionResource: URI.from({ scheme: SessionType.Local, path: '/session' }) });
		telemetry.notifyUserAction({ ...action, sessionResource: URI.from({ scheme: SessionType.AgentHostCopilot, path: '/session' }) });
		telemetry.notifyUserAction({ ...action, sessionResource: URI.from({ scheme: SessionType.Local, path: '/session' }) });

		assert.deepStrictEqual(telemetryEvents, [
			{ name: 'chatEditSession', isAgentHostSession: true },
			{ name: 'chatEditSession', isAgentHostSession: false },
			{ name: 'chatEditHunk', isAgentHostSession: true },
			{ name: 'chatEditHunk', isAgentHostSession: false },
		]);
	});

	test('native peer side chats invoke their own participant rather than the default extension participant', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionsService = new MockChatSessionsService();
		sessionsService.setContributions([{ type: sessionType, name: 'Native', displayName: 'Native', description: 'Native' }]);
		testDisposables.add(sessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async sessionResource => ({
				sessionResource, history: [], onWillDispose: Event.None, dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, sessionsService);
		const invoked: { agentId: string; resource: string; message: string }[] = [];
		testDisposables.add(chatAgentService.registerAgent('extension-default', { ...getAgentData('extension-default'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('extension-default', {
			async invoke(request) {
				invoked.push({ agentId: request.agentId, resource: request.sessionResource.toString(), message: request.message });
				return {};
			},
		}));
		testDisposables.add(chatAgentService.registerAgent(sessionType, getAgentData(sessionType)));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, {
			async invoke(request) {
				invoked.push({ agentId: request.agentId, resource: request.sessionResource.toString(), message: request.message });
				return {};
			},
		}));
		const service = createChatService();
		for (const fragment of ['first-side-chat', 'second-side-chat']) {
			const resource = URI.from({ scheme: sessionType, path: '/source-session', fragment });
			const reference = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(reference);
			testDisposables.add(reference);
			const result = await service.sendRequest(resource, 'Remember the source context', {
				location: ChatAgentLocation.Chat,
				agentIdSilent: getChatSessionType(resource),
			});
			ChatSendResult.assertSent(result);
			await result.data.responseCompletePromise;
		}
		assert.deepStrictEqual(invoked, ['first-side-chat', 'second-side-chat'].map(fragment => ({
			agentId: sessionType,
			resource: `${sessionType}:/source-session#${fragment}`,
			message: 'Remember the source context',
		})));
	});

	test('sendRequest with agentIdSilent passes agent host session capabilities to the request parser', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session-silent' });

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Agent Host',
			displayName: 'Agent Host',
			description: 'Agent Host',
			capabilities: { supportsPromptAttachments: true },
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const promptsService = mockObject<IPromptsService>()({ _serviceBrand: undefined });
		promptsService.isValidSlashCommandName.callsFake((command: string) => command === 'skill');
		instantiationService.stub(IPromptsService, promptsService);

		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, { async invoke() { return {}; } }));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		const response = await testService.sendRequest(sessionResource, '/skill plan', { agentIdSilent: sessionType });
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		const model = testService.getSession(sessionResource) as ChatModel;
		assert.deepStrictEqual(model.getRequests()[0].message.parts.map(part => ({
			kind: part.kind,
			text: part instanceof ChatRequestSlashPromptPart ? part.name : undefined,
		})), [
			{ kind: 'prompt', text: 'skill' },
			{ kind: 'text', text: undefined },
		]);
	});

	test('loadRemoteSession passes agent host session capabilities to the request parser', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionResource = URI.from({ scheme: sessionType, path: '/session-with-history' });

		const mockSessionsService = new MockChatSessionsService();
		mockSessionsService.setContributions([{
			type: sessionType,
			name: 'Agent Host',
			displayName: 'Agent Host',
			description: 'Agent Host',
			capabilities: { supportsPromptAttachments: true },
		}]);
		testDisposables.add(mockSessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: resource => Promise.resolve({
				sessionResource: resource,
				history: [{ type: 'request', prompt: '/skill plan', participant: sessionType }],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, mockSessionsService);

		const promptsService = mockObject<IPromptsService>()({ _serviceBrand: undefined });
		promptsService.isValidSlashCommandName.callsFake((command: string) => command === 'skill');
		instantiationService.stub(IPromptsService, promptsService);

		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, { async invoke() { return {}; } }));

		const testService = createChatService();
		const ref = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);

		assert.deepStrictEqual(ref.object.getRequests()[0].message.parts.map(part => ({
			kind: part.kind,
			text: part instanceof ChatRequestSlashPromptPart ? part.name : undefined,
		})), [
			{ kind: 'prompt', text: 'skill' },
			{ kind: 'text', text: undefined },
		]);
	});

	test('parses the first provider submission from completion attachments without its originating widget', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionResource = URI.from({ scheme: sessionType, path: '/first-completion-request' });
		const text = 'explain /commit and /compact with #file.ts';
		const variables = [
			{ ...toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Skill, '/commit', 'custom-skill:/commit', { uri: 'custom-skill:/commit' }), range: { start: text.indexOf('/commit'), endExclusive: text.indexOf('/commit') + '/commit'.length } },
			{ ...toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Command, '/compact', 'compact', { command: 'compact' }), range: { start: text.indexOf('/compact'), endExclusive: text.indexOf('/compact') + '/compact'.length } },
		];
		const sessionsService = new MockChatSessionsService();
		sessionsService.setContributions([{
			type: sessionType, name: 'Agent Host', displayName: 'Agent Host', description: 'Agent Host',
			capabilities: { supportsPromptAttachments: true },
		}]);
		testDisposables.add(sessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async resource => ({
				sessionResource: resource, history: [],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue('complete', true),
				interruptActiveResponseCallback: async () => true,
				onWillDispose: Event.None, dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, sessionsService);
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, { async invoke() { return {}; } }));

		const service = createChatService();
		const ref = await service.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);
		// An unrelated live reference must survive supplementing the missing skill references.
		const fileReference = {
			id: 'file', range: new Range(1, text.indexOf('#file.ts') + 1, 1, text.length + 1),
			data: URI.file('/workspace/file.ts'), isFile: true,
		};
		(instantiationService.get(IChatVariablesService) as MockChatVariablesService).setDynamicVariables(sessionResource, [fileReference]);
		const result = await service.sendRequest(sessionResource, text, { agentIdSilent: sessionType, attachedContext: [...variables] });
		ChatSendResult.assertSent(result);
		await result.data.responseCompletePromise;

		assert.deepStrictEqual(ref.object.getRequests().map(request => request.message.parts
			.filter((part): part is ChatRequestDynamicVariablePart => part instanceof ChatRequestDynamicVariablePart)
			.map(part => ({ text: part.text, id: part.id, data: part.data }))), [[
				{ text: '/commit', id: variables[0].id, data: variables[0].value },
				{ text: '/compact', id: variables[1].id, data: variables[1].value },
				{ text: '#file.ts', id: fileReference.id, data: fileReference.data },
			]]);
	});

	test('keeps an explicit submission reference snapshot authoritative over completion attachments', async () => {
		const agentId = 'completion-agent';
		testDisposables.add(chatAgentService.registerAgent(agentId, { ...getAgentData(agentId), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(agentId, { async invoke() { return {}; } }));
		const service = createChatService();
		const model = startSessionModel(service).object;
		const completion = toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Skill, '/commit', 'custom-skill:/commit', { uri: 'custom-skill:/commit' });
		const result = await service.sendRequest(model.sessionResource, 'explain /commit', {
			attachedContext: [{ ...completion, range: { start: 8, endExclusive: 15 } }],
			parserContext: { references: [] },
		});
		ChatSendResult.assertSent(result);
		await result.data.responseCompletePromise;
		assert.deepStrictEqual(model.getRequests()[0].message.parts.map(part => part.kind), ['text']);
	});

	test('preserves accepted agent host completions in history, live and queued requests', async () => {
		const sessionType = 'agent-host-copilot';
		const sessionResource = URI.from({ scheme: sessionType, path: '/completion-history' });
		const text = '/skill first\nthen /command';
		const variableData = {
			variables: [
				{ ...toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Skill, 'Skill', 'custom-skill:/selected', { uri: 'custom-skill:/selected' }), range: { start: 0, endExclusive: 6 } },
				{ ...toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Command, 'Command', 'command', { command: 'command' }), range: { start: text.indexOf('/command'), endExclusive: text.length } },
			],
		};
		const starts = testDisposables.add(new Emitter<IChatSessionServerRequest>());
		const sessionsService = new MockChatSessionsService();
		sessionsService.setContributions([{
			type: sessionType, name: 'Agent Host', displayName: 'Agent Host', description: 'Agent Host',
			capabilities: { supportsPromptAttachments: true },
		}]);
		testDisposables.add(sessionsService.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async resource => ({
				sessionResource: resource,
				history: [{ id: 'history', type: 'request', prompt: text, participant: sessionType, variableData }],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue('complete', true),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: starts.event,
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));
		instantiationService.stub(IChatSessionsService, sessionsService);
		testDisposables.add(chatAgentService.registerAgent(sessionType, { ...getAgentData(sessionType), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(sessionType, { async invoke() { return {}; } }));

		const service = createChatService();
		const ref = await service.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(ref);
		testDisposables.add(ref);
		starts.fire({ id: 'live', prompt: text, variableData });
		service.syncPendingRequestsFromRemote(sessionResource, [{ id: 'queued', kind: ChatRequestQueueKind.Queued, message: text, variableData }]);

		const model = ref.object;
		const persisted = testDisposables.add(instantiationService.createInstance(ChatModel, { value: model.toJSON(), serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const requests = [...model.getRequests(), model.getPendingRequests()[0].request, ...persisted.getRequests()];
		assert.deepStrictEqual(requests.map(request => request.message.parts
			.filter((part): part is ChatRequestDynamicVariablePart => part instanceof ChatRequestDynamicVariablePart)
			.map(part => ({ text: part.text, value: part.data, range: { start: part.range.start, endExclusive: part.range.endExclusive }, metadata: part._meta }))),
			Array.from({ length: 5 }, () => variableData.variables.map(variable => ({
				text: text.slice(variable.range.start, variable.range.endExclusive),
				value: variable.value,
				range: variable.range,
				metadata: variable._meta,
			}))));
	});

	test('troubleshoot skill via attachedContext is blocked when fileLogging.enabled is off', async () => {
		const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configService.setUserConfiguration(AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING, false);

		const troubleshootAgent: IChatAgentImplementation = {
			async invoke(_request, _progress, _history, _token) {
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent('troubleshootAgent', { ...getAgentData('troubleshootAgent'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('troubleshootAgent', troubleshootAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const skillUri = URI.from({ scheme: COPILOT_SKILL_URI_SCHEME, path: TROUBLESHOOT_SKILL_PATH });
		const response = await testService.sendRequest(model.sessionResource, 'investigate this issue', {
			attachedContext: [{
				id: 'troubleshoot-skill',
				name: 'troubleshoot',
				kind: 'generic',
				value: skillUri,
			}],
		});
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1);
		const responseContent = requests[0].response?.response.toString();
		assert.ok(responseContent?.includes(AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING), 'Response should mention the fileLogging setting');
	});

	test('troubleshoot skill via attachedContext proceeds when fileLogging.enabled is on', async () => {
		const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configService.setUserConfiguration(AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING, true);

		const troubleshootAgent: IChatAgentImplementation = {
			async invoke(_request, progress, _history, _token) {
				progress([{ kind: 'markdownContent', content: new MarkdownString('Troubleshooting complete') }]);
				return {};
			},
		};
		testDisposables.add(chatAgentService.registerAgent('troubleshootAgent2', { ...getAgentData('troubleshootAgent2'), isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation('troubleshootAgent2', troubleshootAgent));

		const testService = createChatService();
		const modelRef = testDisposables.add(startSessionModel(testService));
		const model = modelRef.object;

		const skillUri = URI.from({ scheme: COPILOT_SKILL_URI_SCHEME, path: TROUBLESHOOT_SKILL_PATH });
		const response = await testService.sendRequest(model.sessionResource, 'investigate this issue', {
			attachedContext: [{
				id: 'troubleshoot-skill',
				name: 'troubleshoot',
				kind: 'generic',
				value: skillUri,
			}],
		});
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		const requests = model.getRequests();
		assert.strictEqual(requests.length, 1);
		const responseContent = requests[0].response?.response.toString();
		assert.ok(!responseContent?.includes(AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING), 'Response should not contain the settings gate message');
	});

	test('switching between sessions disposes previous models and releases all references', async () => {
		const testService = createChatService();

		// Create 3 sessions with some content
		const sessions: { resource: URI; ref: IChatModelReference }[] = [];
		for (let i = 0; i < 3; i++) {
			const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
			const model = ref.object as ChatModel;
			model.addRequest({ parts: [], text: `request in session ${i}` }, { variables: [] }, 0);
			sessions.push({ resource: model.sessionResource, ref });
		}

		// Save all sessions so they can be restored later
		for (const s of sessions) {
			s.ref.dispose();
		}
		await testService.waitForModelDisposals();

		// Verify all models are disposed
		for (const s of sessions) {
			assert.strictEqual(testService.getSession(s.resource), undefined, `Session ${s.resource} should be disposed after ref release`);
		}

		// Now simulate "clicking through sessions" — load each one, switch to next
		// This mimics chatViewPane.loadSession() pattern: acquire new, release old
		let currentRef: IChatModelReference | undefined;
		for (const s of sessions) {
			const newRef = await testService.acquireOrLoadSession(s.resource, ChatAgentLocation.Chat, CancellationToken.None, 'test#switch');
			assert.ok(newRef, `Should be able to restore session ${s.resource}`);

			// Release old ref (like ChatViewPane.showModel does)
			currentRef?.dispose();
			currentRef = newRef;
		}

		// At this point, only the last session should have a live model
		await testService.waitForModelDisposals();
		const debugInfo = testService.getChatModelReferenceDebugInfo();
		assert.deepStrictEqual({
			totalModels: debugInfo.totalModels,
			totalReferences: debugInfo.totalReferences,
			models: debugInfo.models.map(m => ({
				resource: m.sessionResource.toString(),
				refCount: m.referenceCount,
				holders: m.holders,
				pendingDisposal: m.pendingDisposal,
				createdBy: m.createdBy,
			})),
		}, {
			totalModels: 1,
			totalReferences: 1,
			models: [{
				resource: sessions[2].resource.toString(),
				refCount: 1,
				holders: [{ holder: 'test#switch', count: 1 }],
				pendingDisposal: false,
				createdBy: 'test#switch',
			}],
		});
		assert.strictEqual(debugInfo.models[0].sessionResource.toString(), sessions[2].resource.toString(),
			'The live model should be the last session we switched to');

		// Verify the first two sessions' models are gone
		await testService.waitForModelDisposals();
		assert.strictEqual(testService.getSession(sessions[0].resource), undefined, 'Session 0 model should be disposed');
		assert.strictEqual(testService.getSession(sessions[1].resource), undefined, 'Session 1 model should be disposed');
		assert.ok(testService.getSession(sessions[2].resource), 'Session 2 model should still be alive');

		currentRef!.dispose();
		await testService.waitForModelDisposals();
	});

	test('previousModelRef pattern in ChatViewPane does not cause double-reference retention', async () => {
		const testService = createChatService();

		// Create 3 sessions
		const sessions: { resource: URI }[] = [];
		for (let i = 0; i < 3; i++) {
			const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
			const model = ref.object as ChatModel;
			model.addRequest({ parts: [], text: `request ${i}` }, { variables: [] }, 0);
			sessions.push({ resource: model.sessionResource });
			ref.dispose();
		}
		await testService.waitForModelDisposals();

		// Simulate the ChatViewPane._previousModelRef pattern:
		// showModel() does:
		//   this._previousModelRef.value = this.modelRef.value;  // <-- stores ref
		//   this.modelRef.value = undefined;                      // <-- disposes same ref!
		// This should NOT cause the model to stay alive because the
		// MutableDisposable setter disposes the old value after assigning the new one.

		// Load session 0
		const ref0 = await testService.acquireOrLoadSession(sessions[0].resource, ChatAgentLocation.Chat, CancellationToken.None, 'test');
		assert.ok(ref0);

		// "Switch" to session 1 using the buggy pattern
		const previousRef = ref0; // save reference (like _previousModelRef.value = modelRef.value)
		// Now dispose the ref (like modelRef.value = undefined which disposes via setter)
		ref0.dispose();

		// The previousRef IS ref0 — same object. It's now disposed.
		// So previousRef is holding a dead reference.

		// Load session 1
		const ref1 = await testService.acquireOrLoadSession(sessions[1].resource, ChatAgentLocation.Chat, CancellationToken.None, 'test');
		assert.ok(ref1);

		await testService.waitForModelDisposals();

		// Session 0 should be disposed because its ref was disposed and
		// previousRef is the same object (also disposed)
		assert.strictEqual(testService.getSession(sessions[0].resource), undefined,
			'Session 0 should be disposed -- the "previous ref" pattern did not keep it alive');

		// Only session 1 should be alive
		const debugInfo = testService.getChatModelReferenceDebugInfo();
		assert.strictEqual(debugInfo.totalModels, 1, 'Only session 1 should be alive');

		ref1.dispose();
		// Clean up previousRef — it's already disposed, calling again should be a no-op
		previousRef.dispose();
		await testService.waitForModelDisposals();
	});

	test('serializer _previous field does not retain data after model disposal', async () => {
		const testService = createChatService();

		// Create a session with content
		const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const model = ref.object as ChatModel;
		const sessionResource = model.sessionResource;
		model.addRequest({ parts: [], text: 'some request with data' }, { variables: [] }, 0);

		// Force serialization to populate dataSerializer._previous
		// (happens in willDisposeModel)
		ref.dispose();
		await testService.waitForModelDisposals();

		// Model should be gone
		assert.strictEqual(testService.getSession(sessionResource), undefined);

		// Restore and dispose again to verify clean disposal cycle
		const ref2 = await testService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, CancellationToken.None, 'test');
		assert.ok(ref2);
		const model2 = ref2.object as ChatModel;
		assert.ok(model2.dataSerializer, 'Restored model should have a dataSerializer');

		ref2.dispose();
		await testService.waitForModelDisposals();
		assert.strictEqual(testService.getSession(sessionResource), undefined, 'Model should be disposed after second cycle');
	});

	test('model becomes unreachable after all references released', async () => {
		const testService = createChatService();

		// Create a session with non-trivial content to track
		const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		let model: ChatModel | undefined = ref.object as ChatModel;
		const sessionResource = model.sessionResource;
		model.addRequest({ parts: [], text: 'a request' }, { variables: [] }, 0);

		// Use WeakRef to detect GC
		const weakModel = new WeakRef(model);

		// Dispose the reference and clear the local strong reference
		ref.dispose();
		model = undefined;
		await testService.waitForModelDisposals();

		// Model should not be in the store
		assert.strictEqual(testService.getSession(sessionResource), undefined, 'Model should be gone from store');

		// The reference debug snapshot should show no models
		const debugInfo = testService.getChatModelReferenceDebugInfo();
		assert.strictEqual(debugInfo.totalModels, 0, 'No models should be tracked');

		// Force GC and check weak ref
		if (typeof globalThis.gc === 'function') {
			globalThis.gc();
			// After GC, the weak reference should be cleared
			assert.strictEqual(weakModel.deref(), undefined, 'Model should be GC\'d after all references released');
		}
	});

	test('rapid session switching accumulates at most 2 live models', async () => {
		const testService = createChatService();

		// Create 5 sessions with content
		const sessionResources: URI[] = [];
		for (let i = 0; i < 5; i++) {
			const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
			const model = ref.object as ChatModel;
			model.addRequest({ parts: [], text: `session ${i} request` }, { variables: [] }, 0);
			sessionResources.push(model.sessionResource);
			ref.dispose();
		}
		await testService.waitForModelDisposals();

		// Now rapidly switch through all sessions without waiting for disposal
		let currentRef: IChatModelReference | undefined;
		for (const resource of sessionResources) {
			const newRef = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None, 'test#rapid');
			assert.ok(newRef);
			currentRef?.dispose();
			currentRef = newRef;
		}

		// After waiting for disposals, should be exactly 1
		await testService.waitForModelDisposals();
		const finalDebugInfo = testService.getChatModelReferenceDebugInfo();
		assert.strictEqual(finalDebugInfo.totalModels, 1, 'Should have exactly 1 model after waiting for disposals');

		currentRef!.dispose();
		await testService.waitForModelDisposals();
	});

	suite('loadRemoteSession progress streaming', () => {
		const remoteScheme = 'remote-streaming-test';

		interface IProvidedSessionOptions {
			readonly agent?: IChatAgentImplementation;
			readonly progressObs?: ISettableObservable<IChatProgress[]>;
			readonly isCompleteObs?: ISettableObservable<boolean>;
			readonly isReadOnly?: ISettableObservable<boolean>;
			readonly isInputBlocked?: ISettableObservable<boolean>;
			readonly historyStatus?: IChatSession['historyStatus'];
			readonly backgroundShellCount?: ISettableObservable<number | undefined>;
			readonly canvasContext?: ISettableObservable<ICanvasContext | undefined>;
			readonly interruptActiveResponseCallback?: () => Promise<boolean>;
			readonly onDidStartServerRequest?: Event<IChatSessionServerRequest>;
			readonly onDidChangeHistory?: Event<readonly IChatSessionHistoryItem[]>;
			readonly loadOlderHistory?: IChatSession['loadOlderHistory'];
			readonly olderHistoryCursor?: IChatSession['olderHistoryCursor'];
			readonly ownsHistoryRequestIds?: boolean;
			readonly history?: readonly IChatSessionHistoryItem[];
			readonly preserveHistoryItemIdentity?: boolean;
			readonly transferredState?: IChatSession['transferredState'];
			readonly onDidDisposeSession?: () => void;
		}

		function setupRemoteProvider(opts: IProvidedSessionOptions): { resource: URI; provided: IChatSession; resolutionCount: () => number } {
			const resource = URI.from({ scheme: remoteScheme, path: '/session-' + generateId() });
			let resolutions = 0;
			const mockSessionsService = new MockChatSessionsService();
			instantiationService.stub(IChatSessionsService, mockSessionsService);

			testDisposables.add(chatAgentService.registerAgent(remoteScheme, { ...getAgentData(remoteScheme), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(remoteScheme, opts.agent ?? { async invoke() { return {}; } }));

			let history = opts.history ?? [{ type: 'request', prompt: 'hello', participant: remoteScheme }];
			const onDidChangeHistory = opts.onDidChangeHistory;
			const provided: IChatSession = {
				sessionResource: resource,
				get history() { return history; },
				onWillDispose: Event.None,
				progressObs: opts.progressObs,
				isCompleteObs: opts.isCompleteObs,
				isReadOnly: opts.isReadOnly,
				isInputBlocked: opts.isInputBlocked,
				historyStatus: opts.historyStatus,
				backgroundShellCount: opts.backgroundShellCount,
				canvasContext: opts.canvasContext,
				interruptActiveResponseCallback: opts.interruptActiveResponseCallback,
				onDidStartServerRequest: opts.onDidStartServerRequest,
				loadOlderHistory: opts.loadOlderHistory,
				olderHistoryCursor: opts.olderHistoryCursor,
				ownsHistoryRequestIds: opts.ownsHistoryRequestIds,
				// Like the agent host provider, update the history before announcing the change.
				onDidChangeHistory: onDidChangeHistory && Event.map(onDidChangeHistory, next => history = next, testDisposables),
				preserveHistoryItemIdentity: opts.preserveHistoryItemIdentity,
				transferredState: opts.transferredState,
				dispose: () => opts.onDidDisposeSession?.(),
			};
			testDisposables.add(mockSessionsService.registerChatSessionContentProvider(remoteScheme, {
				provideChatSessionContent: () => {
					resolutions++;
					return Promise.resolve(provided);
				},
			}));

			return { resource, provided, resolutionCount: () => resolutions };
		}

		async function waitForRequestCount(model: IChatModel, count: number): Promise<void> {
			if (model.getRequests().length >= count) {
				return;
			}
			await Event.toPromise(Event.filter(model.onDidChange, () => model.getRequests().length >= count));
		}

		/**
		 * Waits until the response to `requestId` reads `response`. The model announces added and
		 * replaced requests, while a response announces changes to its content only to its own listeners.
		 */
		async function waitForResponse(model: IChatModel, requestId: string, response: string): Promise<void> {
			const getResponse = () => model.getRequests().find(request => request.id === requestId)?.response;
			let current = getResponse();
			while (current?.response.toString() !== response) {
				await Event.toPromise(Event.any(model.onDidChange, current?.onDidChange ?? Event.None));
				current = getResponse();
			}
		}

		function createHistory(count: number): IChatSessionHistoryItem[] {
			return Array.from({ length: count }, (_, index): IChatSessionHistoryItem[] => [
				{ type: 'request', id: `request-${index}`, prompt: `Prompt ${index}`, participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString(`Response ${index}`) }], participant: remoteScheme },
			]).flat();
		}

		function createSlowHistory(count: number): IChatSessionHistoryItem[] {
			const history = createHistory(count);
			for (const item of history) {
				if (item.type !== 'request') {
					continue;
				}
				const prompt = item.prompt;
				Object.defineProperty(item, 'prompt', {
					configurable: true,
					enumerable: true,
					get: () => {
						const end = Date.now() + 1;
						while (Date.now() < end) {
							void prompt.length;
						}
						return prompt;
					},
				});
			}
			return history;
		}

		/**
		 * Counts how often history replay yields to a new task, using the real clock.
		 */
		function trackHistoryReplayYields(service: ChatService): { readonly count: () => number; readonly reset: () => void } {
			let count = 0;
			service.setRemoteHistoryScheduler({
				...defaultRemoteChatHistoryScheduler,
				runInNewTask: callback => {
					count++;
					return defaultRemoteChatHistoryScheduler.runInNewTask(callback);
				},
			});
			return {
				count: () => count,
				reset: () => count = 0,
			};
		}

		/**
		 * Creates a history replay scheduler whose clock only advances by `advance`, so
		 * replay slices end at deterministic points. `onIdle` runs before each new task starts.
		 */
		function createManualHistoryReplayClock(onIdle?: () => void): { readonly scheduler: IRemoteChatHistoryScheduler; readonly advance: (ms: number) => void; readonly yields: () => number } {
			let now = 0;
			let yields = 0;
			return {
				scheduler: {
					now: () => now,
					runInNewTask: callback => {
						yields++;
						return disposableTimeout(() => {
							onIdle?.();
							callback();
						});
					},
				},
				advance: ms => now += ms,
				yields: () => yields,
			};
		}

		/**
		 * Creates a chat service whose history replay clock never advances. Live history refreshes
		 * are sliced by elapsed time, so with the real clock a slow machine continues a refresh in a
		 * later task. With this clock every refresh fits into one slice and is applied completely
		 * inside `fire`, so a test can snapshot the model right after firing a history change.
		 */
		function createChatServiceWithFrozenHistoryClock(): ChatService {
			const service = createChatService();
			service.setRemoteHistoryScheduler(createManualHistoryReplayClock().scheduler);
			return service;
		}

		/**
		 * Creates a history whose prompts each take one millisecond of the given clock to read.
		 */
		function createTimedHistory(count: number, clock: { readonly advance: (ms: number) => void }): IChatSessionHistoryItem[] {
			const history = createHistory(count);
			for (const item of history) {
				if (item.type !== 'request') {
					continue;
				}
				const prompt = item.prompt;
				Object.defineProperty(item, 'prompt', {
					configurable: true,
					enumerable: true,
					get: () => {
						clock.advance(1);
						return prompt;
					},
				});
			}
			return history;
		}

		test('removing external metadata cancels an unpublished restore without saving it again', async () => {
			const clock = createManualHistoryReplayClock();
			const { resource } = setupRemoteProvider({ history: createTimedHistory(30, clock) });
			const service = createChatService();
			const first = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(first);
			testDisposables.add(first);
			first.dispose();
			await service.waitForModelDisposals();
			assert.ok(await service.getMetadataForSession(resource));

			const paused = new DeferredPromise<void>();
			let resume: (() => void) | undefined;
			let pausedOnce = false;
			service.setRemoteHistoryScheduler({
				now: clock.scheduler.now,
				runInNewTask: callback => {
					if (pausedOnce) {
						return defaultRemoteChatHistoryScheduler.runInNewTask(callback);
					}
					pausedOnce = true;
					resume = callback;
					void paused.complete();
					return toDisposable(() => { });
				},
			});
			let publishedModels = 0;
			testDisposables.add(service.onDidCreateModel(() => publishedModels++));
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None).then(
				reference => ({ reference, error: undefined }),
				(error: unknown) => ({ reference: undefined, error }),
			);
			await paused.p;
			assert.strictEqual(service.getSession(resource), undefined);

			const removal = service.removeExternalSessionMetadata(resource);
			assert.ok(resume);
			resume();
			// Let a pre-fix restore finish so unwanted publication fails without timing out.
			service.setRemoteHistoryScheduler(defaultRemoteChatHistoryScheduler);
			const result = await loading;
			result.reference?.dispose();
			await removal;
			await service.waitForModelDisposals();

			assert.deepStrictEqual({
				publishedModels,
				cancelled: result.error instanceof Error && result.error.name === 'Canceled',
				metadata: await service.getMetadataForSession(resource),
				model: service.getSession(resource),
				references: service.getChatModelReferenceDebugInfo().totalReferences,
			}, { publishedModels: 0, cancelled: true, metadata: undefined, model: undefined, references: 0 });

			const fresh = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(fresh, 'a later load must not inherit the cancelled restore');
			testDisposables.add(fresh);
		});

		test('large history replay stays unpublished until every turn is restored', async () => {
			const history = createSlowHistory(100);
			const { resource } = setupRemoteProvider({ history });
			const service = createChatService();
			let createdModels = 0;
			const createdRequestCounts: number[] = [];
			const createdRequestInProgress: boolean[] = [];
			testDisposables.add(service.onDidCreateModel(model => {
				createdModels++;
				createdRequestCounts.push(model.getRequests().length);
				createdRequestInProgress.push(model.requestInProgress.get());
			}));
			let settled = false;
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None).then(ref => {
				settled = true;
				return ref;
			});
			await timeout(0);

			assert.deepStrictEqual({
				createdModels,
				publishedModel: service.getSession(resource),
				settled,
			}, {
				createdModels: 0,
				publishedModel: undefined,
				settled: false,
			});

			const ref = await loading;
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				createdModels,
				createdRequestCounts,
				createdRequestInProgress,
				requests: ref.object.getRequests().map(request => [request.id, request.message.text, request.response?.response.toString()]),
			}, {
				createdModels: 1,
				createdRequestCounts: [100],
				createdRequestInProgress: [false],
				requests: Array.from({ length: 100 }, (_, index) => [`request-${index}`, `Prompt ${index}`, `Response ${index}`]),
			});
		});

		test('large history replay uses a bounded number of time-budgeted slices', async () => {
			const clock = createManualHistoryReplayClock();
			const { resource } = setupRemoteProvider({ history: createTimedHistory(160, clock) });
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			// Each request takes 1ms to restore and a slice lasts 25ms.
			assert.deepStrictEqual({
				requests: ref.object.getRequests().length,
				yields: clock.yields(),
			}, {
				requests: 160,
				yields: 7, // six slice yields and the new task before publishing
			});
		});

		test('replay progresses in fixed slices when the host never becomes idle', async () => {
			const clock = createManualHistoryReplayClock();
			const taskStarts: number[] = [];
			const scheduler: IRemoteChatHistoryScheduler = {
				now: clock.scheduler.now,
				runInNewTask: callback => clock.scheduler.runInNewTask(() => {
					taskStarts.push(clock.scheduler.now());
					callback();
				}),
			};
			const { resource } = setupRemoteProvider({ history: createTimedHistory(163, clock) });
			const service = createChatService();
			service.setRemoteHistoryScheduler(scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const sliceLengths = taskStarts.slice(1).map((start, index) => start - taskStarts[index]);
			assert.deepStrictEqual({
				requests: ref.object.getRequests().length,
				tasks: taskStarts.length,
				slicesWithinBudget: sliceLengths.every(length => length <= 26),
			}, {
				requests: 163,
				tasks: 7,
				slicesWithinBudget: true,
			});
		});

		test('small history replay publishes without waiting for a new task', async () => {
			const clock = createManualHistoryReplayClock();
			const { resource } = setupRemoteProvider({ history: createTimedHistory(5, clock) });
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({ requests: ref.object.getRequests().length, yields: clock.yields() }, { requests: 5, yields: 0 });
		});

		test('history replay slower than the same-task threshold yields once before publishing', async () => {
			const clock = createManualHistoryReplayClock();
			const { resource } = setupRemoteProvider({ history: createTimedHistory(15, clock) });
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({ requests: ref.object.getRequests().length, yields: clock.yields() }, { requests: 15, yields: 1 });
		});

		test('cancelling during a same-task replay does not publish the model', async () => {
			const cts = testDisposables.add(new CancellationTokenSource());
			let reads = 0;
			const clock = createManualHistoryReplayClock();
			const { resource } = setupRemoteProvider({
				history: createTimedHistory(3, {
					advance: ms => {
						clock.advance(ms);
						if (++reads === 3) {
							cts.cancel();
						}
					}
				})
			});
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			let createdModels = 0;
			testDisposables.add(service.onDidCreateModel(() => createdModels++));
			await assert.rejects(service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, cts.token), error => error instanceof Error && error.name === 'Canceled');
			await service.waitForModelDisposals();

			assert.deepStrictEqual({
				createdModels,
				yields: clock.yields(),
				model: service.getSession(resource),
				references: service.getChatModelReferenceDebugInfo().totalReferences,
			}, { createdModels: 0, yields: 0, model: undefined, references: 0 });
		});

		test('history replay that needs a second slice yields a slice and a new task before publishing', async () => {
			const clock = createManualHistoryReplayClock();
			const { resource } = setupRemoteProvider({ history: createTimedHistory(30, clock) });
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({ requests: ref.object.getRequests().length, yields: clock.yields() }, { requests: 30, yields: 2 });
		});

		test('replay is not blocked by idle work that never runs', async () => {
			testDisposables.add(installFakeRunWhenIdle(() => toDisposable(() => { })));
			const { resource } = setupRemoteProvider({ history: createSlowHistory(100) });
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.strictEqual(ref.object.getRequests().length, 100);
		});

		test('a turn added to the session history during replay is applied after the restored turns', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const clock = createManualHistoryReplayClock(() => changes.fire(createHistory(81)));
			const { resource } = setupRemoteProvider({ history: createTimedHistory(80, clock), onDidChangeHistory: changes.event });
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				replayYielded: clock.yields() > 0,
				requests: ref.object.getRequests().map(request => [request.id, request.response?.response.toString()]).slice(-2),
				requestCount: ref.object.getRequests().length,
			}, {
				replayYielded: true,
				requests: [['request-79', 'Response 79'], ['request-80', 'Response 80']],
				requestCount: 81,
			});
		});

		test('a turn updated in the session history during replay is applied after the restored turns', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const updatedHistory = createHistory(80);
			updatedHistory[updatedHistory.length - 1] = { type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Updated 79') }], participant: remoteScheme };
			const clock = createManualHistoryReplayClock(() => changes.fire(updatedHistory));
			const { resource } = setupRemoteProvider({ history: createTimedHistory(80, clock), onDidChangeHistory: changes.event });
			const service = createChatService();
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				replayYielded: clock.yields() > 0,
				requests: ref.object.getRequests().map(request => [request.id, request.response?.response.toString()]).slice(-2),
				requestCount: ref.object.getRequests().length,
			}, {
				replayYielded: true,
				requests: [['request-78', 'Response 78'], ['request-79', 'Updated 79']],
				requestCount: 80,
			});
		});

		test('send waits for cooperative history replay to publish the restored model', async () => {
			const { resource } = setupRemoteProvider({ history: createSlowHistory(100) });
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			let sendSettled = false;
			const sending = service.sendRequest(resource, 'After restore').then(result => {
				sendSettled = true;
				return result;
			});
			await timeout(0);

			assert.deepStrictEqual({
				model: service.getSession(resource),
				sendSettled,
			}, {
				model: undefined,
				sendSettled: false,
			});

			const ref = await loading;
			assert.ok(ref);
			testDisposables.add(ref);
			const result = await sending;

			assert.deepStrictEqual({
				kind: result.kind,
				lastRequest: ref.object.getRequests().at(-1)?.message.text,
				requests: ref.object.getRequests().length,
			}, {
				kind: 'sent',
				lastRequest: 'After restore',
				requests: 101,
			});
		});

		test('cancelling a caller token after restore does not dispose its returned reference', async () => {
			const { resource } = setupRemoteProvider({ history: createHistory(1) });
			const service = createChatService();
			const cts = testDisposables.add(new CancellationTokenSource());
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, cts.token);
			assert.ok(ref);
			cts.cancel();
			await timeout(0);

			assert.strictEqual(service.getSession(resource), ref.object);

			ref.dispose();
			await service.waitForModelDisposals();
			assert.strictEqual(service.getSession(resource), undefined);
		});

		test('cancelling buffered cooperative history refresh with the real service leaves no model reference', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const { resource } = setupRemoteProvider({ history: createSlowHistory(100), onDidChangeHistory: changes.event });
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const cts = testDisposables.add(new CancellationTokenSource());
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, cts.token);
			await timeout(0);
			changes.fire(createHistory(1000));
			await timeout(0);
			cts.cancel();
			await assert.rejects(loading, error => error instanceof Error && error.name === 'Canceled');
			await service.waitForModelDisposals();

			assert.deepStrictEqual({
				model: service.getSession(resource),
				references: service.getChatModelReferenceDebugInfo().totalReferences,
			}, {
				model: undefined,
				references: 0,
			});
		});

		test('a concurrent caller keeps cooperative history replay alive when the first caller cancels', async () => {
			const history = createSlowHistory(100);
			const { resource, resolutionCount } = setupRemoteProvider({ history });
			const service = createChatService();
			const firstCancellation = testDisposables.add(new CancellationTokenSource());
			const first = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, firstCancellation.token);
			const second = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			await timeout(0);
			firstCancellation.cancel();
			await assert.rejects(first, error => error instanceof Error && error.name === 'Canceled');
			const secondRef = await second;
			assert.ok(secondRef);
			testDisposables.add(secondRef);

			assert.deepStrictEqual({
				requests: secondRef.object.getRequests().length,
				resolutions: resolutionCount(),
			}, {
				requests: 100,
				resolutions: 1,
			});
		});

		test('acquiring a session right after cancelling its only caller joins the running load', async () => {
			const { resource, resolutionCount } = setupRemoteProvider({ history: createSlowHistory(100) });
			const service = createChatService();
			const cancellation = testDisposables.add(new CancellationTokenSource());
			const first = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, cancellation.token);
			await timeout(0);
			cancellation.cancel();
			const second = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			await assert.rejects(first, error => error instanceof Error && error.name === 'Canceled');
			const ref = await second;
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				published: service.getSession(resource) === ref.object,
				requests: ref.object.getRequests().length,
				resolutions: resolutionCount(),
			}, {
				published: true,
				requests: 100,
				resolutions: 1,
			});
		});

		test('acquiring a session again after every caller cancelled its load starts a new load', async () => {
			const { resource, resolutionCount } = setupRemoteProvider({ history: createSlowHistory(100) });
			const service = createChatService();
			const cancellation = testDisposables.add(new CancellationTokenSource());
			const first = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, cancellation.token);
			await timeout(0);
			cancellation.cancel();
			await assert.rejects(first, error => error instanceof Error && error.name === 'Canceled');
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				published: service.getSession(resource) === ref.object,
				requests: ref.object.getRequests().length,
				resolutions: resolutionCount(),
			}, {
				published: true,
				requests: 100,
				resolutions: 2,
			});
		});

		test('an error during cooperative history replay disposes all partial model references', async () => {
			const { resource } = setupRemoteProvider({ history: createHistory(100) });
			const service = createChatService();
			const acceptResponseProgress = stub(ChatModel.prototype, 'acceptResponseProgress').throws(new Error('replay failed'));
			testDisposables.add(toDisposable(() => acceptResponseProgress.restore()));

			await assert.rejects(service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None), /replay failed/);
			await service.waitForModelDisposals();

			assert.deepStrictEqual({
				model: service.getSession(resource),
				references: service.getChatModelReferenceDebugInfo().totalReferences,
			}, {
				model: undefined,
				references: 0,
			});
		});

		test('history changes emitted during cooperative replay are applied after the initial history', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const history = createHistory(100);
			const updatedHistory = createHistory(101);
			let didEmitChange = false;
			const onDidChangeHistory: Event<readonly IChatSessionHistoryItem[]> = listener => {
				const disposable = changes.event(listener);
				if (!didEmitChange) {
					didEmitChange = true;
					queueMicrotask(() => changes.fire(updatedHistory));
				}
				return disposable;
			};
			const { resource } = setupRemoteProvider({ history, onDidChangeHistory });
			const service = createChatService();
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			const ref = await loading;
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				didEmitChange,
				lastRequest: ref.object.getRequests().map(request => [request.id, request.response?.response.toString()]).at(-1),
			}, {
				didEmitChange: true,
				lastRequest: ['request-100', 'Response 100'],
			});
		});

		test('server requests emitted during cooperative replay are applied before current progress', async () => {
			const starts = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const progress = observableValue<IChatProgress[]>('progress', []);
			const isComplete = observableValue('isComplete', false);
			const history: IChatSessionHistoryItem[] = [];
			for (let index = 0; index < 100; index++) {
				history.push(
					{ type: 'request', id: `request-${index}`, prompt: `Prompt ${index}`, participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString(`Response ${index}`) }], participant: remoteScheme },
				);
			}
			const { resource } = setupRemoteProvider({
				history,
				progressObs: progress,
				isCompleteObs: isComplete,
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: starts.event,
			});
			const service = createChatService();
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			await timeout(0);
			starts.fire({ id: 'server-request', prompt: 'Server request' });
			progress.set([{ kind: 'markdownContent', content: new MarkdownString('Server response') }], undefined);
			const ref = await loading;
			assert.ok(ref);
			testDisposables.add(ref);
			isComplete.set(true, undefined);

			assert.deepStrictEqual(ref.object.getRequests().map(request => [request.id, request.message.text, request.response?.response.toString()]).at(-1), ['server-request', 'Server request', 'Server response']);
		});

		test('an in-progress final confirmation remains visible and needs input after restore', async () => {
			const progress = observableValue<IChatProgress[]>('progress', []);
			const isComplete = observableValue('isComplete', false);
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', id: 'request', prompt: 'Prompt', participant: remoteScheme },
					{
						type: 'response',
						parts: [{ kind: 'confirmation', title: 'Confirm', message: 'Proceed?', data: undefined }],
						participant: remoteScheme,
					},
				],
				progressObs: progress,
				isCompleteObs: isComplete,
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const response = ref.object.getRequests()[0].response;

			assert.deepStrictEqual({
				active: ref.object.hasActiveRequest.get(),
				needsInput: ref.object.requestNeedsInput.get()?.detail,
				parts: response?.response.value.map(part => part.kind),
				state: response?.state,
			}, {
				active: true,
				needsInput: 'Confirm',
				parts: ['confirmation'],
				state: ResponseModelState.NeedsInput,
			});

			isComplete.set(true, undefined);
		});

		test('non-streaming restore waits for editing-session readiness before completing the last response', async () => {
			const editingState = observableValue('editingState', ChatEditingSessionState.Initial);
			const editingDisposables = testDisposables.add(new DisposableStore());
			let restoringModel: ChatModel | undefined;
			instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() {
				override startOrContinueGlobalEditingSession(chatModel: ChatModel): IChatEditingSession {
					restoringModel = chatModel;
					let addedChanges = false;
					editingDisposables.add(autorun(reader => {
						if (!addedChanges && editingState.read(reader) !== ChatEditingSessionState.Initial) {
							const request = chatModel.lastRequest;
							if (request) {
								addedChanges = true;
								chatModel.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Changes ready') });
							}
						}
					}));
					return {
						state: editingState,
						requestDisablement: observableValue('requestDisablement', []),
						entries: observableValue('entries', []),
						dispose: () => editingDisposables.dispose(),
					} as unknown as IChatEditingSession;
				}
			});
			const { resource } = setupRemoteProvider({ history: createHistory(1) });
			const service = createChatService();
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			await timeout(0);

			assert.ok(restoringModel);
			assert.deepStrictEqual({
				complete: restoringModel.getRequests()[0].response?.isComplete,
				published: service.getSession(resource),
			}, {
				complete: false,
				published: undefined,
			});

			editingState.set(ChatEditingSessionState.Idle, undefined);
			const ref = await loading;
			assert.ok(ref);
			testDisposables.add(ref);
			assert.deepStrictEqual({
				complete: ref.object.getRequests()[0].response?.isComplete,
				response: ref.object.getRequests()[0].response?.response.toString(),
			}, {
				complete: true,
				response: 'Response 0Changes ready',
			});
		});

		test('anonymous live final turn keeps its local id across a history refresh', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const progress = observableValue<IChatProgress[]>('progress', []);
			const isComplete = observableValue('isComplete', false);
			const initialHistory: IChatSessionHistoryItem[] = [
				{ type: 'request', prompt: 'Prompt', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Initial') }], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({
				history: initialHistory,
				onDidChangeHistory: changes.event,
				progressObs: progress,
				isCompleteObs: isComplete,
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const requestId = ref.object.getRequests()[0].id;

			changes.fire([
				initialHistory[0],
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Refreshed') }], participant: remoteScheme },
			]);
			isComplete.set(true, undefined);
			await waitForResponse(ref.object, requestId, 'Refreshed');

			assert.deepStrictEqual(ref.object.getRequests().map(request => [request.id, request.response?.response.toString()]), [[requestId, 'Refreshed']]);
		});

		test('does not infer timing for live reasoning or reasoning replayed from history', async () => {
			const progress = observableValue<IChatProgress[]>('progress', []);
			const isComplete = observableValue('isComplete', false);
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', prompt: 'Earlier', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'thinking', id: 'restored', value: 'Restored reasoning' }, { kind: 'markdownContent', content: new MarkdownString('Earlier answer') }], participant: remoteScheme },
					{ type: 'request', prompt: 'Now', participant: remoteScheme },
				],
				progressObs: progress,
				isCompleteObs: isComplete,
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			await waitForRequestCount(ref.object, 2);

			const clock = useFakeTimers({ now: 5000, toFake: ['Date'] });
			try {
				progress.set([{ kind: 'thinking', id: 'live', value: 'Live reasoning' }], undefined);
				clock.tick(1500);
				progress.set([{ kind: 'thinking', id: 'live', value: 'Live reasoning' }, { kind: 'markdownContent', content: new MarkdownString('Answer') }], undefined);
			} finally {
				clock.restore();
			}
			isComplete.set(true, undefined);

			assert.deepStrictEqual(ref.object.getRequests().map(request => request.response?.response.value.flatMap(part => part.kind === 'thinking'
				? [{ id: part.id, startedAt: part.reasoningStartedAt, durationMs: part.reasoningDurationMs }]
				: [])), [
				[{ id: 'restored', startedAt: undefined, durationMs: undefined }],
				[{ id: 'live', startedAt: undefined, durationMs: undefined }],
			]);
		});

		test('does not time work already underway when it reconnects to a running turn', async () => {
			const runningTool = new ChatToolInvocation({ invocationMessage: 'Reading a.ts' }, { id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal }, 'running', undefined, {});
			const snapshot: IChatProgress[] = [{ kind: 'thinking', id: 'underway', value: 'Reasoning before the reconnect' }, runningTool];
			const progress = observableValue<IChatProgress[]>('progress', snapshot);
			const isComplete = observableValue('isComplete', false);
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'Now', participant: remoteScheme }],
				progressObs: progress,
				isCompleteObs: isComplete,
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			await waitForRequestCount(ref.object, 1);

			const clock = useFakeTimers({ now: 5000, toFake: ['Date'] });
			try {
				progress.set([...snapshot, { kind: 'markdownContent', content: new MarkdownString('Between') }, { kind: 'thinking', id: 'live', value: 'Live reasoning' }], undefined);
				clock.tick(1500);
				progress.set([...progress.get(), { kind: 'markdownContent', content: new MarkdownString('Answer') }], undefined);
			} finally {
				clock.restore();
			}
			isComplete.set(true, undefined);

			assert.deepStrictEqual({
				reasoning: ref.object.getRequests()[0].response?.response.value.flatMap(part => part.kind === 'thinking'
					? [{ id: part.id, startedAt: part.reasoningStartedAt, durationMs: part.reasoningDurationMs }]
					: []),
				runningToolStartedAt: runningTool.startedAt,
			}, {
				reasoning: [
					{ id: 'underway', startedAt: undefined, durationMs: undefined },
					{ id: 'live', startedAt: undefined, durationMs: undefined },
				],
				runningToolStartedAt: undefined,
			});
		});

		test('send waits for a sliced live history refresh while preserving the model', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', id: 'request-0', prompt: 'Prompt 0', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Response 0') }], participant: remoteScheme },
				],
				onDidChangeHistory: changes.event,
			});
			const service = createChatService();
			instantiationService.stub(IChatService, service);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			await waitForRequestCount(ref.object, 1);
			const history = createSlowHistory(160);

			changes.fire(history);
			let sendSettled = false;
			const sending = service.sendRequest(resource, 'After refresh').then(result => {
				sendSettled = true;
				return result;
			});
			await timeout(0);
			const requestsAfterFirstSlice = ref.object.getRequests().length;
			const sendSettledAfterFirstSlice = sendSettled;
			const sendResult = await sending;

			assert.deepStrictEqual({
				refreshWasPartial: requestsAfterFirstSlice > 1 && requestsAfterFirstSlice < 160,
				sendSettledAfterFirstSlice,
				sendKind: sendResult.kind,
				requests: ref.object.getRequests().map(request => request.message.text).slice(-2),
				sameModel: service.getSession(resource) === ref.object,
			}, {
				refreshWasPartial: true,
				sendSettledAfterFirstSlice: false,
				sendKind: 'sent',
				requests: ['Prompt 159', 'After refresh'],
				sameModel: true,
			});
		});

		test('one-turn refresh of a large history does not yield for scans or unchanged turns', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const history = createHistory(1000);
			const { resource } = setupRemoteProvider({ history, onDidChangeHistory: changes.event });
			const service = createChatService();
			const yields = trackHistoryReplayYields(service);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			yields.reset();

			changes.fire([
				...history,
				{ type: 'request', id: 'request-1000', prompt: 'Prompt 1000', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Response 1000') }], participant: remoteScheme },
			]);
			await waitForResponse(ref.object, 'request-1000', 'Response 1000');

			assert.deepStrictEqual({
				requests: ref.object.getRequests().length,
				yields: yields.count(),
			}, {
				requests: 1001,
				yields: 0,
			});
		});

		test('disposing a model cancels an in-progress sliced history refresh', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const { resource } = setupRemoteProvider({
				history: createHistory(1),
				onDidChangeHistory: changes.event,
			});
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			changes.fire(createHistory(1000));
			await timeout(0);
			ref.dispose();
			await service.waitForModelDisposals();
			await timeout(20);

			assert.deepStrictEqual({
				model: service.getSession(resource),
				references: service.getChatModelReferenceDebugInfo().totalReferences,
			}, {
				model: undefined,
				references: 0,
			});
		});

		test('disposing the service cancels an unpublished cooperative history replay', async () => {
			let sessionDisposed = false;
			const { resource } = setupRemoteProvider({ history: createSlowHistory(100), onDidDisposeSession: () => sessionDisposed = true });
			const service = createChatService();
			let createdModels = 0;
			testDisposables.add(service.onDidCreateModel(() => createdModels++));
			const loading = service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			await timeout(0);
			service.dispose();
			await assert.rejects(loading, error => error instanceof Error && error.name === 'Canceled');

			assert.deepStrictEqual({ createdModels, sessionDisposed }, { createdModels: 0, sessionDisposed: true });
		});

		test('a sliced history refresh reintroduces a changed turn the user removed while it waited', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'first', prompt: 'First', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
				{ type: 'request', id: 'last', prompt: 'Last', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
			const service = createChatService();
			let removedDuringRefresh = false;
			let published = false;
			const clock = createManualHistoryReplayClock(() => {
				if (published && !removedDuringRefresh) {
					removedDuringRefresh = true;
					void service.removeRequest(resource, 'last');
				}
			});
			service.setRemoteHistoryScheduler(clock.scheduler);
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			published = true;

			// Each inserted turn takes 1ms, so the refresh waits for a slice before it reaches the changed last turn.
			changes.fire([
				...first.slice(0, 2),
				...createTimedHistory(50, clock),
				first[2],
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('New response') }], participant: remoteScheme },
			]);
			await waitForResponse(ref.object, 'last', 'New response');

			assert.deepStrictEqual({
				removedDuringRefresh,
				requests: ref.object.getRequests().map(request => request.message.text),
			}, {
				removedDuringRefresh: true,
				requests: ['First', ...Array.from({ length: 50 }, (_, index) => `Prompt ${index}`), 'Last'],
			});
		});

		test('server requests wait for a sliced live history refresh before consuming progress', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const starts = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const progress = observableValue<IChatProgress[]>('progress', []);
			const isComplete = observableValue('isComplete', false);
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', id: 'request-0', prompt: 'Prompt 0', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Response 0') }], participant: remoteScheme },
				],
				onDidChangeHistory: changes.event,
				onDidStartServerRequest: starts.event,
				progressObs: progress,
				isCompleteObs: isComplete,
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			await waitForRequestCount(ref.object, 1);
			const history: IChatSessionHistoryItem[] = [];
			for (let index = 0; index < 100; index++) {
				history.push(
					{ type: 'request', id: `request-${index}`, prompt: `Prompt ${index}`, participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString(`Response ${index}`) }], participant: remoteScheme },
				);
			}
			changes.fire(history);
			starts.fire({ id: 'server-request', prompt: 'Server request' });
			progress.set([{ kind: 'markdownContent', content: new MarkdownString('Server response') }], undefined);
			await waitForResponse(ref.object, 'server-request', 'Server response');
			isComplete.set(true, undefined);
			await waitForResponse(ref.object, 'request-99', 'Response 99');

			assert.deepStrictEqual({
				active: ref.object.hasActiveRequest.get(),
				requests: ref.object.getRequests().slice(-2).map(request => [request.id, request.response?.response.toString()]),
			}, {
				active: false,
				requests: [
					['request-99', 'Response 99'],
					['server-request', 'Server response'],
				],
			});
		});

		test('an in-progress streamed session keeps its model until the provided session completes', async () => {
			// Agent Host sessions complete their in-flight turn when they are
			// disposed (e.g. because the remote connection was replaced). Until
			// then the model is kept alive by the in-progress request and reopening
			// reuses it; afterwards reopening must resolve fresh content.
			const isCompleteObs = observableValue('isComplete', false);
			const { resource, resolutionCount } = setupRemoteProvider({
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs,
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			// The model's in-progress keep-alive acquires through IChatService.
			instantiationService.stub(IChatService, service);

			const first = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(first);
			const firstModel = first.object;
			first.dispose();
			await service.waitForModelDisposals();
			const reopenedWhileInProgress = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(reopenedWhileInProgress);
			const reusedWhileInProgress = reopenedWhileInProgress.object === firstModel;
			reopenedWhileInProgress.dispose();

			isCompleteObs.set(true, undefined);
			await service.waitForModelDisposals();
			const reopenedAfterCompletion = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(reopenedAfterCompletion);
			testDisposables.add(reopenedAfterCompletion);

			assert.deepStrictEqual({
				reusedWhileInProgress,
				reusedAfterCompletion: reopenedAfterCompletion.object === firstModel,
				resolutions: resolutionCount(),
			}, {
				reusedWhileInProgress: true,
				reusedAfterCompletion: false,
				resolutions: 2,
			});
		});

		test('reopening a kept-alive model after its provided session is disposed loads a live session', async () => {
			// Like an Agent Host session, each provided session is read-only once disposed
			// (e.g. because its remote connection was replaced).
			const resource = URI.from({ scheme: remoteScheme, path: '/session-' + generateId() });
			const mockSessionsService = new MockChatSessionsService();
			instantiationService.stub(IChatSessionsService, mockSessionsService);
			testDisposables.add(chatAgentService.registerAgent(remoteScheme, { ...getAgentData(remoteScheme), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(remoteScheme, { async invoke() { return {}; } }));
			const providedSessions: IChatSession[] = [];
			testDisposables.add(mockSessionsService.registerChatSessionContentProvider(remoteScheme, {
				provideChatSessionContent: async () => {
					const disposed = observableValue('disposed', false);
					const onWillDispose = testDisposables.add(new Emitter<void>());
					const provided: IChatSession = {
						sessionResource: resource,
						history: [{ type: 'request', prompt: 'hello', participant: remoteScheme }],
						onWillDispose: onWillDispose.event,
						isReadOnly: disposed,
						// The turn never completes, so the model keeps itself alive.
						progressObs: observableValue<IChatProgress[]>('progress', []),
						isCompleteObs: observableValue('isComplete', false),
						interruptActiveResponseCallback: async () => true,
						dispose: () => {
							disposed.set(true, undefined);
							onWillDispose.fire();
						},
					};
					providedSessions.push(provided);
					return provided;
				},
			}));
			const service = createChatService();
			// The model's in-progress keep-alive acquires through IChatService.
			instantiationService.stub(IChatService, service);

			const first = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(first);
			const firstModel = first.object;
			first.dispose();
			providedSessions[0].dispose();
			await service.waitForModelDisposals();

			const reopened = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(reopened);
			testDisposables.add(reopened);

			assert.deepStrictEqual({
				reusedDisposedSessionModel: reopened.object === firstModel,
				isReadOnly: reopened.object.isReadOnly.get(),
				resolutions: providedSessions.length,
			}, {
				reusedDisposedSessionModel: false,
				isReadOnly: false,
				resolutions: 2,
			});
		});

		test('a session disposed mid-turn does not block sends after its idle session is reopened', async () => {
			const resource = URI.from({ scheme: remoteScheme, path: '/session-' + generateId() });
			const mockSessionsService = new MockChatSessionsService();
			instantiationService.stub(IChatSessionsService, mockSessionsService);
			testDisposables.add(chatAgentService.registerAgent(remoteScheme, { ...getAgentData(remoteScheme), isDefault: true }));
			testDisposables.add(chatAgentService.registerAgentImplementation(remoteScheme, { async invoke() { return {}; } }));
			const providedSessions: IChatSession[] = [];
			testDisposables.add(mockSessionsService.registerChatSessionContentProvider(remoteScheme, {
				provideChatSessionContent: async () => {
					// The first session is disposed with its turn still running. The reopened one
					// is idle and streams nothing, so it has no turn of its own to complete.
					const onWillDispose = testDisposables.add(new Emitter<void>());
					const provided: IChatSession = providedSessions.length === 0 ? {
						sessionResource: resource,
						history: [{ type: 'request', prompt: 'hello', participant: remoteScheme }],
						onWillDispose: onWillDispose.event,
						progressObs: observableValue<IChatProgress[]>('progress', []),
						isCompleteObs: observableValue('isComplete', false),
						interruptActiveResponseCallback: async () => true,
						dispose: () => onWillDispose.fire(),
					} : {
						sessionResource: resource,
						history: [{ type: 'request', prompt: 'hello', participant: remoteScheme }],
						onWillDispose: onWillDispose.event,
						dispose: () => onWillDispose.fire(),
					};
					providedSessions.push(provided);
					return provided;
				},
			}));
			const service = createChatService();
			// The model's in-progress keep-alive acquires through IChatService.
			instantiationService.stub(IChatService, service);

			const first = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(first);
			first.dispose();
			providedSessions[0].dispose();
			await service.waitForModelDisposals();

			const reopened = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(reopened);
			testDisposables.add(reopened);
			const result = await service.sendRequest(resource, 'follow up');

			assert.deepStrictEqual({ result: result.kind, resolutions: providedSessions.length }, { result: 'sent', resolutions: 2 });
		});

		test('cached history refreshes append new turns and clear status without replacing the model, input or unchanged requests', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const historyStatus = observableValue<IChatSessionHistoryStatus | undefined>('historyStatus', undefined);
			let refreshes = 0;
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'one', prompt: 'First message', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('First response') }], participant: remoteScheme },
			];
			const { resource, resolutionCount } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event, historyStatus });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const firstRequest = ref.object.getRequests()[0];
			const input = ref.object.inputModel;
			const initialStatus = ref.object.historyStatus?.get();
			ref.object.inputModel.setState({ inputText: 'Unsent local draft' });
			historyStatus.set({
				kind: 'history', message: 'Recent messages may be missing.',
				action: { label: 'Refresh', run: async () => { refreshes++; } },
			}, undefined);
			await ref.object.historyStatus!.get()!.action!.run();
			changes.fire([...first,
			{ type: 'request', id: 'two', prompt: 'Sent in ChatGPT', participant: remoteScheme },
			{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Partial') }], participant: remoteScheme },
			]);
			changes.fire([...first,
			{ type: 'request', id: 'two', prompt: 'Sent in ChatGPT', participant: remoteScheme },
			{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Complete external response') }], participant: remoteScheme },
			]);
			historyStatus.set(undefined, undefined);
			const reopened = testDisposables.add((await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None))!);
			assert.deepStrictEqual({
				initialStatus, refreshes, status: ref.object.historyStatus?.get(), sameModel: reopened.object === ref.object,
				sameInput: input === reopened.object.inputModel, resolutions: resolutionCount(),
				requests: ref.object.getRequests().map(request => [request.id, request.message.text, request.response?.response.toString()]),
				unchangedRequest: ref.object.getRequests()[0] === firstRequest,
				draft: ref.object.inputModel.state.get()?.inputText,
			}, {
				initialStatus: undefined, refreshes: 1, status: undefined, sameModel: true, sameInput: true, resolutions: 1,
				requests: [['one', 'First message', 'First response'], ['two', 'Sent in ChatGPT', 'Complete external response']],
				unchangedRequest: true, draft: 'Unsent local draft',
			});
		});

		for (const preserveHistoryItemIdentity of [true, false]) {
			test(`history metadata updates preserve request and view identity only when opted in: ${preserveHistoryItemIdentity}`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const first: IChatSessionHistoryItem[] = [
					{ type: 'request', id: 'one', prompt: 'Hello', participant: remoteScheme, modelId: 'raw-model' },
					{
						type: 'response', participant: remoteScheme, parts: [
							{ kind: 'usage', promptTokens: 100, completionTokens: 20 },
							{ kind: 'markdownContent', content: new MarkdownString('Response') },
						]
					},
				];
				const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event, preserveHistoryItemIdentity });
				const service = createChatServiceWithFrozenHistoryClock();
				const ref = testDisposables.add((await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None))!);
				const model = ref.object;
				const request = model.getRequests()[0];
				const response = request.response;
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				const views = viewModel.getItems();
				const responseView = views.filter(isResponseVM)[0];
				const renderData = { renderedParts: [], renderedWordCount: 1, lastRenderTime: 42 };
				responseView.renderData = renderData;
				responseView.currentRenderedHeight = 120;
				responseView.usedReferencesExpanded = true;
				responseView.vulnerabilitiesListExpanded = true;
				const requestDataId = views.filter(isRequestVM)[0].dataId;
				let updated: IChatSessionHistoryItem[] = [];
				for (const revision of [1, 2]) {
					updated = [
						{ type: 'request', id: 'one', prompt: 'Hello', participant: remoteScheme, modelId: `live-model-${revision}` },
						{
							type: 'response', participant: remoteScheme, details: `Live model ${revision}`, parts: [
								{ kind: 'autoModeResolution', resolved: { id: 'first', name: `First model ${revision}` } },
								{ kind: 'autoModeResolution', resolved: { id: 'second', name: `Second model ${revision}` } },
								{ kind: 'usage', promptTokens: 120, completionTokens: 27, actualModelId: `live-model-${revision}` },
								{ kind: 'markdownContent', content: new MarkdownString('Response') },
							]
						},
					];
					changes.fire(updated);
				}
				const current = model.getRequests()[0];
				const currentViews = viewModel.getItems();
				const currentResponseView = currentViews.filter(isResponseVM)[0];
				const live = {
					sameRequest: current === request, sameResponse: current.response === response,
					sameViews: currentViews.every((item, index) => item === views[index]),
					renderData: currentResponseView.renderData === renderData,
					height: currentResponseView.currentRenderedHeight,
					referencesExpanded: currentResponseView.usedReferencesExpanded,
					vulnerabilitiesExpanded: currentResponseView.vulnerabilitiesListExpanded,
					requestRenderInvalidated: currentViews.filter(isRequestVM)[0].dataId !== requestDataId,
					modelId: current.modelId, details: current.response?.result?.details,
					actualModelId: current.response?.usage?.actualModelId,
					completionTokens: current.response?.completionTokenCountObs.get(),
					routes: current.response?.response.value.filter(part => part.kind === 'autoModeResolution').map(part => part.resolved?.name),
				};
				changes.fire(updated);
				const repeated = model.getRequests()[0] === current && viewModel.getItems().every((item, index) => item === currentViews[index]);
				changes.fire([
					{ type: 'request', id: 'one', prompt: 'Hello', participant: remoteScheme },
					{ type: 'response', participant: remoteScheme, parts: [{ kind: 'markdownContent', content: new MarkdownString('Response') }] },
				]);
				const cleared = model.getRequests()[0];
				assert.deepStrictEqual({
					live, repeated,
					cleared: {
						sameRequest: cleared === current, modelId: cleared.modelId, details: cleared.response?.result?.details,
						usage: cleared.response?.usage, completionTokens: cleared.response?.completionTokenCountObs.get(),
						parts: cleared.response?.response.value.map(part => part.kind),
					},
				}, {
					live: {
						sameRequest: preserveHistoryItemIdentity, sameResponse: preserveHistoryItemIdentity, sameViews: preserveHistoryItemIdentity,
						renderData: preserveHistoryItemIdentity, height: preserveHistoryItemIdentity ? 120 : undefined,
						referencesExpanded: preserveHistoryItemIdentity ? true : undefined, vulnerabilitiesExpanded: preserveHistoryItemIdentity,
						requestRenderInvalidated: true, modelId: 'live-model-2', details: 'Live model 2',
						actualModelId: 'live-model-2', completionTokens: 27, routes: ['First model 2', 'Second model 2'],
					},
					repeated: true,
					cleared: { sameRequest: preserveHistoryItemIdentity, modelId: undefined, details: undefined, usage: undefined, completionTokens: undefined, parts: ['markdownContent'] },
				});
			});
		}

		test('metadata-only promotion preserves local removals while reconciling changed content and new turns', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const turn = (id: string, text: string, modelId = 'recorded'): IChatSessionHistoryItem[] => [
				{ type: 'request', id, prompt: id, participant: remoteScheme, modelId },
				{ type: 'response', participant: remoteScheme, details: modelId, parts: [{ kind: 'markdownContent', content: new MarkdownString(text) }] },
			];
			const { resource } = setupRemoteProvider({
				history: [...turn('keep', 'Retained'), ...turn('change', 'Old'), ...turn('removed', 'Removed')],
				onDidChangeHistory: changes.event, preserveHistoryItemIdentity: true,
			});
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = testDisposables.add((await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None))!);
			const model = ref.object as ChatModel;
			const [retained, changed] = model.getRequests();
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
			const views = viewModel.getItems().slice(0, 2);
			model.removeRequest('removed');
			model.inputModel.setState({ inputText: 'Unsent draft' });
			changes.fire([...turn('keep', 'Retained', 'live'), ...turn('change', 'New', 'live'), ...turn('removed', 'Removed', 'live'), ...turn('new', 'Added', 'live')]);
			assert.deepStrictEqual({
				requests: model.getRequests().map(request => [request.id, request.modelId, request.response?.response.toString()]),
				sameRetained: model.getRequests()[0] === retained,
				changedReplaced: model.getRequests()[1] !== changed,
				viewsRetained: viewModel.getItems().slice(0, 2).every((item, index) => item === views[index]),
				draft: model.inputModel.state.get()?.inputText,
			}, {
				requests: [['keep', 'live', 'Retained'], ['change', 'live', 'New'], ['new', 'live', 'Added']],
				sameRetained: true, changedReplaced: true, viewsRetained: true, draft: 'Unsent draft',
			});
		});

		test('promotes recorded history to a live turn without replacing the model, input, or unchanged requests', async () => {
			const traceMessages: string[] = [];
			const loadTrace = testDisposables.add(new CloudSandboxSessionTrace(new class extends NullLogService {
				override info(message: string): void { traceMessages.push(message); }
			}()));
			const historyChanges = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const serverRequests = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const isCompleteObs = observableValue('complete', true);
			const isReadOnly = observableValue('readOnly', true);
			const first: IChatSessionHistoryItem[] = [
				{ id: 'first', type: 'request', prompt: 'First', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Finished') }], participant: remoteScheme },
			];
			const active: IChatSessionHistoryItem = { id: 'active', type: 'request', prompt: 'Continue', participant: remoteScheme };
			const { resource, provided, resolutionCount } = setupRemoteProvider({
				history: [...first, active, { type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Recorded prefix') }], participant: remoteScheme }],
				onDidChangeHistory: historyChanges.event, onDidStartServerRequest: serverRequests.event,
				progressObs, isCompleteObs, isReadOnly, interruptActiveResponseCallback: async () => true,
				preserveHistoryItemIdentity: true,
			});
			loadTrace.associate(provided);
			const service = createChatServiceWithFrozenHistoryClock();
			instantiationService.stub(IChatService, service);
			const ref = testDisposables.add((await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None))!);
			const model = ref.object;
			const input = model.inputModel;
			const firstRequest = model.getRequests()[0];
			input.setState({ inputText: 'Unsent draft' });

			transaction(tx => {
				const liveFirst = first.map(item => item.type === 'request' ? { ...item, modelId: 'live-model' } : { ...item, details: 'Live model' });
				historyChanges.fire([...liveFirst, active, { type: 'response', parts: [], participant: remoteScheme }]);
				serverRequests.fire({ id: 'active', prompt: 'Continue', resume: true });
				progressObs.set([{ kind: 'markdownContent', content: new MarkdownString('Recorded prefix and live continuation') }], tx);
				isCompleteObs.set(false, tx);
				isReadOnly.set(false, tx);
			});
			isCompleteObs.set(true, undefined);
			const reopened = testDisposables.add((await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None))!);
			assert.deepStrictEqual({
				sameModel: reopened.object === model, sameInput: model.inputModel === input,
				sameTrace: CloudSandboxSessionTrace.get(model) === loadTrace,
				modelReadyEvents: traceMessages.filter(message => message.includes('event=modelReady')).length,
				sameFirstRequest: model.getRequests()[0] === firstRequest, resolutions: resolutionCount(),
				draft: input.state.get()?.inputText, readOnly: model.isReadOnly.get(),
				requests: model.getRequests().map(request => [request.id, request.response?.response.toString()]),
			}, {
				sameModel: true, sameInput: true, sameFirstRequest: true, resolutions: 1,
				sameTrace: true, modelReadyEvents: 1,
				draft: 'Unsent draft', readOnly: false,
				requests: [['first', 'Finished'], ['active', 'Recorded prefix and live continuation']],
			});
		});

		for (const change of ['metadata', 'content'] as const) {
			test(`passive history preserves model and view order when an older response changes ${change}`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const first: IChatSessionHistoryItem[] = [
					{ type: 'request', id: 'readme', prompt: 'Add a README', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('README added') }], participant: remoteScheme, elapsedMs: 1000 },
				];
				const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
				const service = createChatServiceWithFrozenHistoryClock();
				const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const model = ref.object as ChatModel;
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				const previousDataId = viewModel.getItems().filter(isRequestVM)[0].dataId;
				const local = model.addRequest({ parts: [], text: 'hi' }, { variables: [] }, 0);
				model.acceptResponseProgress(local, { kind: 'markdownContent', content: new MarkdownString('Hi!') });
				local.response?.complete();
				const localResponse = local.response;
				const localView = viewModel.getItems().slice(-2);
				model.inputModel.setState({ inputText: 'Unsent draft' });
				const response = change === 'content' ? 'README updated' : 'README added';
				const updated: IChatSessionHistoryItem[] = [
					first[0],
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString(response) }], participant: remoteScheme, elapsedMs: 1200 },
					{ type: 'request', id: local.id, prompt: 'hi', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Hi!') }], participant: remoteScheme },
				];
				changes.fire(updated);
				const refreshedRequests = [...model.getRequests()];
				const refreshedItems = viewModel.getItems();
				changes.fire(updated);

				assert.deepStrictEqual({
					requests: model.getRequests().map(request => [request.message.text, request.response?.response.toString()]),
					items: viewModel.getItems().map(item => isRequestVM(item) ? item.messageText : isResponseVM(item) ? item.response.toString() : 'pending'),
					localPreserved: model.getRequests()[1] === local && local.response === localResponse,
					localViewPreserved: viewModel.getItems().slice(-2).every((item, index) => item === localView[index]),
					repeatPreserved: model.getRequests().every((request, index) => request === refreshedRequests[index])
						&& viewModel.getItems().every((item, index) => item === refreshedItems[index]),
					requestRenderInvalidated: viewModel.getItems().filter(isRequestVM)[0].dataId !== previousDataId,
					elapsedMs: model.getRequests()[0].response?.elapsedMs,
					draft: model.inputModel.state.get()?.inputText,
				}, {
					requests: [['Add a README', response], ['hi', 'Hi!']],
					items: ['Add a README', response, 'hi', 'Hi!'],
					localPreserved: true, localViewPreserved: true, repeatPreserved: true, requestRenderInvalidated: true, elapsedMs: 1200, draft: 'Unsent draft',
				});
			});
		}

		test('passive history inserts older turns before existing turns without duplicating local turns', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'readme', prompt: 'Add a README', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
			const restored = model.getRequests()[0];
			const local = model.addRequest({ parts: [], text: 'hi' }, { variables: [] }, 0);
			local.response?.complete();
			const updated: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'older', prompt: 'Older request', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
				...first,
				{ type: 'request', id: 'peer', prompt: 'Peer request', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
				{ type: 'request', id: local.id, prompt: 'hi', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
			];
			changes.fire(updated);
			changes.fire(updated);

			assert.deepStrictEqual({
				requests: model.getRequests().map(request => request.message.text),
				items: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
				restoredPreserved: model.getRequests()[1] === restored,
				localPreserved: model.getRequests()[3] === local,
			}, {
				requests: ['Older request', 'Add a README', 'Peer request', 'hi'],
				items: ['Older request', 'Add a README', 'Peer request', 'hi'],
				restoredPreserved: true, localPreserved: true,
			});
		});

		test('passive history preserves generated request identities when the provider omits IDs', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', prompt: 'Restored request', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const id = model.getRequests()[0].id;
			const local = model.addRequest({ parts: [], text: 'Local request' }, { variables: [] }, 0);
			local.response?.complete();
			const updated: IChatSessionHistoryItem[] = [
				first[0],
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Updated reply') }], participant: remoteScheme },
			];
			changes.fire(updated);
			changes.fire(updated);
			assert.deepStrictEqual(model.getRequests().map(request => [request.id, request.message.text, request.response?.response.toString()]), [
				[id, 'Restored request', 'Updated reply'],
				[local.id, 'Local request', ''],
			]);
		});

		for (const change of ['prepend', 'remove'] as const) {
			test(`passive history matches ID-less turns when older history changes: ${change}`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const first: IChatSessionHistoryItem[] = [
					{ type: 'request', prompt: 'First', participant: remoteScheme },
					{ type: 'response', parts: [], participant: remoteScheme },
					{ type: 'request', prompt: 'Second', participant: remoteScheme },
					{ type: 'response', parts: [], participant: remoteScheme },
				];
				const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
				const service = createChatServiceWithFrozenHistoryClock();
				const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const model = ref.object as ChatModel;
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				const original = [...model.getRequests()];
				const local = model.addRequest({ parts: [], text: 'Local' }, { variables: [] }, 0);
				local.response!.complete();
				const updated: IChatSessionHistoryItem[] = change === 'prepend' ? [
					{ type: 'request', prompt: 'Older', participant: remoteScheme },
					{ type: 'response', parts: [], participant: remoteScheme },
					...first,
				] : first.slice(2);
				changes.fire(updated);
				const secondIndex = change === 'prepend' ? 2 : 0;

				assert.deepStrictEqual({
					requests: model.getRequests().map(request => request.message.text),
					items: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
					secondPreserved: model.getRequests()[secondIndex] === original[1],
					firstPreservedOrRemoved: change === 'prepend'
						? model.getRequests()[1] === original[0]
						: !model.getRequests().some(request => request.id === original[0].id),
					localPreserved: model.getRequests().at(-1) === local,
				}, {
					requests: change === 'prepend' ? ['Older', 'First', 'Second', 'Local'] : ['Second', 'Local'],
					items: change === 'prepend' ? ['Older', 'First', 'Second', 'Local'] : ['Second', 'Local'],
					secondPreserved: true, firstPreservedOrRemoved: true, localPreserved: true,
				});
			});
		}

		test('loads older history in front of a running request without replaying it as a new send', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const history: IChatSessionHistoryItem[] = [{ id: 'recent', type: 'request', prompt: 'Recent', participant: remoteScheme }];
			const cursor = observableValue<string | undefined>('cursor', 'older');
			let loads = 0;
			const { resource } = setupRemoteProvider({
				history, onDidChangeHistory: changes.event, olderHistoryCursor: cursor,
				loadOlderHistory: async () => {
					loads++;
					changes.fire([
						{ id: 'first', type: 'request', prompt: 'First', participant: remoteScheme },
						{ id: 'second', type: 'request', prompt: 'Second', participant: remoteScheme },
						...history,
					]);
					cursor.set(undefined, undefined);
				},
			});
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const view = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
			const recent = model.lastRequest;
			const live = model.addRequest({ text: 'Live', parts: [] }, { variables: [] }, 0);
			let sends = 0;
			testDisposables.add(view.onDidChange(change => { if (change?.kind === 'addRequest') { sends++; } }));
			const before = model.olderHistoryCursor.get();
			await Promise.all([model.loadOlderHistory!(), model.loadOlderHistory!()]);
			assert.deepStrictEqual({
				order: view.getItems().filter(isRequestVM).map(item => item.messageText), sends, loads, cursors: [before, model.olderHistoryCursor.get()],
				preserved: model.getRequests()[2] === recent && model.lastRequest === live,
				active: model.hasActiveRequest.get(), complete: model.getRequests().map(r => r.response?.isIncomplete.get()),
			}, { order: ['First', 'Second', 'Recent', 'Live'], sends: 0, loads: 1, cursors: ['older', undefined], preserved: true, active: true, complete: [false, false, false, true] });
			model.cancelRequest(live);
		});

		test('keeps a fetched page searchable as pending until its replacement history is applied', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const recent = { id: 'recent', type: 'request', prompt: 'Recent', participant: remoteScheme } as const;
			const cursor = observableValue<string | undefined>('cursor', 'last page');
			let loads = 0;
			const { resource } = setupRemoteProvider({
				history: [recent], onDidChangeHistory: changes.event, olderHistoryCursor: cursor, ownsHistoryRequestIds: true,
				loadOlderHistory: async () => {
					loads++;
					changes.fire([{ ...recent, id: 'older', prompt: 'Unique early match' }, { ...recent }]);
					cursor.set(undefined, undefined);
				},
			});
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			const model = testDisposables.add(ref).object as ChatModel;
			const live = model.addRequest({ parts: [], text: 'Live' }, { variables: [] }, 0);
			let finished = false;
			const page = model.loadOlderHistory!().then(() => { finished = true; });
			await timeout(0);
			const before = { finished, cursor: model.olderHistoryCursor.get(), rows: model.getRequests().map(r => r.id) };
			const samePage = model.loadOlderHistory!();
			live.response!.complete();
			await Promise.all([page, samePage]);
			assert.deepStrictEqual({ before, loads, cursor: model.olderHistoryCursor.get(), prompts: model.getRequests().map(r => r.message.text) }, {
				before: { finished: false, cursor: 'last page', rows: ['recent', live.id] }, loads: 1, cursor: undefined,
				prompts: ['Unique early match', 'Recent', 'Live'],
			});
		});

		test('disposing the model cancels a page waiting for its replacement history', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const recent = { id: 'recent', type: 'request', prompt: 'Recent', participant: remoteScheme } as const;
			const { resource } = setupRemoteProvider({
				history: [recent], onDidChangeHistory: changes.event,
				loadOlderHistory: async () => changes.fire([{ ...recent, id: 'older' }, { ...recent }]),
			});
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			const model = testDisposables.add(ref).object as ChatModel;
			model.addRequest({ parts: [], text: 'Live' }, { variables: [] }, 0);
			const page = model.loadOlderHistory!();
			await timeout(0);
			model.dispose();
			await assert.rejects(page, isCancellationError);
		});

		test('authoritative history removes confirmed local turns even if snapshots coalesce while streaming', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first = { id: 'one', type: 'request', prompt: 'First', participant: remoteScheme } as const;
			const { resource } = setupRemoteProvider({ history: [first], onDidChangeHistory: changes.event, ownsHistoryRequestIds: true });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			const model = testDisposables.add(ref).object as ChatModel;
			const local = model.addRequest({ parts: [], text: 'Local' }, { variables: [] }, 0);
			const observed = { ...first, prompt: 'Local', id: local.id };
			changes.fire([first, observed]);
			changes.fire([first]);
			local.response!.complete();
			await timeout(0);
			const afterCoalescing = model.getRequests().map(request => request.id);
			const settled = model.addRequest({ parts: [], text: 'Settled' }, { variables: [] }, 0);
			settled.response!.complete();
			changes.fire([first, { ...first, prompt: 'Settled', id: settled.id }]);
			const sameLocal = model.lastRequest === settled;
			changes.fire([]);
			changes.fire([{ ...first, id: 'replacement' }]);
			assert.deepStrictEqual({ afterCoalescing, sameLocal, final: model.getRequests().map(request => request.id) }, {
				afterCoalescing: ['one'], sameLocal: true, final: ['replacement'],
			});
		});

		test('send-time history truncation preserves the optimistic request before host confirmation', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first = { id: 'keep', type: 'request', prompt: 'First', participant: remoteScheme } as const;
			const { resource } = setupRemoteProvider({
				history: [first, { ...first, id: 'discard' }], onDidChangeHistory: changes.event, ownsHistoryRequestIds: true,
			});
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			const model = testDisposables.add(ref).object as ChatModel;
			const sending = model.addRequest({ parts: [], text: 'New branch' }, { variables: [] }, 0);
			const response = sending.response!;
			changes.fire([first]);
			const inFlight = model.lastRequest === sending && model.hasActiveRequest.get();
			response.complete();
			await timeout(0);
			assert.deepStrictEqual({ inFlight, sameResponse: model.lastRequest?.response === response, ids: model.getRequests().map(r => r.id) }, {
				inFlight: true, sameResponse: true, ids: ['keep', sending.id],
			});
		});

		for (const [previousCount, nextCount] of [[2, 1], [1, 2]]) {
			test(`passive history does not reuse ambiguous ID-less identities: ${previousCount} to ${nextCount}`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const history: IChatSessionHistoryItem[] = Array.from({ length: previousCount }, () => [
					{ type: 'request' as const, prompt: 'Repeated request', participant: remoteScheme },
					{ type: 'response' as const, parts: [], participant: remoteScheme },
				]).flat();
				const { resource } = setupRemoteProvider({ history, onDidChangeHistory: changes.event });
				const service = createChatServiceWithFrozenHistoryClock();
				const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const model = ref.object as ChatModel;
				const previousIds = new Set(model.getRequests().map(request => request.id));
				const updated: IChatSessionHistoryItem[] = Array.from({ length: nextCount }, () => [
					{ type: 'request' as const, prompt: 'Repeated request', participant: remoteScheme },
					{ type: 'response' as const, parts: [], participant: remoteScheme },
				]).flat();
				changes.fire(updated);
				const refreshed = [...model.getRequests()];
				changes.fire(updated);

				assert.deepStrictEqual({
					count: model.getRequests().length,
					reusedAmbiguousId: model.getRequests().some(request => previousIds.has(request.id)),
					uniqueIds: new Set(model.getRequests().map(request => request.id)).size,
					identicalRefreshPreserved: model.getRequests().every((request, index) => request === refreshed[index]),
				}, {
					count: nextCount, reusedAmbiguousId: false, uniqueIds: nextCount, identicalRefreshPreserved: true,
				});
			});
		}

		test('passive history applies only the latest update after a local response finishes streaming', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'readme', prompt: 'Add a README', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Original reply') }], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
			const local = model.addRequest({ parts: [], text: 'hi' }, { variables: [] }, 0);
			model.acceptResponseProgress(local, { kind: 'markdownContent', content: new MarkdownString('Still') });
			let replacements = 0;
			testDisposables.add(model.onDidChange(event => {
				if (event.kind === 'addRequest' && event.replacedRequest) {
					replacements++;
				}
			}));
			for (const content of ['Intermediate reply', 'Latest reply']) {
				changes.fire([
					first[0],
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString(content) }], participant: remoteScheme },
				]);
			}
			const whileStreaming = model.getRequests().map(request => request.response?.response.toString());
			model.acceptResponseProgress(local, { kind: 'markdownContent', content: new MarkdownString(' here.') });
			local.response?.complete();
			await new Promise<void>(resolve => queueMicrotask(resolve));

			assert.deepStrictEqual({
				whileStreaming, replacements,
				requests: model.getRequests().map(request => [request.message.text, request.response?.response.toString()]),
				items: viewModel.getItems().map(item => isRequestVM(item) ? item.messageText : isResponseVM(item) ? item.response.toString() : 'pending'),
				localPreserved: model.getRequests()[1] === local,
			}, {
				whileStreaming: ['Original reply', 'Still'], replacements: 1,
				requests: [['Add a README', 'Latest reply'], ['hi', 'Still here.']],
				items: ['Add a README', 'Latest reply', 'hi', 'Still here.'],
				localPreserved: true,
			});
		});

		for (const draft of ['', 'A newer draft']) {
			test(`a rejected request retains its prompt and error across history refresh without replacing ${draft ? 'a newer' : 'an empty'} draft`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const invoked = new DeferredPromise<void>();
				const rejection = new DeferredPromise<never>();
				const history: IChatSessionHistoryItem[] = [
					{ type: 'request', id: 'accepted', prompt: 'Accepted request', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Original response') }], participant: remoteScheme },
				];
				const { resource } = setupRemoteProvider({
					history,
					onDidChangeHistory: changes.event,
					agent: {
						invoke: () => {
							invoked.complete();
							return rejection.p;
						},
					},
				});
				const service = createChatServiceWithFrozenHistoryClock();
				instantiationService.stub(IChatService, service);
				const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const model = ref.object;
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				const sent = await service.sendRequest(resource, 'Keep this rejected prompt', { agentIdSilent: remoteScheme });
				assert.ok(ChatSendResult.isSent(sent));
				await invoked.p;
				const response = await sent.data.responseCreatedPromise;
				const attachments: IChatRequestVariableEntry[] = draft
					? [{ kind: 'file', id: 'new-draft-file', name: 'draft.ts', value: URI.file('/workspace/draft.ts') }]
					: [];
				model.inputModel.setState({ inputText: draft, attachments });
				const message = 'Your message could not be sent: The host cannot accept this request.';
				await rejection.error(new Error(message));
				await sent.data.responseCompletePromise;
				changes.fire([
					history[0],
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('Refreshed response') }], participant: remoteScheme },
				]);
				await waitForResponse(model, 'accepted', 'Refreshed response');

				assert.deepStrictEqual({
					items: viewModel.getItems().map(item => isRequestVM(item) ? item.messageText : isResponseVM(item) ? item.errorDetails?.message ?? item.response.toString() : 'pending'),
					responsePreserved: model.getRequests().at(-1)?.response === response,
					complete: response?.isComplete,
					active: model.hasActiveRequest.get(),
					draft: model.inputModel.state.get()?.inputText,
					attachments: model.inputModel.state.get()?.attachments,
				}, {
					items: ['Accepted request', 'Refreshed response', 'Keep this rejected prompt', message],
					responsePreserved: true,
					complete: true,
					active: false,
					draft,
					attachments,
				});
			});
		}

		test('passive history removes absent restored turns without removing local turns', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'removed', prompt: 'Removed request', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
				{ type: 'request', id: 'retained', prompt: 'Retained request', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
			const retained = model.getRequests()[1];
			const local = model.addRequest({ parts: [], text: 'Local request' }, { variables: [] }, 0);
			local.response?.complete();
			changes.fire(first.slice(2));

			assert.deepStrictEqual({
				requests: model.getRequests().map(request => request.message.text),
				items: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
				retained: model.getRequests()[0] === retained,
				local: model.getRequests()[1] === local,
			}, {
				requests: ['Retained request', 'Local request'],
				items: ['Retained request', 'Local request'],
				retained: true, local: true,
			});
		});

		for (const withRequestId of [true, false]) {
			test(`passive history preserves checkpoint removals when a later local response changes (request ID: ${withRequestId})`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const first: IChatSessionHistoryItem[] = [
					{ type: 'request', id: 'retained', prompt: 'Retained request', participant: remoteScheme },
					{ type: 'response', parts: [], participant: remoteScheme },
					{ type: 'request', id: withRequestId ? 'removed' : undefined, prompt: 'Removed request', participant: remoteScheme },
					{ type: 'response', parts: [], participant: remoteScheme },
				];
				const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
				const service = createChatServiceWithFrozenHistoryClock();
				const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const model = ref.object as ChatModel;
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				const [retained, removed] = model.getRequests();
				const local = model.addRequest({ parts: [], text: 'Local request' }, { variables: [] }, 0);
				local.response?.complete();
				const localHistory: IChatSessionHistoryItem[] = [
					{ type: 'request', id: local.id, prompt: 'Local request', participant: remoteScheme },
					{ type: 'response', parts: [], participant: remoteScheme, elapsedMs: 1000 },
				];
				changes.fire([...first, ...localHistory]);

				model.setCheckpoint(removed.id);
				for (const request of [...model.getRequests()].reverse()) {
					if (request.shouldBeBlocked.get()) {
						await service.removeRequest(resource, request.id);
					}
				}
				model.setCheckpoint(undefined);

				const updated: IChatSessionHistoryItem[] = [
					...first,
					localHistory[0],
					{ type: 'response', parts: [], participant: remoteScheme, elapsedMs: 2000 },
				];
				changes.fire(updated);
				changes.fire(updated);
				const next = model.addRequest({ parts: [], text: 'New branch' }, { variables: [] }, 0);
				next.response?.complete();

				assert.deepStrictEqual({
					requests: model.getRequests().map(request => request.message.text),
					items: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
					retained: model.getRequests()[0] === retained,
					previousRequest: model.getRequests()[model.getRequests().indexOf(next) - 1] === retained,
				}, {
					requests: ['Retained request', 'New branch'],
					items: ['Retained request', 'New branch'],
					retained: true,
					previousRequest: true,
				});
			});
		}

		for (const withRequestId of [true, false]) {
			for (const removedLocally of [true, false]) {
				for (const omittedFirst of [true, false]) {
					test(`passive history applies changed or reintroduced turns (removed locally: ${removedLocally}, request ID: ${withRequestId}, omitted first: ${omittedFirst})`, async () => {
						const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
						const first: IChatSessionHistoryItem[] = [
							{ type: 'request', id: 'retained', prompt: 'Retained request', participant: remoteScheme },
							{ type: 'response', parts: [], participant: remoteScheme },
							{ type: 'request', id: withRequestId ? 'repeated' : undefined, prompt: 'Repeated request', participant: remoteScheme },
							{ type: 'response', parts: [], participant: remoteScheme },
						];
						const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
						const service = createChatServiceWithFrozenHistoryClock();
						const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
						assert.ok(ref);
						testDisposables.add(ref);
						const model = ref.object as ChatModel;
						const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
						if (removedLocally) {
							await service.removeRequest(resource, model.getRequests()[1].id);
						}
						if (omittedFirst) {
							changes.fire(first.slice(0, 2));
						}
						for (const elapsedMs of [1000, 2000]) {
							changes.fire([
								...first.slice(0, 3),
								{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('New response') }], participant: remoteScheme, elapsedMs },
							]);
						}
						const next = model.addRequest({ parts: [], text: 'New branch' }, { variables: [] }, 0);
						next.response?.complete();

						assert.deepStrictEqual({
							requests: model.getRequests().map(request => [request.message.text, request.response?.response.toString()]),
							items: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
							previousRequest: model.getRequests()[model.getRequests().indexOf(next) - 1].message.text,
						}, {
							requests: [['Retained request', ''], ['Repeated request', 'New response'], ['New branch', '']],
							items: ['Retained request', 'Repeated request', 'New branch'],
							previousRequest: 'Repeated request',
						});
					});
				}
			}
		}

		for (const [previousCount, nextCount] of [[1, 1], [2, 1], [1, 2]]) {
			test(`passive history does not reuse removed ID-less identities after omission: ${previousCount} to ${nextCount}`, async () => {
				const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
				const first: IChatSessionHistoryItem[] = Array.from({ length: previousCount }, () => [
					{ type: 'request' as const, prompt: 'Repeated request', participant: remoteScheme },
					{ type: 'response' as const, parts: [], participant: remoteScheme },
				]).flat();
				const updated: IChatSessionHistoryItem[] = Array.from({ length: nextCount }, () => [
					{ type: 'request' as const, prompt: 'Repeated request', participant: remoteScheme },
					{ type: 'response' as const, parts: [{ kind: 'markdownContent' as const, content: new MarkdownString('New response') }], participant: remoteScheme },
				]).flat();
				const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
				const service = createChatServiceWithFrozenHistoryClock();
				const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				testDisposables.add(ref);
				const model = ref.object as ChatModel;
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				const previousIds = new Set(model.getRequests().map(request => request.id));
				for (const requestId of previousIds) {
					await service.removeRequest(resource, requestId);
				}
				changes.fire([]);
				changes.fire(updated);

				assert.deepStrictEqual({
					count: model.getRequests().length,
					items: viewModel.getItems().filter(isRequestVM).length,
					reusedRemovedId: model.getRequests().some(request => previousIds.has(request.id)),
					uniqueIds: new Set(model.getRequests().map(request => request.id)).size,
					responses: model.getRequests().map(request => request.response?.response.toString()),
				}, { count: nextCount, items: nextCount, reusedRemovedId: false, uniqueIds: nextCount, responses: Array.from({ length: nextCount }, () => 'New response') });
			});
		}

		test('passive history removals update the last request and cost before notifying observers', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const history: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'first', prompt: 'First', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 1 }], participant: remoteScheme },
				{ type: 'request', id: 'retained', prompt: 'Retained', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 2 }], participant: remoteScheme },
				{ type: 'request', id: 'last', prompt: 'Last', participant: remoteScheme },
				{ type: 'response', parts: [{ kind: 'usage', promptTokens: 10, completionTokens: 2, copilotCredits: 3 }], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history, onDidChangeHistory: changes.event });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
			const retained = model.getRequests()[1];
			const removals: { lastRequest: string | undefined; cost: number }[] = [];
			testDisposables.add(model.onDidChange(event => {
				if (event.kind === 'removeRequest') {
					removals.push({ lastRequest: model.lastRequest?.id, cost: model.sessionCost });
				}
			}));
			const initialCost = model.sessionCost;
			const initiallyActive = model.hasActiveRequest.get();
			changes.fire(history.slice(2, 4));
			const lastRequest = model.lastRequestObs.get();
			retained.response!.reopen();

			assert.deepStrictEqual({
				initialCost, initiallyActive, removals,
				lastRequestPreserved: lastRequest === retained,
				resumedActive: model.hasActiveRequest.get(),
				items: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
			}, {
				initialCost: 6, initiallyActive: false,
				removals: [{ lastRequest: 'last', cost: 5 }, { lastRequest: 'retained', cost: 2 }],
				lastRequestPreserved: true, resumedActive: true, items: ['Retained'],
			});
			retained.response!.complete();
		});

		test('passive history waits for a local response and preserves locally added requests', async () => {
			const changes = testDisposables.add(new Emitter<readonly IChatSessionHistoryItem[]>());
			const first: IChatSessionHistoryItem[] = [
				{ type: 'request', id: 'one', prompt: 'First', participant: remoteScheme },
				{ type: 'response', parts: [], participant: remoteScheme },
			];
			const { resource } = setupRemoteProvider({ history: first, onDidChangeHistory: changes.event });
			const service = createChatServiceWithFrozenHistoryClock();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const model = ref.object as ChatModel;
			const local = model.addRequest({ parts: [], text: 'Local request' }, { variables: [] }, 0);
			changes.fire([...first, { type: 'request', id: 'external', prompt: 'External', participant: remoteScheme }, { type: 'response', parts: [], participant: remoteScheme }]);
			const whileActive = model.getRequests().map(request => request.message.text);
			local.response?.complete();
			await new Promise<void>(resolve => queueMicrotask(resolve));
			assert.deepStrictEqual({ whileActive, after: model.getRequests().map(request => request.message.text), preserved: model.getRequests().includes(local) }, {
				whileActive: ['First', 'Local request'], after: ['First', 'Local request', 'External'], preserved: true,
			});
		});

		test('request-only hidden session history keeps its response visible and persists', async () => {
			const { resource } = setupRemoteProvider({
				history: [{
					id: 'request-only-hidden',
					type: 'request',
					prompt: 'carrier',
					participant: remoteScheme,
					isRequestHidden: true,
				}, {
					type: 'response',
					participant: remoteScheme,
					parts: [{ kind: 'systemNotification', content: new MarkdownString('Visible notice') }],
				}],
			});
			const testService = createChatService();
			const modelReference = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(modelReference);
			const model = testDisposables.add(modelReference);
			const request = model.object.getRequests()[0];
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model.object, undefined));
			const before = {
				requestHidden: request.isRequestHiddenFromTranscript,
				turnHidden: request.isHiddenFromTranscript,
				responseHidden: request.response?.isHiddenFromTranscript,
				visibleItems: viewModel.getItems().map(item => isResponseVM(item) ? 'response' : 'request'),
			};

			const restoredService = createChatService();
			const restored = testDisposables.add(restoredService.loadSessionFromData(JSON.parse(JSON.stringify(model.object)))!);
			const restoredRequest = restored.object.getRequests()[0];
			const restoredViewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, restored.object, undefined));

			assert.deepStrictEqual({
				before,
				restored: {
					requestHidden: restoredRequest.isRequestHiddenFromTranscript,
					turnHidden: restoredRequest.isHiddenFromTranscript,
					responseHidden: restoredRequest.response?.isHiddenFromTranscript,
					visibleItems: restoredViewModel.getItems().map(item => isResponseVM(item) ? 'response' : 'request'),
				},
			}, {
				before: {
					requestHidden: true,
					turnHidden: false,
					responseHidden: false,
					visibleItems: ['response'],
				},
				restored: {
					requestHidden: true,
					turnHidden: false,
					responseHidden: false,
					visibleItems: ['response'],
				},
			});
		});

		let idCounter = 0;
		function generateId(): string {
			return `${Date.now()}-${idCounter++}`;
		}

		for (const provider of ['claude', 'codex']) {
			for (const path of ['/saved', '/untitled-draft']) {
				test(`policy revocation keeps a held ${provider} ${path} model read-only after removal`, async () => {
					const setting = `chat.agentHost.${provider}Agent.enabled`;
					const configurationService = new class extends TestConfigurationService {
						policyBlocked = false;
						override inspect<T>(key: string) {
							const value = super.inspect<T>(key);
							return { ...value, policyValue: key === setting && this.policyBlocked ? value.value : undefined };
						}
					}({ [setting]: false });
					instantiationService.stub(IConfigurationService, configurationService);
					const sessionsService = new MockChatSessionsService();
					instantiationService.stub(IChatSessionsService, sessionsService);
					const resource = URI.from({ scheme: `agent-host-${provider}`, path });
					testDisposables.add(sessionsService.registerChatSessionContentProvider(resource.scheme, {
						provideChatSessionContent: async () => ({ sessionResource: resource, history: path === '/saved' ? [{ type: 'request', prompt: 'Saved question', participant: resource.scheme }] : [], onWillDispose: Event.None, dispose() { } }),
					}));
					const service = createChatService();
					const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
					assert.ok(ref);
					testDisposables.add(ref);
					ref.object.inputModel.setState({ inputText: 'Unsent draft' });
					const requests = ref.object.getRequests();
					const states = [ref.object.isReadOnly.get()];
					for (const blocked of [true, false, true]) {
						configurationService.policyBlocked = blocked;
						configurationService.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: key => key === setting, affectedKeys: new Set([setting]), change: { keys: [setting], overrides: [] }, source: ConfigurationTarget.MEMORY });
						states.push(ref.object.isReadOnly.get());
					}
					assert.deepStrictEqual({ states, draft: ref.object.inputModel.state.get()?.inputText, requests: ref.object.getRequests().length }, { states: [false, true, true, true], draft: 'Unsent draft', requests: path === '/saved' ? 1 : 0 });
					assert.strictEqual(ref.object.getRequests()[0], requests[0]);
					const historyStatus = ref.object.historyStatus?.get();
					assert.deepStrictEqual({ kind: historyStatus?.kind, message: historyStatus?.message, action: historyStatus?.action?.label }, {
						kind: 'history',
						message: 'Your organization has disabled this agent. This conversation is read-only. Continue in Copilot to copy the conversation and keep the original.',
						action: 'Continue in Copilot',
					});
					assert.deepStrictEqual(await service.sendRequest(resource, 'Do not send'), { kind: 'rejected', reason: 'Session is read-only' });
				});
			}
		}

		test('contributed session read-only state is preserved on the chat model', async () => {
			const isReadOnly = observableValue<boolean>('isReadOnly', true);
			const { resource } = setupRemoteProvider({ isReadOnly });

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const sendResult = await testService.sendRequest(resource, 'Do not send');
			const states = [ref.object.isReadOnly.get()];
			isReadOnly.set(false, undefined);
			states.push(ref.object.isReadOnly.get());

			assert.deepStrictEqual({ states, sendResult }, {
				states: [true, false],
				sendResult: { kind: 'rejected', reason: 'Session is read-only' },
			});
		});

		test('contributed session background shell count stays live on the chat model', async () => {
			const backgroundShellCount = observableValue<number | undefined>('backgroundShellCount', undefined);
			const { resource } = setupRemoteProvider({ backgroundShellCount });
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const states = [ref.object.backgroundShellCount?.get()];
			for (const count of [1, 2, 0]) {
				backgroundShellCount.set(count, undefined);
				states.push(ref.object.backgroundShellCount?.get());
			}
			assert.deepStrictEqual(states, [undefined, 1, 2, 0]);
		});

		test('forwards live canvas context without serializing presentation or transient sources', async () => {
			const canvasContext = observableValue<ICanvasContext | undefined>('canvasContext', undefined);
			const { resource } = setupRemoteProvider({ canvasContext });
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const before = ref.object.canvasContext?.get();
			const context: ICanvasContext = {
				owner: { providerId: 'test', session: resource, chat: URI.parse('chat:/peer') },
				canvases: constObservable([{
					resource: URI.parse('canvas:/secret-presentation'),
					instanceId: 'preview',
					title: 'Preview',
					source: URI.parse('https://secret.test/?token=private'),
				}]),
			};
			canvasContext.set(context, undefined);
			const serialized = JSON.stringify(ref.object);
			assert.deepStrictEqual({
				before,
				live: ref.object.canvasContext?.get() === context,
				serializedContext: serialized.includes('canvasContext') || serialized.includes('secret-presentation') || serialized.includes('secret.test'),
			}, { before: undefined, live: true, serializedContext: false });
		});

		test('blocked input rejects send, queue and resend without modifying the transcript', async () => {
			const isInputBlocked = observableValue('inputBlocked', true);
			const { resource } = setupRemoteProvider({ isInputBlocked });
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			const initial = ref.object.getRequests().slice();
			const send = await service.sendRequest(resource, 'Do not send');
			const queue = await service.sendRequest(resource, 'Do not queue', { queue: ChatRequestQueueKind.Queued });
			await service.resendRequest(initial[0]);
			const unchanged = ref.object.getRequests().every((request, index) => request === initial[index]);
			isInputBlocked.set(false, undefined);
			assert.deepStrictEqual({ send, queue, unchanged, requests: ref.object.getRequests().length, pending: ref.object.getPendingRequests().length, unblocked: !ref.object.isInputBlocked.get(), readOnly: ref.object.isReadOnly.get() }, {
				send: { kind: 'rejected', reason: 'Session input is blocked' },
				queue: { kind: 'rejected', reason: 'Session input is blocked' },
				unchanged: true, requests: initial.length, pending: 0, unblocked: true, readOnly: false,
			});
		});

		test('restores request timestamps from remote session history', async () => {
			const timestamp = 1_752_012_321_000;
			const completedAt = timestamp + 2_500;
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', prompt: 'hello', participant: remoteScheme, timestamp },
					{ type: 'response', parts: [], participant: remoteScheme, elapsedMs: 2_500, completedAt },
				],
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				timestamp: ref.object.getRequests()[0].timestamp,
				requestTimestamp: ref.object.getRequests()[0].requestTimestamp,
				elapsedMs: ref.object.getRequests()[0].response?.elapsedMs,
				completedAt: ref.object.getRequests()[0].response?.completedAt,
				completionTimestamp: ref.object.getRequests()[0].response?.completionTimestamp,
			}, {
				timestamp,
				requestTimestamp: timestamp,
				elapsedMs: 2_500,
				completedAt,
				completionTimestamp: completedAt,
			});
		});

		test('times a turn that was already running when its session was loaded from the turn\'s start', async () => {
			const startedAt = Date.now() - 40_000;
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', prompt: 'hello', participant: remoteScheme, timestamp: startedAt },
					{ type: 'response', parts: [], participant: remoteScheme },
				],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue<boolean>('isComplete', false),
				interruptActiveResponseCallback: async () => true,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const response = ref.object.getRequests()[0].response;
			assert.deepStrictEqual({
				running: response?.isIncomplete.get(),
				startedAt: response?.confirmationAdjustedTimestamp.get(),
			}, {
				running: true,
				startedAt,
			});
		});

		test('keeps the working time of a restored remote turn unknown unless its history records when it ended', async () => {
			const timestamp = Date.now() - 24 * 60 * 60 * 1000;
			const response = (completedAt: number | undefined, isCanceled: boolean): IChatSessionHistoryItem => ({ type: 'response', parts: [], participant: remoteScheme, completedAt, ...(isCanceled ? { isCanceled } : {}) });
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', prompt: 'completed', participant: remoteScheme, timestamp },
					response(timestamp + 3_000, false),
					{ type: 'request', prompt: 'completed without time', participant: remoteScheme, timestamp: timestamp + 4_000 },
					response(undefined, false),
					{ type: 'request', prompt: 'cancelled without time', participant: remoteScheme, timestamp: timestamp + 8_000 },
					response(undefined, true),
				],
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const exported = ref.object.toJSON().requests;
			const log = new ChatSessionOperationLog();
			const stored = log.read(log.createInitial(ref.object)).requests;
			assert.deepStrictEqual(ref.object.getRequests().map((request, index) => ({
				prompt: request.message.text,
				elapsedMs: request.response?.elapsedMs,
				exported: exported[index].elapsedMs,
				stored: stored[index].elapsedMs,
			})), [
				{ prompt: 'completed', elapsedMs: 3_000, exported: 3_000, stored: 3_000 },
				{ prompt: 'completed without time', elapsedMs: undefined, exported: undefined, stored: undefined },
				{ prompt: 'cancelled without time', elapsedMs: undefined, exported: undefined, stored: undefined },
			]);
		});

		test('restores cancelled remote turns as cancelled at their recorded time', async () => {
			const timestamp = 1_752_012_321_000;
			const response = (completedAt: number | undefined, isCanceled: boolean): IChatSessionHistoryItem => ({ type: 'response', parts: [], participant: remoteScheme, completedAt, ...(isCanceled ? { isCanceled } : {}) });
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', prompt: 'cancelled', participant: remoteScheme, timestamp },
					response(timestamp + 1_000, true),
					{ type: 'request', prompt: 'completed', participant: remoteScheme, timestamp: timestamp + 2_000 },
					response(timestamp + 3_000, false),
					{ type: 'request', prompt: 'cancelled without time', participant: remoteScheme, timestamp: timestamp + 4_000 },
					response(undefined, true),
				],
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual(ref.object.getRequests().map(request => ({
				prompt: request.message.text,
				canceled: request.response?.isCanceled,
				completionTimestamp: request.response?.completionTimestamp,
			})), [
				{ prompt: 'cancelled', canceled: true, completionTimestamp: timestamp + 1_000 },
				{ prompt: 'completed', canceled: false, completionTimestamp: timestamp + 3_000 },
				{ prompt: 'cancelled without time', canceled: true, completionTimestamp: undefined },
			]);
		});

		test('restores a streamed session\'s last turn as cancelled when its history records that', async () => {
			const completedAt = 1_752_012_324_000;
			const { resource } = setupRemoteProvider({
				history: [
					{ type: 'request', prompt: 'hello', participant: remoteScheme, timestamp: completedAt - 1_000 },
					{ type: 'response', parts: [], participant: remoteScheme, completedAt, isCanceled: true },
				],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue<boolean>('isComplete', true),
				interruptActiveResponseCallback: async () => true,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const response = ref.object.getRequests()[0].response;
			assert.deepStrictEqual({ canceled: response?.isCanceled, completionTimestamp: response?.completionTimestamp }, { canceled: true, completionTimestamp: completedAt });
		});

		test('a cold restore waits for the transferred draft\'s model and configuration, not the history\'s last model', async () => {
			const draftModelId = 'agent-host-copilotcli:gpt-5.3-codex';
			const configuration = { thinkingLevel: 'high', contextSize: 200_000 };
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme, modelId: 'agent-host-copilotcli:claude-opus-5.5' }],
				// The live catalog is not loaded, so the draft arrives without its model's metadata.
				transferredState: { editingSession: undefined, inputState: { attachments: [], contrib: {}, inputText: '', mode: { id: 'agent', kind: ChatModeKind.Agent }, selectedModel: undefined, selections: [] }, selectedModelId: draftModelId, selectedModelConfiguration: configuration },
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				intended: ref.object.inputModel.intendedModel,
				selected: ref.object.inputModel.state.get()?.selectedModel?.identifier,
			}, {
				intended: { modelId: draftModelId, reason: ModelSelectionReason.SessionRestore, configuration },
				selected: undefined,
			});
		});

		const providerConfiguration = { thinkingLevel: 'high' };
		for (const [description, draftModelId, expectedId, expectedConfiguration] of [
			['retains the provider model while the catalog is cold', undefined, 'provider-model', providerConfiguration],
			['keeps the provider settings for the same model', 'provider-model', 'provider-model', providerConfiguration],
			['does not apply the provider settings to a different model', 'draft-model', 'draft-model', undefined],
		] as const) {
			test(`a committed draft ${description}`, async () => {
				const { resource, provided } = setupRemoteProvider({
					transferredState: { editingSession: undefined, inputState: undefined, selectedModelId: 'provider-model', selectedModelConfiguration: providerConfiguration },
				});
				const service = createChatService();
				const draft = startSessionModel(service).object;
				draft.inputModel.setState({
					inputText: 'unsent follow-up',
					selectedModel: draftModelId ? { identifier: draftModelId, metadata: upcastPartial<ILanguageModelChatMetadata>({ id: draftModelId }) } : undefined,
				});
				service.setSessionCommitState(provided, { editingSession: undefined, inputState: draft.inputModel.toJSON() });

				const model = await getOrRestoreModel(service, resource);
				assert.deepStrictEqual({
					text: model?.inputModel.state.get()?.inputText,
					selected: model?.inputModel.state.get()?.selectedModel?.identifier,
					configuration: model?.inputModel.state.get()?.modelConfiguration,
					intended: model?.inputModel.intendedModel?.modelId,
					intendedConfiguration: model?.inputModel.intendedModel?.configuration,
				}, {
					text: 'unsent follow-up',
					selected: draftModelId,
					configuration: draftModelId ? expectedConfiguration : undefined,
					intended: expectedId,
					intendedConfiguration: expectedConfiguration,
				});
			});
		}

		test('stamps the display time when a streamed remote turn finishes while watched', async () => {
			const before = Date.now();
			const isCompleteObs = observableValue<boolean>('isComplete', false);
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme }],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs,
				interruptActiveResponseCallback: async () => true,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const whileStreaming = ref.object.getRequests()[0].response?.completionTimestamp;
			isCompleteObs.set(true, undefined);
			const afterCompleting = ref.object.getRequests()[0].response?.completionTimestamp;

			assert.deepStrictEqual({
				whileStreaming,
				stampedOnCompletion: afterCompleting !== undefined && afterCompleting >= before && afterCompleting <= Date.now(),
			}, {
				whileStreaming: undefined,
				stampedOnCompletion: true,
			});
		});

		test('keeps display time unknown when a streamed remote session loads already complete', async () => {
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme }],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue<boolean>('isComplete', true),
				interruptActiveResponseCallback: async () => true,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const response = ref.object.getRequests()[0].response;
			assert.deepStrictEqual({
				isComplete: response?.isComplete,
				completionTimestamp: response?.completionTimestamp,
			}, {
				isComplete: true,
				completionTimestamp: undefined,
			});
		});

		test('keeps display time unknown when remote session history predates timestamps', async () => {
			const before = Date.now();
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme }],
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const request = ref.object.getRequests()[0];
			assert.deepStrictEqual({
				hasCurrentRecencyFallback: request.timestamp >= before && request.timestamp <= Date.now(),
				requestTimestamp: request.requestTimestamp,
				completionTimestamp: request.response?.completionTimestamp,
			}, {
				hasCurrentRecencyFallback: true,
				requestTimestamp: undefined,
				completionTimestamp: undefined,
			});
		});

		test('normalizes legacy remote timestamp sentinels to unknown', async () => {
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme, timestamp: -1 }],
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			assert.deepStrictEqual({
				requestTimestamp: ref.object.getRequests()[0].requestTimestamp,
				serializedTimestamp: ref.object.toJSON().requests[0].timestamp,
			}, {
				requestTimestamp: undefined,
				serializedTimestamp: undefined,
			});
		});

		test('preserves model configuration through history, live requests and persistence', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const modelId = 'agent-host-copilot:claude-opus-4.8';
			const modelConfiguration = { reasoningEffort: 'xhigh', contextSize: 200_000 };
			const { resource } = setupRemoteProvider({
				history: [
					{ id: 'legacy', type: 'request', prompt: 'legacy', participant: remoteScheme, modelId },
					{ id: 'history', type: 'request', prompt: 'history', participant: remoteScheme, modelId, modelConfiguration },
				],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({ id: 'live', prompt: 'live', modelId, modelConfiguration });

			const operationLog = new ChatSessionOperationLog();
			const restoredModels = [ref.object.toJSON(), operationLog.read(operationLog.createInitial(ref.object))].map(value =>
				testDisposables.add(instantiationService.createInstance(ChatModel, { value, serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }))
			);
			const expected = [
				{ modelId, modelConfiguration: undefined },
				{ modelId, modelConfiguration },
				{ modelId, modelConfiguration },
			];
			assert.deepStrictEqual([ref.object, ...restoredModels].map(model => {
				const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
				return viewModel.getItems().filter(isRequestVM).map(request => ({ modelId: request.modelId, modelConfiguration: request.modelConfiguration }));
			}), [expected, expected, expected]);
		});

		test('preserves explicit Agent Merge identity in history and live server requests', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const { resource } = setupRemoteProvider({
				history: [
					{ id: 'user', type: 'request', prompt: 'user request', participant: remoteScheme },
					{ id: 'history', type: 'request', prompt: 'merge history', participant: remoteScheme, isSystemInitiated: true, requestSource: 'agentMerge' },
				],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});
			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({ id: 'live', prompt: 'merge live', isSystemInitiated: true, requestSource: 'agentMerge' });

			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, ref.object, undefined));
			assert.deepStrictEqual({
				requests: ref.object.getRequests().map(request => ({ id: request.id, requestSource: request.requestSource })),
				viewModels: viewModel.getItems().filter(isRequestVM).map(request => ({ id: request.id, requestSource: request.requestSource })),
				serialized: ref.object.toJSON().requests.map(request => ({ id: request.requestId, requestSource: request.requestSource })),
			}, {
				requests: [{ id: 'user', requestSource: undefined }, { id: 'history', requestSource: 'agentMerge' }, { id: 'live', requestSource: 'agentMerge' }],
				viewModels: [{ id: 'user', requestSource: undefined }, { id: 'history', requestSource: 'agentMerge' }, { id: 'live', requestSource: 'agentMerge' }],
				serialized: [{ id: 'user', requestSource: undefined }, { id: 'history', requestSource: 'agentMerge' }, { id: 'live', requestSource: 'agentMerge' }],
			});
		});

		test('preserves artifact action snapshots in history and live server requests', async () => {
			const presentation = createTestArtifactRequestPresentation();
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const { resource } = setupRemoteProvider({
				history: [{ id: 'history', type: 'request', prompt: 'Original instructions', participant: remoteScheme, isSystemInitiated: true, requestSource: 'artifactIntegration', artifactRequest: presentation }],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});
			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({ id: 'live', prompt: 'New instructions', isSystemInitiated: true, requestSource: 'artifactIntegration', artifactRequest: presentation });
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, ref.object, undefined));
			assert.deepStrictEqual({
				requests: ref.object.getRequests().map(request => request.artifactRequest),
				viewModels: viewModel.getItems().filter(isRequestVM).map(request => request.artifactRequest),
				serialized: ref.object.toJSON().requests.map(request => request.artifactRequest),
				prompts: ref.object.getRequests().map(request => request.message.text),
			}, {
				requests: [presentation, presentation], viewModels: [presentation, presentation], serialized: [presentation, presentation],
				prompts: ['Original instructions', 'New instructions'],
			});
		});

		test('backfills legacy Agent Merge history but not live requests or user prompts', async () => {
			const prompt = '<agent_merge_state>\nAuthorized actions this run: fix failed required CI checks\n</agent_merge_state>';
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const { resource } = setupRemoteProvider({
				history: [
					{ id: 'user', type: 'request', prompt, participant: remoteScheme },
					{ id: 'labelled', type: 'request', prompt, participant: remoteScheme, isSystemInitiated: true, systemInitiatedLabel: 'Terminal needs input' },
					{ id: 'legacy', type: 'request', prompt, participant: remoteScheme, isSystemInitiated: true },
				],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue<boolean>('isComplete', false),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});
			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({ id: 'live', prompt, isSystemInitiated: true });

			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, ref.object, undefined));
			const expected = [
				{ id: 'user', requestSource: undefined },
				{ id: 'labelled', requestSource: undefined },
				{ id: 'legacy', requestSource: 'agentMerge' },
				{ id: 'live', requestSource: undefined },
			];
			assert.deepStrictEqual({
				requests: ref.object.getRequests().map(request => ({ id: request.id, requestSource: request.requestSource })),
				viewModels: viewModel.getItems().filter(isRequestVM).map(request => ({ id: request.id, requestSource: request.requestSource })),
				serialized: ref.object.toJSON().requests.map(request => ({ id: request.requestId, requestSource: request.requestSource })),
			}, {
				requests: expected,
				viewModels: expected,
				serialized: expected,
			});
		});

		test('a live server-initiated request removes the earlier request it replaces', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const { resource } = setupRemoteProvider({
				history: [
					{ id: 'user', type: 'request', prompt: 'hello', participant: remoteScheme },
					{ id: 'notice-1', type: 'request', prompt: 'first notice', participant: remoteScheme, isSystemInitiated: true },
				],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue<boolean>('isComplete', true),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});
			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			// Billing reported only as a session aggregate is kept when a notice without usage is replaced.
			ref.object.setSessionCost({ credits: 2, status: 'complete' });
			onDidStartServerRequest.fire({ id: 'notice-2', prompt: 'merged notice', isSystemInitiated: true, replacesRequestId: 'notice-1' });
			onDidStartServerRequest.fire({ id: 'notice-3', prompt: 'merged again', isSystemInitiated: true, replacesRequestId: 'notice-2' });
			onDidStartServerRequest.fire({ id: 'notice-4', prompt: 'unknown replacement', isSystemInitiated: true, replacesRequestId: 'missing' });

			assert.deepStrictEqual({
				requests: ref.object.getRequests().map(request => request.id),
				sessionCost: ref.object.sessionCostInfo,
			}, {
				requests: ['user', 'notice-3', 'notice-4'],
				sessionCost: { credits: 2, status: 'complete' },
			});
		});

		test('uses the Agent Host timestamp for live server-initiated requests', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const timestamp = 1_752_012_321_000;
			const { resource } = setupRemoteProvider({
				progressObs: observableValue<IChatProgress[]>('progress', []),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({ id: 'turn-1', prompt: 'server request', timestamp });

			assert.deepStrictEqual({
				message: ref.object.lastRequest?.message.text,
				timestamp: ref.object.lastRequest?.timestamp,
				responseStartedAt: ref.object.lastRequest?.response?.confirmationAdjustedTimestamp.get(),
			}, {
				message: 'server request',
				timestamp,
				responseStartedAt: timestamp,
			});
		});

		test('adopts the Agent Host turn id for live server-initiated requests', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const { resource } = setupRemoteProvider({
				history: [{ id: 'turn-1', type: 'request', prompt: 'hello', participant: remoteScheme }],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({ id: 'turn-2', prompt: 'server request' });

			assert.deepStrictEqual(ref.object.getRequests().map(r => ({ id: r.id, message: r.message.text })), [
				{ id: 'turn-1', message: 'hello' },
				{ id: 'turn-2', message: 'server request' },
			]);
		});

		test('hides a live workspace-continuation request while keeping its response boundary and provider output', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const { resource } = setupRemoteProvider({
				history: [],
				progressObs,
				isCompleteObs: observableValue<boolean>('complete', false),
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			onDidStartServerRequest.fire({
				id: 'workspace-continuation',
				prompt: '<!-- vscode-request-hidden-from-transcript -->\nContinue in the requested workspace.',
				isSystemInitiated: true,
				isRequestHidden: true,
			});
			progressObs.set([{
				kind: 'systemNotification',
				content: new MarkdownString('Now working in vscode'),
				presentation: 'workspaceTransition',
				workspaceName: 'vscode',
				accessibilityLabel: 'Workspace changed. This session is now working directly in vscode.',
			}, {
				kind: 'markdownContent',
				content: new MarkdownString('Provider continued work'),
			}], undefined);

			const request = ref.object.getRequests()[0];
			const viewModel = testDisposables.add(instantiationService.createInstance(ChatViewModel, ref.object, undefined));
			assert.deepStrictEqual({
				requestHidden: request.isRequestHiddenFromTranscript,
				responseHidden: request.response?.isHiddenFromTranscript,
				visibleItems: viewModel.getItems().map(item => isResponseVM(item) ? 'response' : 'request'),
				responseParts: request.response?.response.value.map(part => part.kind),
			}, {
				requestHidden: true,
				responseHidden: false,
				visibleItems: ['response'],
				responseParts: ['systemNotification', 'markdownContent'],
			});
		});

		test('remote resume reopens the existing request without duplicating it', async () => {
			const onDidStartServerRequest = testDisposables.add(new Emitter<IChatSessionServerRequest>());
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const isCompleteObs = observableValue<boolean>('complete', true);
			const { resource } = setupRemoteProvider({
				history: [
					{ id: 'turn-1', type: 'request', prompt: 'hello', participant: remoteScheme },
					{ type: 'response', parts: [{ kind: 'markdownContent', content: new MarkdownString('partial') }], participant: remoteScheme, errorDetails: { message: 'failed' } },
				],
				progressObs,
				isCompleteObs,
				interruptActiveResponseCallback: async () => true,
				onDidStartServerRequest: onDidStartServerRequest.event,
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			transaction(tx => {
				isCompleteObs.set(false, tx);
				onDidStartServerRequest.fire({ id: 'turn-1', prompt: 'hello', resume: true });
			});

			const request = ref.object.getRequests()[0];
			assert.deepStrictEqual({
				requestCount: ref.object.getRequests().length,
				id: request.id,
				state: request.response?.state,
				errorDetails: request.response?.result?.errorDetails,
				content: request.response?.response.value,
			}, {
				requestCount: 1,
				id: 'turn-1',
				state: ResponseModelState.Pending,
				errorDetails: undefined,
				content: [],
			});

			progressObs.set([{ kind: 'markdownContent', content: new MarkdownString('continued') }], undefined);
			isCompleteObs.set(true, undefined);

			assert.deepStrictEqual(request.response?.response.value.map(part => part.kind === 'markdownContent' ? part.content.value : part.kind), ['continued']);
		});

		test('already-complete session at load time: no initial pending request, response is completed via autorun', async () => {
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const isCompleteObs = observableValue<boolean>('isComplete', true);
			let interruptCalls = 0;
			const { resource } = setupRemoteProvider({
				progressObs,
				isCompleteObs,
				interruptActiveResponseCallback: async () => { interruptCalls++; return true; },
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const model = ref.object as ChatModel;
			const lastRequest = model.lastRequest!;
			assert.strictEqual(lastRequest.response?.isComplete, true, 'Response should be completed through the isComplete autorun');

			// No pending request should exist — cancelling is a noop and must not call the interrupt callback.
			await testService.cancelCurrentRequestForSession(resource, 'test');
			assert.strictEqual(interruptCalls, 0, 'Interrupt callback should not be invoked when there is no pending request');
		});

		test('active session at load time: cancelCurrentRequestForSession invokes the interrupt callback', async () => {
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const isCompleteObs = observableValue<boolean>('isComplete', false);
			let interruptCalls = 0;
			const { resource } = setupRemoteProvider({
				progressObs,
				isCompleteObs,
				interruptActiveResponseCallback: async () => { interruptCalls++; return true; },
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const model = ref.object as ChatModel;
			assert.strictEqual(model.lastRequest?.response?.isComplete, false, 'Response must stay open while session is active');

			await testService.cancelCurrentRequestForSession(resource, 'test');
			assert.strictEqual(interruptCalls, 1, 'Interrupt callback should be invoked once');
		});

		test('correlates Stop with the owning host session and pending request, without counting a no-op Stop', async () => {
			const events: { name: string; data: Record<string, unknown> | undefined }[] = [];
			instantiationService.stub(ITelemetryService, {
				publicLog2: (name, data) => events.push({ name, data }),
			});
			instantiationService.stub(IAgentHostConnectionsService, {
				resolveSessionResourceIdentity: () => ({ connectionAuthority: 'private-host', backendSession: URI.parse('copilotcli:/owner-session') }),
			});
			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', id: 'turn-1', prompt: 'hello', participant: remoteScheme }],
				progressObs: observableValue<IChatProgress[]>('progress', []),
				isCompleteObs: observableValue('isComplete', false),
				interruptActiveResponseCallback: async () => true,
			});
			const service = createChatService();
			const ref = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);
			await service.cancelCurrentRequestForSession(resource, 'cancelAction');
			await service.cancelCurrentRequestForSession(resource, 'cancelAction');
			assert.deepStrictEqual(events.filter(event => event.name === 'chat.pendingRequestChange'), [{
				name: 'chat.pendingRequestChange',
				data: { action: 'add', source: 'remoteSession', chatSessionId: resource.path.slice(1), agentSessionId: 'owner-session' },
			}, {
				name: 'chat.pendingRequestChange',
				data: { action: 'remove', source: 'cancelAction', requestId: 'turn-1', chatSessionId: resource.path.slice(1), agentSessionId: 'owner-session' },
			}]);
			assert.strictEqual(events.filter(event => event.name === 'chat.stopCancellationNoop').length, 1);
		});

		test('transition of isCompleteObs to true clears pending request and completes response', async () => {
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const isCompleteObs = observableValue<boolean>('isComplete', false);
			let interruptCalls = 0;
			const { resource } = setupRemoteProvider({
				progressObs,
				isCompleteObs,
				interruptActiveResponseCallback: async () => { interruptCalls++; return true; },
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const model = ref.object as ChatModel;
			const lastRequest = model.lastRequest!;
			assert.strictEqual(lastRequest.response?.isComplete, false);

			// Simulate server finishing the turn.
			isCompleteObs.set(true, undefined);

			assert.strictEqual(lastRequest.response?.isComplete, true, 'Response should complete when isCompleteObs transitions to true');

			// Pending request entry should now be gone — cancel must be a noop.
			await testService.cancelCurrentRequestForSession(resource, 'test');
			assert.strictEqual(interruptCalls, 0, 'Interrupt should not fire after the turn has completed');
		});

		test('interrupt callback returning false installs a fresh pending request so cancel can be retried', async () => {
			const progressObs = observableValue<IChatProgress[]>('progress', []);
			const isCompleteObs = observableValue<boolean>('isComplete', false);
			const interruptResults = [false, true];
			const interruptInvocations: number[] = [];
			const { resource } = setupRemoteProvider({
				progressObs,
				isCompleteObs,
				interruptActiveResponseCallback: async () => {
					const index = interruptInvocations.length;
					interruptInvocations.push(index);
					return interruptResults[index] ?? true;
				},
			});

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			// First cancel: user rejects the interruption, so a new pending request is wired up.
			await testService.cancelCurrentRequestForSession(resource, 'test-first');

			// Second cancel: should find the freshly-installed pending request and fire the callback again.
			await testService.cancelCurrentRequestForSession(resource, 'test-second');

			assert.strictEqual(interruptInvocations.length, 2, 'Interrupt callback should be invoked on both cancel attempts');
		});

		test('non-streaming session with isCompleteObs=true at load: response completes synchronously', async () => {
			const isCompleteObs = observableValue<boolean>('isComplete', true);
			// Deliberately no progressObs / interruptActiveResponseCallback — falls through to the non-streaming branch.
			const { resource } = setupRemoteProvider({ isCompleteObs });

			const testService = createChatService();
			const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref);
			testDisposables.add(ref);

			const model = ref.object as ChatModel;
			assert.strictEqual(model.lastRequest?.response?.isComplete, true, 'Non-streaming session should complete response at load time');
		});

		test('draft input is restored after disposing and reloading a remote session', async () => {
			const { resource } = setupRemoteProvider({ history: [] });

			const testService = createChatService();

			// Load the session and seed an unsent draft on its inputModel.
			const ref1 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref1, 'Should load remote session');
			const model1 = ref1.object as ChatModel;
			model1.inputModel.setState({
				inputText: 'unsent draft',
				selections: [{ selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 12 }],
			});

			// Release the only reference -> willDisposeModel runs and persists metadata.
			ref1.dispose();
			await testService.waitForModelDisposals();

			// Reload the same session. The draft must be restored from metadata.
			const ref2 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref2, 'Should re-load remote session');
			testDisposables.add(ref2);
			const model2 = ref2.object as ChatModel;
			const restored = model2.inputModel.state.get();
			assert.strictEqual(restored?.inputText, 'unsent draft', 'Input text should be restored');
		});

		test('cleared draft input stays cleared when a remote session is released before its first request', async () => {
			const { resource } = setupRemoteProvider({ history: [] });
			const testService = createChatService();
			const acquire = async () => {
				const ref = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
				assert.ok(ref);
				return testDisposables.add(ref);
			};
			const saved = await acquire();
			saved.object.inputModel.setState({
				inputText: 'Start this task',
				attachments: [{ kind: 'file', id: 'context', name: 'context.ts', value: URI.file('/workspace/context.ts') }],
			});
			saved.dispose();
			await testService.waitForModelDisposals();

			const composing = await acquire();
			composing.object.inputModel.setState({ inputText: '', attachments: [], selections: [] });
			composing.dispose();
			await testService.waitForModelDisposals();

			const reopened = await acquire();
			const state = reopened.object.inputModel.state.get();
			assert.deepStrictEqual({
				inputText: state?.inputText,
				attachments: state?.attachments,
				requests: reopened.object.getRequests().length,
			}, { inputText: '', attachments: [], requests: 0 });
		});

		test('restored draft uses the session history model, not the persisted (stale) one', async () => {
			const historyModelId = 'history-model';
			const historyMetadata: ILanguageModelChatMetadata = {
				id: historyModelId, name: 'History Model', vendor: 'copilot', version: '1.0', family: 'history',
				extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024,
				isDefaultForLocation: { [ChatAgentLocation.Chat]: true }
			};
			// Resolve only the model the session actually used in its history.
			instantiationService.stub(ILanguageModelsService, new class extends NullLanguageModelsService {
				override lookupLanguageModel(id: string): ILanguageModelChatMetadata | undefined {
					return id === historyModelId ? historyMetadata : undefined;
				}
			});

			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme, modelId: historyModelId }]
			});

			const testService = createChatService();

			// Load, then seed an unsent draft AND a stale model selection that must NOT survive reload.
			const ref1 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref1, 'Should load remote session');
			(ref1.object as ChatModel).inputModel.setState({
				inputText: 'unsent draft',
				selectedModel: { identifier: 'stale-model', metadata: { ...historyMetadata, id: 'stale-model', name: 'Stale Model' } },
			});

			ref1.dispose();
			await testService.waitForModelDisposals();

			const ref2 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref2, 'Should re-load remote session');
			testDisposables.add(ref2);
			const restored = (ref2.object as ChatModel).inputModel.state.get();
			assert.deepStrictEqual(
				{ inputText: restored?.inputText, selectedModel: restored?.selectedModel?.identifier },
				{ inputText: 'unsent draft', selectedModel: historyModelId },
				'Draft text is restored and the model comes from session history, not the stale persisted selection'
			);
		});

		test('restored draft keeps the history model while the live catalog is cold', async () => {
			const historyModelId = 'agent-host-copilotcli:gpt-5.6-sol';
			const historyMetadata: ILanguageModelChatMetadata = {
				id: historyModelId, name: 'GPT-5.6 Sol', vendor: 'agent-host-copilotcli', version: '1.0', family: 'gpt-5.6-sol',
				extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024,
				isDefaultForLocation: {}, targetChatSessionType: remoteScheme,
			};
			let catalogLoaded = true;
			instantiationService.stub(ILanguageModelsService, new class extends NullLanguageModelsService {
				override lookupLanguageModel(id: string): ILanguageModelChatMetadata | undefined {
					return catalogLoaded && id === historyModelId ? historyMetadata : undefined;
				}
			});

			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme, modelId: historyModelId }]
			});
			const testService = createChatService();
			const ref1 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref1, 'Should load remote session');
			(ref1.object as ChatModel).inputModel.setState({
				inputText: 'unsent draft',
				selectedModel: { identifier: historyModelId, metadata: historyMetadata },
			});
			ref1.dispose();
			await testService.waitForModelDisposals();

			catalogLoaded = false;
			const ref2 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref2, 'Should re-load remote session');
			testDisposables.add(ref2);
			const restored = (ref2.object as ChatModel).inputModel.state.get();

			assert.deepStrictEqual({
				inputText: restored?.inputText,
				selectedModel: restored?.selectedModel?.identifier,
				target: restored?.selectedModel?.metadata.targetChatSessionType,
			}, {
				inputText: 'unsent draft',
				selectedModel: historyModelId,
				target: remoteScheme,
			});
		});

		test('restored draft preserves the model configuration (effort/context) of the history model', async () => {
			const historyModelId = 'history-model';
			const historyMetadata: ILanguageModelChatMetadata = {
				id: historyModelId, name: 'History Model', vendor: 'copilot', version: '1.0', family: 'history',
				extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024,
				isDefaultForLocation: { [ChatAgentLocation.Chat]: true }
			};
			instantiationService.stub(ILanguageModelsService, new class extends NullLanguageModelsService {
				override lookupLanguageModel(id: string): ILanguageModelChatMetadata | undefined {
					return id === historyModelId ? historyMetadata : undefined;
				}
			});

			const { resource } = setupRemoteProvider({
				history: [{ type: 'request', prompt: 'hello', participant: remoteScheme, modelId: historyModelId }]
			});

			const testService = createChatService();

			// Load, then seed an unsent draft together with the per-model configuration the
			// user picked (e.g. high thinking effort + 1M context window) for that same model.
			const modelConfiguration = { thinkingEffort: 'high', contextSize: 1_000_000 };
			const ref1 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref1, 'Should load remote session');
			(ref1.object as ChatModel).inputModel.setState({
				inputText: 'unsent draft',
				selectedModel: { identifier: historyModelId, metadata: historyMetadata },
				modelConfiguration,
			});

			ref1.dispose();
			await testService.waitForModelDisposals();

			const ref2 = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
			assert.ok(ref2, 'Should re-load remote session');
			testDisposables.add(ref2);
			const restored = (ref2.object as ChatModel).inputModel.state.get();
			assert.deepStrictEqual(
				{ selectedModel: restored?.selectedModel?.identifier, modelConfiguration: restored?.modelConfiguration },
				{ selectedModel: historyModelId, modelConfiguration },
				'Model and its configuration (effort + context window) are restored from the persisted draft for the history model'
			);
		});
	});

	test('onWillSaveState persists session index synchronously so it survives reload', async () => {
		const testService = createChatService();
		const storageService = instantiationService.get(IStorageService) as TestStorageService;

		// Create a session with a request so it qualifies for persistence
		const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const model = ref.object as ChatModel;
		model.addRequest({ parts: [], text: 'hello world' }, { variables: [] }, 0);

		// Simulate what the storage service does before shutdown:
		// fire onWillSaveState synchronously, then flush.
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		// Create a second ChatService from the same storage (simulating
		// window reload). The session must be discoverable in history
		// IMMEDIATELY — no async work from the first service needs to
		// have completed.
		const testService2 = createChatService();
		const historyItems = await testService2.getHistorySessionItems();
		assert.ok(
			historyItems.some(item => item.sessionResource.toString() === model.sessionResource.toString()),
			`Session ${model.sessionResource} should appear in history after onWillSaveState. Got: ${historyItems.map(i => i.sessionResource.toString()).join(', ')}`
		);

		// Clean up
		ref.dispose();
	});

	test('session storage does not wait for editing diff stats', async () => {
		const fileService = createInMemoryFileService(testDisposables, Schemas.file);
		instantiationService.stub(IFileService, fileService);
		const pendingDiff = new DeferredPromise<void>();
		const modifiedUri = URI.file('/workspace/file.ts');
		editingSessionEntries.set([new class extends mock<IModifiedFileEntry>() {
			override readonly state = constObservable(ModifiedFileEntryState.Modified);
			override readonly originalURI = modifiedUri;
			override readonly modifiedURI = modifiedUri;
			override readonly linesAdded = constObservable(1);
			override readonly linesRemoved = constObservable(0);

			override async getDiffInfo() {
				await pendingDiff.p;
				return nullDocumentDiff;
			}
		}()], undefined);

		const testService = createChatService();
		const storageService = instantiationService.get(IStorageService) as TestStorageService;
		const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const model = ref.object as ChatModel;
		model.addRequest({ parts: [], text: 'hello world' }, { variables: [] }, 0);

		storageService.testEmitWillSaveState(WillSaveStateReason.NONE);

		try {
			const persisted = await raceTimeout((async () => {
				await testService.getHistorySessionItems();
				model.addRequest({ parts: [], text: 'second message' }, { variables: [] }, 0);
				storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
				await testService.getHistorySessionItems();

				const sessionId = LocalChatSessionUri.parseLocalSessionId(model.sessionResource);
				assert.ok(sessionId);
				const sessionLog = await fileService.readFile(URI.joinPath(testService.getChatStorageFolder(), `${sessionId}.jsonl`));
				const session = new ChatSessionOperationLog().read(sessionLog.value);
				const rawIndex = storageService.get('chat.ChatSessionStore.index', StorageScope.WORKSPACE);
				assert.ok(rawIndex);
				const index = JSON.parse(rawIndex) as { entries: IChatSessionIndex };
				return {
					requests: session.requests.map(request => typeof request.message === 'string' ? request.message : request.message.text),
					isEmpty: index.entries[sessionId].isEmpty,
					diffSettled: pendingDiff.isSettled,
				};
			})(), 1_000);

			assert.deepStrictEqual(persisted, {
				requests: ['hello world', 'second message'],
				isEmpty: false,
				diffSettled: false,
			});
		} finally {
			pendingDiff.complete();
			ref.dispose();
		}
	});

	test('session storage preserves edit stats while the editing session initializes', async () => {
		const modifiedUri = URI.file('/workspace/file.ts');
		editingSessionEntries.set([new class extends mock<IModifiedFileEntry>() {
			override readonly state = constObservable(ModifiedFileEntryState.Modified);
			override readonly originalURI = modifiedUri;
			override readonly modifiedURI = modifiedUri;
			override readonly linesAdded = constObservable(3);
			override readonly linesRemoved = constObservable(1);
		}()], undefined);

		const testService = createChatService();
		const storageService = instantiationService.get(IStorageService) as TestStorageService;
		const ref = testService.startNewLocalSession(ChatAgentLocation.Chat);
		const model = ref.object as ChatModel;
		model.addRequest({ parts: [], text: 'hello world' }, { variables: [] }, 0);
		const sessionId = LocalChatSessionUri.parseLocalSessionId(model.sessionResource);
		assert.ok(sessionId);
		const getStoredStats = () => {
			const rawIndex = storageService.get('chat.ChatSessionStore.index', StorageScope.WORKSPACE);
			assert.ok(rawIndex);
			const index = JSON.parse(rawIndex) as { entries: IChatSessionIndex };
			return index.entries[sessionId].stats;
		};

		try {
			storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
			await testService.getHistorySessionItems();
			const initialStats = getStoredStats();

			editingSessionState.set(ChatEditingSessionState.Initial, undefined);
			editingSessionEntries.set([], undefined);
			storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
			await testService.getHistorySessionItems();
			const initializingStats = getStoredStats();

			editingSessionState.set(ChatEditingSessionState.Idle, undefined);
			storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
			await testService.getHistorySessionItems();
			const settledStats = getStoredStats();

			assert.deepStrictEqual({
				initialStats,
				initializingStats,
				settledStats,
			}, {
				initialStats: { fileCount: 1, added: 3, removed: 1 },
				initializingStats: { fileCount: 1, added: 3, removed: 1 },
				settledStats: undefined,
			});
		} finally {
			ref.dispose();
		}
	});

	test('moving an autosaved empty session with a handoff reference preserves its transcript after restart', async () => {
		const fileService = createInMemoryFileService(testDisposables, Schemas.file);
		instantiationService.stub(IFileService, fileService);
		const testService = createChatService();
		instantiationService.stub(IChatService, testService);
		const sidebarRef = startSessionModel(testService);
		const resource = sidebarRef.object.sessionResource;
		const storageService = instantiationService.get(IStorageService) as TestStorageService;
		storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
		await testService.getHistorySessionItems();

		const handoffRef = testService.acquireExistingSession(resource, 'test#move');
		assert.ok(handoffRef);
		testDisposables.add(handoffRef);
		sidebarRef.dispose();
		await testService.waitForModelDisposals();
		const editorRef = await testService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(editorRef);
		testDisposables.add(editorRef);
		handoffRef.dispose();

		const response = await testService.sendRequest(resource, 'message in detached window');
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		editorRef.dispose();
		await testService.waitForModelDisposals();

		const restartedService = createChatService();
		instantiationService.stub(IChatService, restartedService);
		const history = await restartedService.getHistorySessionItems();
		const restoredModel = await getOrRestoreModel(restartedService, resource);
		const localSessionId = LocalChatSessionUri.parseLocalSessionId(resource);
		const log = await fileService.readFile(URI.joinPath(testService.getChatStorageFolder(), `${localSessionId}.jsonl`));
		const firstLogEntry = JSON.parse(log.value.toString().split('\n')[0]) as { kind: number };
		assert.deepStrictEqual({
			firstLogEntryKind: firstLogEntry.kind,
			history: history.map(item => item.sessionResource),
			requests: restoredModel?.getRequests().map(request => request.message.text),
		}, {
			firstLogEntryKind: 0,
			history: [resource],
			requests: ['message in detached window'],
		});
	});

	test('removing external metadata prevents it from returning on model disposal', async () => {
		const scheme = 'metadata-provider';
		const sessionsService = new MockChatSessionsService();
		testDisposables.add(sessionsService.registerChatSessionContentProvider(scheme, {
			provideChatSessionContent: resource => Promise.resolve({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { } }),
		}));
		instantiationService.stub(IChatSessionsService, sessionsService);
		testDisposables.add(chatAgentService.registerAgent(scheme, { ...getAgentData(scheme), locations: [ChatAgentLocation.Chat], isDefault: true }));
		testDisposables.add(chatAgentService.registerAgentImplementation(scheme, { async invoke() { return {}; } }));
		const service = createChatService();
		const resource = URI.from({ scheme, path: '/deleted-chat' });
		const first = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(first);
		testDisposables.add(first);
		const firstResponse = await service.sendRequest(resource, 'hello', { agentId: scheme });
		ChatSendResult.assertSent(firstResponse);
		await firstResponse.data.responseCompletePromise;
		first.dispose();
		await service.waitForModelDisposals();
		assert.ok(await service.getMetadataForSession(resource));

		const second = await service.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None);
		assert.ok(second);
		testDisposables.add(second);
		const secondResponse = await service.sendRequest(resource, 'hello again', { agentId: scheme });
		ChatSendResult.assertSent(secondResponse);
		await secondResponse.data.responseCompletePromise;
		const model = second.object as ChatModel;
		const removal = service.removeExternalSessionMetadata(resource);
		second.dispose();
		await removal;
		await service.waitForModelDisposals();

		assert.deepStrictEqual({ deleted: model.isDeleted, metadata: await service.getMetadataForSession(resource) }, { deleted: true, metadata: undefined });
	});

	test('removing external metadata leaves local chat history intact', async () => {
		testDisposables.add(chatAgentService.registerAgentImplementation(chatAgentWithMarkdownId, chatAgentWithMarkdown));
		const service = createChatService();
		const ref = testDisposables.add(startSessionModel(service));
		const resource = ref.object.sessionResource;
		const response = await service.sendRequest(resource, `@${chatAgentWithMarkdownId} test request`);
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		await service.removeExternalSessionMetadata(resource);
		const deleted = (ref.object as ChatModel).isDeleted;
		ref.dispose();
		await service.waitForModelDisposals();
		const history = await service.getHistorySessionItems();

		assert.deepStrictEqual({ deleted, inHistory: history.some(item => item.sessionResource.toString() === resource.toString()) }, { deleted: false, inHistory: true });
	});

	test('removeHistoryEntry marks model as deleted and excludes from getLiveSessionItems', async () => {
		testDisposables.add(chatAgentService.registerAgentImplementation(chatAgentWithMarkdownId, chatAgentWithMarkdown));

		const testService = createChatService();

		// Create a session and send a message so it has requests
		const ref = testDisposables.add(startSessionModel(testService));
		const model = ref.object;
		const response = await testService.sendRequest(model.sessionResource, `@${chatAgentWithMarkdownId} test request`);
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;
		assert.strictEqual(model.getRequests().length, 1);

		// Verify the session appears in live session items
		const liveItemsBefore = await testService.getLiveSessionItems();
		assert.ok(
			liveItemsBefore.some(item => item.sessionResource.toString() === model.sessionResource.toString()),
			'Session should appear in getLiveSessionItems before deletion'
		);

		// Delete the session
		await testService.removeHistoryEntry(model.sessionResource);

		// Verify the session no longer appears in live session items
		const liveItemsAfter = await testService.getLiveSessionItems();
		assert.ok(
			!liveItemsAfter.some(item => item.sessionResource.toString() === model.sessionResource.toString()),
			'Session should NOT appear in getLiveSessionItems after deletion'
		);

		// Verify onDidDisposeSession was fired
		// (model is still alive because ref holds it, but it's marked deleted)
		assert.strictEqual((model as ChatModel).isDeleted, true);
	});

	test('removeHistoryEntry prevents re-saving on model disposal', async () => {
		testDisposables.add(chatAgentService.registerAgentImplementation(chatAgentWithMarkdownId, chatAgentWithMarkdown));

		const testService = createChatService();

		// Create a session with a request
		const ref = testDisposables.add(startSessionModel(testService));
		const model = ref.object;
		const response = await testService.sendRequest(model.sessionResource, `@${chatAgentWithMarkdownId} test request`);
		ChatSendResult.assertSent(response);
		await response.data.responseCompletePromise;

		// Delete the history entry
		await testService.removeHistoryEntry(model.sessionResource);

		// Release the model reference — this triggers willDisposeModel
		ref.dispose();
		await testService.waitForModelDisposals();

		// Verify the session does NOT reappear in history after disposal
		const testService2 = createChatService();
		const historyItems = await testService2.getHistorySessionItems();
		assert.ok(
			!historyItems.some(item => item.sessionResource.toString() === model.sessionResource.toString()),
			'Deleted session should NOT reappear in history after model disposal'
		);
	});
});

suite('backfillRestoredPickerState', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const AGENT = 'agent';
	const model = (identifier: string): ISerializableChatModelInputState['selectedModel'] => ({
		identifier,
		metadata: {
			id: identifier, name: identifier, vendor: 'copilot', version: '1.0', family: 'test',
			extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024,
			isDefaultForLocation: {}
		}
	});
	const state = (modeId: string, selectedModel: ISerializableChatModelInputState['selectedModel']): ISerializableChatModelInputState => ({
		attachments: [], mode: { id: modeId, kind: ChatModeKind.Agent }, selectedModel, inputText: '', selections: [], contrib: {}
	});

	test('does not backfill selectedModel from stored state when the chosen state has none', () => {
		const result = backfillRestoredPickerState(state(AGENT, undefined), state(AGENT, model('agent-host-claude:opus')), AGENT);
		assert.strictEqual(result?.selectedModel, undefined);
	});

	test('keeps the chosen model when present (never overrides it with the stored one)', () => {
		const result = backfillRestoredPickerState(state(AGENT, model('agent-host-claude:opus')), state(AGENT, model('agent-host-claude:haiku')), AGENT);
		assert.strictEqual(result?.selectedModel?.identifier, 'agent-host-claude:opus');
	});

	test('promotes a stored custom agent over the default Agent only, never over an explicit mode', () => {
		assert.strictEqual(backfillRestoredPickerState(state(AGENT, undefined), state('custom-uri', undefined), AGENT)?.mode.id, 'custom-uri', 'default Agent → stored custom agent');
		assert.strictEqual(backfillRestoredPickerState(state('other-uri', undefined), state('custom-uri', undefined), AGENT)?.mode.id, 'other-uri', 'explicit mode is not overridden');
		assert.strictEqual(backfillRestoredPickerState(state(AGENT, undefined), state(AGENT, undefined), AGENT)?.mode.id, AGENT, 'stored default Agent leaves chosen Agent');
	});

	test('returns the chosen state unchanged when there is no stored state', () => {
		const chosen = state(AGENT, undefined);
		assert.strictEqual(backfillRestoredPickerState(chosen, undefined, AGENT), chosen);
	});
});

suite('backfillTransferredModel', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const AGENT = 'agent';
	const model = (identifier: string): ISerializableChatModelInputState['selectedModel'] => ({
		identifier,
		metadata: {
			id: identifier, name: identifier, vendor: 'copilot', version: '1.0', family: 'test',
			extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024,
			isDefaultForLocation: {}
		}
	});
	const state = (selectedModel: ISerializableChatModelInputState['selectedModel']): ISerializableChatModelInputState => ({
		attachments: [], mode: { id: AGENT, kind: ChatModeKind.Agent }, selectedModel, inputText: '', selections: [], contrib: {}
	});

	test('backfills the history model when the transferred state dropped its model', () => {
		const history = model('agent-host-copilotcli:gpt-5.6-sol');
		const result = backfillTransferredModel(state(undefined), history);
		assert.strictEqual(result?.selectedModel?.identifier, 'agent-host-copilotcli:gpt-5.6-sol');
	});

	test('never overrides a model already present on the transferred state', () => {
		const result = backfillTransferredModel(state(model('agent-host-copilotcli:gpt-5.6-terra')), model('agent-host-copilotcli:gpt-5.6-sol'));
		assert.strictEqual(result?.selectedModel?.identifier, 'agent-host-copilotcli:gpt-5.6-terra');
	});

	test('leaves the state unchanged when there is no history model', () => {
		const chosen = state(undefined);
		assert.strictEqual(backfillTransferredModel(chosen, undefined), chosen);
		assert.strictEqual(chosen.selectedModel, undefined);
	});

	test('returns undefined state as-is', () => {
		assert.strictEqual(backfillTransferredModel(undefined, model('agent-host-copilotcli:gpt-5.6-sol')), undefined);
	});
});

suite('rekeyIntendedModel', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const intended = (modelId: string): IIntendedModelSelection => ({ modelId, model: upcastPartial<ILanguageModelChatMetadataAndIdentifier>({ identifier: modelId }), reason: ModelSelectionReason.UserSelection });

	test('moves a selection keyed by the draft type into the materialized type, dropping the draft pool metadata', () => {
		assert.deepStrictEqual(rekeyIntendedModel(intended('cloud-sandbox:gpt-5.6-sol'), 'cloud-sandbox', 'remote-env-copilot'), {
			modelId: 'remote-env-copilot:gpt-5.6-sol',
			model: undefined,
			reason: ModelSelectionReason.UserSelection,
		});
	});

	for (const [name, selection, draftType, realType] of [
		['the session keeps its type', intended('agent-host-copilotcli:gpt-5.6-sol'), 'agent-host-copilotcli', 'agent-host-copilotcli'],
		['the selection is not keyed by the draft type', intended('copilot/gpt-5.6-sol'), 'cloud-sandbox', 'remote-env-copilot'],
		['there is no selection', undefined, 'cloud-sandbox', 'remote-env-copilot'],
	] as const) {
		test(`leaves the selection alone when ${name}`, () => {
			assert.strictEqual(rekeyIntendedModel(selection, draftType, realType), selection);
		});
	}
});


function toSnapshotExportData(model: IChatModel) {
	const exp = model.toExport();
	return {
		...exp,
		requests: exp.requests.map(r => {
			// Destructure properties after `vote` so we can insert `voteDownReason` in the correct position for snapshot compat
			const { slashCommand, usedContext, contentReferences, codeCitations, timeSpentWaiting, isSystemInitiated: _isSystemInitiated, systemInitiatedLabel: _systemInitiatedLabel, responseTimestamp: _responseTimestamp, elapsedMs: _elapsedMs, completionTokens: _completionTokens, promptTokens: _promptTokens, outputBuffer: _outputBuffer, promptTokenDetails: _promptTokenDetails, copilotCredits: _copilotCredits, ...rest } = r;
			return {
				...rest,
				modelState: {
					...r.modelState,
					completedAt: undefined
				},
				timestamp: undefined,
				requestId: undefined, // id contains a random part
				responseId: undefined, // id contains a random part
				voteDownReason: undefined, // removed from model, kept for snapshot compat
				slashCommand,
				usedContext,
				contentReferences,
				codeCitations,
				timeSpentWaiting,
			};
		})
	};
}
