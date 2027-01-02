/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { AuthenticateTargetKind, type AuthenticateTarget } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IReference, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { extUriBiasedIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { constObservable, observableFromEvent, observableValue, autorun, type IObservable } from '../../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentSession, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { createAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostService, NullRemoteAgentHostService } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME, CLIENT_SEMANTIC_SEARCH_TOOL_ID, SEMANTIC_SEARCH_TOOL_NAME } from '../../../../../../platform/agentHost/common/semanticSearchConstants.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, CLIENT_TOOL_SEARCH_TOOL_ID, RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../../../../../platform/agentHost/common/toolSearchConstants.js';
import { agentSandboxDiagnosticsMetaKey } from '../../../../../../platform/agentHost/common/meta/agentSandboxDiagnostics.js';
import { readAgentPermissionResponseMeta } from '../../../../../../platform/agentHost/common/meta/agentPermissionResponseMeta.js';
import { readAgentToolFullReferenceName } from '../../../../../../platform/agentHost/common/meta/agentToolDefinitionMeta.js';
import { isChatAction, isSessionAction, type ActionEnvelope, type ChatAction, type IRootConfigChangedAction, type SessionAction, type TerminalAction, type INotification, type ClientAnnotationsAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { chatToolCallReady, chatToolCallStart, chatTurnStarted } from '../../../../../../platform/agentHost/test/common/chatActionBuilders.js';
import { buildChatUri, buildDefaultChatUri, buildSubagentChatUri, createChatState, createDefaultChatSummary, ChatInputResponseKind, SessionLifecycle, SessionStatus, createSessionState, StateComponents, ToolCallCancellationReason, type ChatState, type ComponentToState, type SessionState, type SessionSummary, type RootState, type ToolInput } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { chatReducer, sessionReducer } from '../../../../../../platform/agentHost/common/state/sessionReducers.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { ContentEncoding } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { ConfirmationOptionKind, McpAuthRequiredReason, ResponsePartKind, SessionInputRequestKind, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, type ToolDefinition } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ConfirmedReason, IChatProgress, IChatService, IChatToolInvocation, ToolConfirmKind } from '../../../common/chatService/chatService.js';
import { IChatEditingService } from '../../../common/editing/chatEditingService.js';
import { IChatResponseFileChangesService } from '../../../browser/chatResponseFileChangesService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { PieceCtorKind, PromptNodeType } from '../../../common/tools/promptTsxTypes.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder, IWorkspaceFoldersChangeEvent } from '../../../../../../platform/workspace/common/workspace.js';
import { IMainThreadTestController, ITestService } from '../../../../testing/common/testService.js';
import { ITestResultService, ResultChangeEvent } from '../../../../testing/common/testResultService.js';
import { RunTestTool, TestFailureTool } from '../../../../testing/common/testingChatAgentTool.js';
import { ITestResult } from '../../../../testing/common/testResult.js';
import { IConfigurationResolverService } from '../../../../../services/configurationResolver/common/configurationResolver.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { CHAT_SUBAGENT_RESOURCE_QUERY_PARAM } from '../../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { AgentHostSessionHandler, toolDataToDefinition, toolResultToProtocol, UNOBSERVED_CLIENT_TOOL_GRACE_MS } from '../../../browser/agentSessions/agentHost/agentHostSessionHandler.js';
import { COPILOT_AGENT_HOST_ONLY_TOOL_TAG } from '../../../browser/agentSessions/agentHost/agentHostToolUtils.js';
import { AgentHostActiveClientService, IAgentHostActiveClientService } from '../../../browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { AgentHostMcpAppToolsService, IAgentHostMcpAppToolsService } from '../../../browser/agentSessions/agentHost/agentHostMcpAppToolsService.js';
import { IAgentHostCustomizationService, NullAgentHostCustomizationService } from '../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { AGENT_HOST_COPILOT_CLI_SESSION_TYPE, IAgentHostToolSetEnablementService, IToolEnablementState } from '../../../browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { TestChatEntitlementService, TestFileService } from '../../../../../test/common/workbenchTestServices.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { MockLabelService } from '../../../../../services/label/test/common/mockLabelService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IAgentHostFileSystemService } from '../../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IAgentHostImportConversationStore } from '../../../browser/agentSessions/agentHost/agentHostImportConversationStore.js';
import { IStorageService, InMemoryStorageService, StorageScope } from '../../../../../../platform/storage/common/storage.js';
import { IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IAllowedMcpServersService, mcpAccessConfig, McpAccessValue } from '../../../../../../platform/mcp/common/mcpManagement.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { NullWorkbenchAssignmentService } from '../../../../../services/assignment/test/common/nullAssignmentService.js';
import { ChatStateSubscription, IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ITerminalChatService } from '../../../../terminal/browser/terminal.js';
import { IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { IAgentHostSandboxRepairService } from '../../../browser/agentSessions/agentHost/agentHostSandboxRepairService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostSessionWorkingDirectorySynchronizer } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectorySynchronizer.js';
import { IAgentHostShellInitSynchronizer } from '../../../browser/agentSessions/agentHost/agentHostShellInitSynchronizer.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IBeginToolCallOptions, ILanguageModelToolsService, IToolData, IToolInvocation, IToolResult, IToolSet, ToolAndToolSetEnablementMap, ToolDataSource, ToolInvocationPresentation } from '../../../common/tools/languageModelToolsService.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { IChatWidgetService } from '../../../browser/chat.js';
import { IChatInputNotification, IChatInputNotificationService } from '../../../browser/widget/input/chatInputNotificationService.js';
import { ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';
import { IAgentPluginService } from '../../../common/plugins/agentPluginService.js';
import { IOutputService } from '../../../../../services/output/common/output.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IAuthenticationService, type AuthenticationSession } from '../../../../../services/authentication/common/authentication.js';
import { IAuthenticationMcpAccessService } from '../../../../../services/authentication/browser/authenticationMcpAccessService.js';
import { IAuthenticationMcpService } from '../../../../../services/authentication/browser/authenticationMcpService.js';
import { IAuthenticationMcpUsageService } from '../../../../../services/authentication/browser/authenticationMcpUsageService.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IChatExtensionCustomizationsService } from '../../../common/promptSyntax/service/chatExtensionCustomizationsService.js';
import { IAgenticSkillsService, NullAgenticSkillsService } from '../../../common/promptSyntax/service/agenticSkillsService.js';
import { AgentHostClientCustomizationsService, IAgentHostClientCustomizationsService } from '../../../browser/agentSessions/agentHost/agentHostClientCustomizationsService.js';
import { IPromptsService } from '../../../common/promptSyntax/service/promptsService.js';
import { IMcpServer, IMcpService, IMcpWorkbenchService, LazyCollectionState, McpCollectionDefinition, McpCollectionProvenance, McpServerDefinition, McpServerTransportType, McpServerTrust } from '../../../../mcp/common/mcpTypes.js';
import { ExternalDiscoverySource } from '../../../../mcp/common/mcpConfiguration.js';
import { ContributionEnablementState, IEnablementModel } from '../../../common/enablement.js';
import { AgentHostMcpServerDelivery } from '../../../browser/agentSessions/agentHost/agentHostMcpServerSupport.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { mintedTestChatOwner } from '../../../../../../platform/agentHost/test/common/mintedChatUri.js';
import { testIWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';

// =============================================================================
// Unit tests for toolDataToDefinition and toolResultToProtocol
// =============================================================================

suite('AgentHostClientTools', () => {

	/** A remote agent host running the same Copilot CLI harness (`remote-{authority}-{provider}`). */
	const REMOTE_COPILOT_CLI_SESSION_TYPE = 'remote-devbox-copilotcli';
	const CLOUD_SANDBOX_SESSION_TYPE = 'remote-cloudsandbox_environment-one-copilot';

	const disposables = new DisposableStore();

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function createActiveClientService(
		tools: IObservable<readonly IToolData[]> = constObservable([]),
		toolSets: IObservable<Iterable<IToolSet>> = constObservable([]),
		mcpOptions?: { remoteAuthority?: string; servers: readonly IMcpServer[] },
		registeredTools?: readonly IToolData[],
		fullReferenceNames?: ReadonlyMap<string, string>,
		testingOptions?: {
			workspaceFolders?: readonly URI[];
			onDidChangeWorkspaceFolders?: Event<IWorkspaceFoldersChangeEvent>;
			testControllers?: IObservable<ReadonlyMap<string, IMainThreadTestController>>;
			results?: () => readonly ITestResult[];
			onResultsChanged?: Event<ResultChangeEvent>;
		},
	) {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IWorkspaceContextService, {
			onDidChangeWorkspaceFolders: testingOptions?.onDidChangeWorkspaceFolders ?? Event.None,
			getWorkspace: () => ({
				id: 'test-workspace',
				folders: (testingOptions?.workspaceFolders ?? []).map((uri, index) => ({
					uri,
					name: uri.path.split('/').pop() ?? `folder-${index}`,
					index,
					toResource: (relativePath: string) => URI.joinPath(uri, relativePath),
				} satisfies IWorkspaceFolder)),
			} as Partial<IWorkspace> as IWorkspace),
		} as Partial<IWorkspaceContextService> as IWorkspaceContextService);
		instantiationService.stub(ITestService, {
			testControllers: testingOptions?.testControllers ?? constObservable(new Map<string, IMainThreadTestController>()),
		} as Partial<ITestService> as ITestService);
		instantiationService.stub(ITestResultService, {
			get results() { return testingOptions?.results?.() ?? []; },
			onResultsChanged: testingOptions?.onResultsChanged ?? Event.None,
		} as Partial<ITestResultService> as ITestResultService);
		instantiationService.stub(IFileService, TestFileService);
		instantiationService.stub(IAgentHostFileSystemService, {
			ensureSyncedCustomizationProvider: () => { },
		});
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUriBiasedIgnorePathCase;
		});
		instantiationService.stub(IConfigurationService, {
			getValue: (section: string) => section === mcpAccessConfig
				? McpAccessValue.All
				: false,
			onDidChangeConfiguration: Event.None,
		} as Partial<IConfigurationService> as IConfigurationService);
		instantiationService.stub(IConfigurationResolverService, {} as Partial<IConfigurationResolverService>);
		instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: mcpOptions?.remoteAuthority });
		const promptListings: string[] = [];
		instantiationService.stub(IPromptsService, new class extends mock<IPromptsService>() {
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeSlashCommands = Event.None;
			override readonly onDidChangeSkills = Event.None;
			override readonly onDidChangeInstructions = Event.None;
			override async listPromptFilesForStorage(type: string, storage: string) {
				promptListings.push(`${type}:${storage}`);
				return [];
			}
		}());
		instantiationService.stub(IChatExtensionCustomizationsService, new class extends mock<IChatExtensionCustomizationsService>() {
			override readonly onDidChange = Event.None;
			override async getExtensionPromptFiles(type: string) {
				promptListings.push(`${type}:extension`);
				return [];
			}
		}());
		instantiationService.stub(IAgenticSkillsService, new class extends mock<IAgenticSkillsService>() {
			override readonly onDidChange = Event.None;
			override getDisabledSkills() { return new ResourceSet(); }
			override async getSkills() {
				promptListings.push('skill:builtin');
				return [];
			}
		}());
		instantiationService.stub(IAgentPluginService, {
			plugins: observableValue('plugins', []),
		});
		instantiationService.stub(IMcpService, {
			servers: observableValue('mcpServers', mcpOptions?.servers ?? []),
			lazyCollectionState: observableValue('mcpLazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
			enablementModel: new class extends mock<IEnablementModel>() {
				override readProfileEnabled() { return true; }
			}(),
		});
		instantiationService.stub(IMcpWorkbenchService, {
			local: [],
			onChange: Event.None,
			whenInitialLocalMcpServersLoaded: Promise.resolve(),
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService);
		let fullReferenceNameSnapshots = 0;
		instantiationService.stub(ILanguageModelToolsService, {
			observeTools: () => tools,
			toolSets,
			getTool: id => (registeredTools ?? tools.get()).find(tool => tool.id === id),
			createFullReferenceNameResolver: () => {
				fullReferenceNameSnapshots++;
				return tool => fullReferenceNames?.get(tool.id) ?? tool.id;
			},
		} as Partial<ILanguageModelToolsService> as ILanguageModelToolsService);
		instantiationService.stub(IAgentHostToolSetEnablementService, {
			observe: () => constObservable<IToolEnablementState>({ toolSets: new Map(), tools: new Map() }),
			getState: () => ({ toolSets: new Map(), tools: new Map() }),
			setToolSetEnabled: () => { },
			setToolEnabled: () => { },
		});
		instantiationService.stub(IChatEntitlementService, Object.assign(new TestChatEntitlementService(), {
			entitlement: ChatEntitlement.Free,
			entitlementObs: constObservable(ChatEntitlement.Free),
		}));

		instantiationService.stub(IAllowedMcpServersService, {
			_serviceBrand: undefined,
			onDidChangeAllowedMcpServers: Event.None,
			hasManagedAllowlist: false,
			isAllowed: () => true,
			isServerAllowedBeforeResolution: () => true,
			isServerAllowed: () => true,
			getServerPolicyVariableValues: () => [],
		});
		instantiationService.stub(IExtensionService, upcastPartial<IExtensionService>({ extensions: [] }));
		instantiationService.stub(IAgentHostClientCustomizationsService, instantiationService.createInstance(AgentHostClientCustomizationsService));
		const service = disposables.add(instantiationService.createInstance(AgentHostActiveClientService, undefined));
		return { service, promptListings, getFullReferenceNameSnapshots: () => fullReferenceNameSnapshots };
	}

	test('lazily creates scopes and shares them for equivalent root sets', async () => {
		const { service } = createActiveClientService();
		const rootA = URI.file('/Workspace-A');
		const rootB = URI.file('/Workspace-B');
		const unregisteredScope = disposables.add(service.acquireScope('unregistered-agent', []));
		await unregisteredScope.whenResolved();
		const unresolvedScope = service.acquireScope('agent-host-claude', [URI.file('/unresolved-workspace')]);
		const unresolved = unresolvedScope.whenResolved();
		unresolvedScope.dispose();
		assert.strictEqual(await unresolved, undefined);
		const first = service.acquireScope('agent-host-claude', [rootB, rootA, rootA]);
		const second = service.acquireScope('agent-host-claude', [rootA, rootB]);
		await first.whenResolved();

		const sharedScopeState = {
			customizations: first.customizations === second.customizations,
			customAgents: first.customAgents === second.customAgents,
		};
		first.dispose();
		second.dispose();
		const syncProvider = service.getSyncProvider('agent-host-claude');
		const scopeAfterRelease = service.acquireScope('agent-host-claude', []);
		await scopeAfterRelease.whenResolved();
		scopeAfterRelease.dispose();

		assert.deepStrictEqual({
			unregisteredScopeIsResolved: unregisteredScope.isResolved.get(),
			sharedScopeState,
			syncProviderIsStable: syncProvider === service.getSyncProvider('agent-host-claude'),
			scopeAfterReleaseIsResolved: scopeAfterRelease.isResolved.get(),
		}, {
			unregisteredScopeIsResolved: true,
			sharedScopeState: {
				customizations: true,
				customAgents: true,
			},
			syncProviderIsStable: true,
			scopeAfterReleaseIsResolved: true,
		});
	});

	test('lists each kind of customization once when it resolves a scope', async () => {
		const { service, promptListings } = createActiveClientService();
		const scope = service.acquireScope('agent-host-claude', [URI.file('/repo')]);
		await scope.whenResolved();
		scope.dispose();

		assert.deepStrictEqual(promptListings.filter((listing, index) => promptListings.indexOf(listing) !== index), []);
	});

	test('isolates additional tools to one session and moves them with the session resource', () => {
		const tool: IToolData = {
			id: 'test.sessionTool',
			toolReferenceName: 'session_tool',
			displayName: 'Session Tool',
			modelDescription: 'Runs only in one session',
			source: ToolDataSource.Internal,
		};
		const { service } = createActiveClientService(constObservable([]), undefined, undefined, [tool]);
		const source = URI.parse('agent-host-test:/draft');
		const target = URI.parse('agent-host-test:/session');
		const other = URI.parse('agent-host-test:/other');
		const sourceTools = disposables.add(service.acquireSessionTools(source));
		const targetTools = disposables.add(service.acquireSessionTools(target));
		const otherTools = disposables.add(service.acquireSessionTools(other));
		const ordinaryScope = disposables.add(service.acquireScope('agent-host-test', []));

		service.setSessionTools(source, [tool.id]);
		const beforeMove = {
			ordinary: ordinaryScope.tools.get().map(tool => tool.name),
			source: sourceTools.object.get().map(tool => tool.name),
			target: targetTools.object.get().map(tool => tool.name),
			other: otherTools.object.get().map(tool => tool.name),
		};
		service.moveSessionTools(source, target);
		const afterMove = {
			source: sourceTools.object.get().map(tool => tool.name),
			target: targetTools.object.get().map(tool => tool.name),
			other: otherTools.object.get().map(tool => tool.name),
		};
		service.clearSessionTools(target);

		assert.deepStrictEqual({
			beforeMove,
			afterMove,
			afterClear: {
				source: sourceTools.object.get().map(tool => tool.name),
				target: targetTools.object.get().map(tool => tool.name),
			},
		}, {
			beforeMove: { ordinary: [], source: ['session_tool'], target: [], other: [] },
			afterMove: { source: ['session_tool'], target: ['session_tool'], other: [] },
			afterClear: { source: [], target: [] },
		});
	});

	test('publishes canonical full references for VS Code client tools', () => {
		const browserTool: IToolData = {
			id: 'vscode.clickElement',
			toolReferenceName: 'clickElement',
			displayName: 'Click Element',
			modelDescription: 'Clicks an element',
			source: ToolDataSource.Internal,
		};
		const notebookTool: IToolData = {
			id: 'vscode.createJupyterNotebook',
			toolReferenceName: 'createJupyterNotebook',
			displayName: 'Create Jupyter Notebook',
			modelDescription: 'Creates a notebook',
			source: ToolDataSource.Internal,
		};
		const vscodeTool: IToolData = {
			id: 'vscode.problems',
			toolReferenceName: 'problems',
			displayName: 'Problems',
			modelDescription: 'Gets workspace problems',
			source: ToolDataSource.Internal,
		};
		const extensionTool: IToolData = {
			id: 'publisher.extension.tool',
			toolReferenceName: 'tool',
			displayName: 'Extension Tool',
			modelDescription: 'Runs an extension tool',
			source: { type: 'extension', label: 'Extension', extensionId: new ExtensionIdentifier('Publisher.Extension') },
		};
		const { service } = createActiveClientService(
			constObservable([]),
			undefined,
			undefined,
			[browserTool, notebookTool, vscodeTool, extensionTool],
			new Map([
				[browserTool.id, 'legacyBrowser/clickElement'],
				[notebookTool.id, 'edit/createJupyterNotebook'],
				[vscodeTool.id, 'tasks/problems'],
				[extensionTool.id, 'publisher.extension/tool'],
			]),
		);
		const session = URI.parse('agent-host-test:/session');
		const sessionTools = disposables.add(service.acquireSessionTools(session));

		service.setSessionTools(session, [browserTool.id, notebookTool.id, vscodeTool.id, extensionTool.id]);

		assert.deepStrictEqual(sessionTools.object.get().map(definition => ({
			name: definition.name,
			fullReferenceName: readAgentToolFullReferenceName(definition),
		})), [{
			name: 'clickElement',
			fullReferenceName: 'browser/clickElement',
		}, {
			name: 'createJupyterNotebook',
			fullReferenceName: 'notebook/createJupyterNotebook',
		}, {
			name: 'problems',
			fullReferenceName: 'vscode/problems',
		}, {
			name: 'tool',
			fullReferenceName: 'publisher.extension/tool',
		}]);
	});

	test('releases empty session tool observations', () => {
		const { service } = createActiveClientService();
		const session = URI.parse('agent-host-test:/ordinary');
		const first = service.acquireSessionTools(session);
		const firstObservable = first.object;
		first.dispose();
		const second = disposables.add(service.acquireSessionTools(session));

		assert.notStrictEqual(second.object, firstObservable);
	});

	test('provides MCP support before a session and keeps unavailable roots distinct from no roots', async () => {
		const { service } = createActiveClientService();
		const unavailable = service.acquireMcpServerSupportScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, undefined);
		const workspaceless = service.acquireMcpServerSupportScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, []);
		const workspacelessAgain = service.acquireMcpServerSupportScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, []);
		const otherHarness = service.acquireMcpServerSupportScope('agent-host-claude', []);
		assert.ok(unavailable);
		assert.ok(workspaceless);
		assert.ok(workspacelessAgain);
		await Promise.all([unavailable.whenResolved(), workspaceless.whenResolved()]);

		assert.deepStrictEqual({
			unavailableResolved: unavailable.isResolved.get(),
			workspacelessResolved: workspaceless.isResolved.get(),
			sameWorkspacelessObservable: workspaceless.support === workspacelessAgain.support,
			unavailableIsDistinct: unavailable.support !== workspaceless.support,
			snapshot: workspaceless.support.get(),
			otherHarness,
		}, {
			unavailableResolved: true,
			workspacelessResolved: true,
			sameWorkspacelessObservable: true,
			unavailableIsDistinct: true,
			snapshot: {
				servers: [],
				discoveryComplete: true,
				coverage: {
					restrictedByMcpAccess: false,
					restrictedByCustomizationPolicy: false,
				},
			},
			otherHarness: undefined,
		});

		unavailable.dispose();
		workspaceless.dispose();
		workspacelessAgain.dispose();
	});

	for (const remoteAuthority of [undefined, 'ssh-remote+devbox']) {
		test(`passes window authority ${remoteAuthority} to MCP support and customization scopes`, async () => {
			const servers = [null, 'ssh-remote+devbox'].map(authority => {
				const id = `copilot.${authority}`;
				const collection: McpCollectionDefinition = {
					id, label: id, order: 0,
					remoteAuthority: authority,
					provenance: McpCollectionProvenance.ExternalConfiguration,
					discoverySource: ExternalDiscoverySource.Copilot,
					serverDefinitions: constObservable([]),
					trustBehavior: McpServerTrust.Kind.Trusted,
					scope: StorageScope.PROFILE,
					configTarget: ConfigurationTarget.USER,
				};
				const definition: McpServerDefinition = {
					id, label: id, cacheNonce: id,
					launch: { type: McpServerTransportType.Stdio, command: 'server', args: [], env: {}, envFile: undefined, cwd: undefined, sandbox: undefined },
				};
				return new class extends mock<IMcpServer>() {
					override readonly collection = collection;
					override readonly definition = definition;
					override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
					override readDefinitions() { return constObservable({ collection, server: definition }); }
				}();
			});
			const { service } = createActiveClientService(undefined, undefined, { remoteAuthority, servers });
			const support = service.acquireMcpServerSupportScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, []);
			assert.ok(support);
			disposables.add(support);
			const customizations = disposables.add(service.acquireScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, []));
			await Promise.all([support.whenResolved(), customizations.whenResolved()]);

			assert.deepStrictEqual({
				deliveries: support.support.get().servers.map(server => [server.id, server.delivery]),
				bundled: customizations.customizations.get().map(ref => Object.keys(ref.childEnablement ?? {})),
			}, {
				deliveries: [
					['copilot.null', remoteAuthority ? AgentHostMcpServerDelivery.NotDelivered : AgentHostMcpServerDelivery.RuntimeDiscovered],
					['copilot.ssh-remote+devbox', remoteAuthority ? AgentHostMcpServerDelivery.RuntimeDiscovered : AgentHostMcpServerDelivery.NotDelivered],
				],
				bundled: [],
			});
		});
	}

	const semanticSearchTool: IToolData = {
		id: CLIENT_SEMANTIC_SEARCH_TOOL_ID,
		toolReferenceName: CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME,
		displayName: 'Search Codebase',
		modelDescription: 'Semantically searches the workspace',
		source: ToolDataSource.Internal,
		inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
	};
	const collidingCodebaseTool: IToolData = {
		...semanticSearchTool,
		id: 'other.codebase',
		displayName: 'Other Codebase',
		canRequestPreApproval: true,
	};
	const collidingSemanticSearchTool: IToolData = {
		...semanticSearchTool,
		id: 'other.semanticSearch',
		toolReferenceName: SEMANTIC_SEARCH_TOOL_NAME,
		displayName: 'Other Semantic Search',
	};
	const readFileTool: IToolData = {
		id: 'vscode.readFile',
		toolReferenceName: 'readFile',
		displayName: 'Read File',
		modelDescription: 'Reads a file',
		source: ToolDataSource.Internal,
	};
	const createPullRequestTool: IToolData = {
		id: 'github-pull-request_create_pull_request',
		toolReferenceName: 'create_pull_request',
		displayName: 'Create a GitHub pull request',
		modelDescription: 'Creates a pull request',
		source: { type: 'extension', label: 'GitHub Pull Requests', extensionId: new ExtensionIdentifier('GitHub.vscode-pull-request-github') },
		inputSchema: { type: 'object', properties: { repo: { type: 'object' }, title: { type: 'string' }, head: { type: 'string' } } },
	};
	const mcpCreatePullRequestTool: IToolData = {
		...createPullRequestTool,
		id: 'github-mcp-server-create_pull_request',
		displayName: 'Open new pull request',
		source: { type: 'mcp', label: 'GitHub', serverLabel: 'GitHub', instructions: undefined, collectionId: 'copilot-chat-github', definitionId: 'github' },
		canRequestPreApproval: true,
		inputSchema: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' } } },
	};

	async function publishedTools(tools: readonly IToolData[], sessionType: string) {
		const searchToolSet = new class extends mock<IToolSet>() {
			override readonly id = 'search';
			override readonly deprecated = true;
			override getTools(): Iterable<IToolData> { return tools.filter(tool => tool.id === CLIENT_SEMANTIC_SEARCH_TOOL_ID); }
		};
		const enabledToolSet = new class extends mock<IToolSet>() {
			override readonly id = 'enabled';
			override readonly deprecated = false;
			override getTools(): Iterable<IToolData> { return tools.filter(tool => tool.id !== CLIENT_SEMANTIC_SEARCH_TOOL_ID); }
		};
		const client = createActiveClientService(constObservable(tools), constObservable([searchToolSet, enabledToolSet]));
		const scope = disposables.add(client.service.acquireScope(sessionType, []));
		await scope.whenResolved();
		return scope.tools.get().map(tool => [tool.name, tool.title]);
	}

	test('publishes and reserves semantic search for Copilot sessions', async () => {
		const tools = [collidingCodebaseTool, collidingSemanticSearchTool, semanticSearchTool, readFileTool];
		assert.deepStrictEqual({
			local: await publishedTools(tools, AGENT_HOST_COPILOT_CLI_SESSION_TYPE),
			remote: await publishedTools(tools, REMOTE_COPILOT_CLI_SESSION_TYPE),
			sandbox: await publishedTools(tools, CLOUD_SANDBOX_SESSION_TYPE),
			other: await publishedTools(tools, 'agent-host-claude'),
			withoutCanonical: await publishedTools([collidingCodebaseTool, collidingSemanticSearchTool, readFileTool], AGENT_HOST_COPILOT_CLI_SESSION_TYPE),
		}, {
			local: [[SEMANTIC_SEARCH_TOOL_NAME, 'Search Codebase'], ['readFile', 'Read File']],
			remote: [[SEMANTIC_SEARCH_TOOL_NAME, 'Search Codebase'], ['readFile', 'Read File']],
			sandbox: [[SEMANTIC_SEARCH_TOOL_NAME, 'Search Codebase'], ['readFile', 'Read File']],
			other: [[CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME, 'Other Codebase'], [SEMANTIC_SEARCH_TOOL_NAME, 'Other Semantic Search'], ['readFile', 'Read File']],
			withoutCanonical: [['readFile', 'Read File']],
		});
	});

	test('publishes tool search only to Copilot sessions, whatever the tool sets say', async () => {
		const toolSearchTool: IToolData = { ...readFileTool, id: CLIENT_TOOL_SEARCH_TOOL_ID, toolReferenceName: CLIENT_TOOL_SEARCH_REFERENCE_NAME, displayName: 'Search Tools' };
		const published = async (sessionType: string, toolSets: readonly IToolSet[]) => {
			const client = createActiveClientService(constObservable([toolSearchTool]), constObservable(toolSets));
			const scope = disposables.add(client.service.acquireScope(sessionType, []));
			await scope.whenResolved();
			return scope.tools.get().map(tool => tool.name);
		};
		const userToolSet = new class extends mock<IToolSet>() {
			override readonly id = 'user';
			override readonly deprecated = false;
			override getTools(): Iterable<IToolData> { return [toolSearchTool]; }
		};
		assert.deepStrictEqual({
			copilot: await published(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, []),
			remoteCopilot: await published(REMOTE_COPILOT_CLI_SESSION_TYPE, []),
			claude: await published('agent-host-claude', [userToolSet]),
			codex: await published('agent-host-codex', [userToolSet]),
		}, {
			copilot: [CLIENT_TOOL_SEARCH_REFERENCE_NAME],
			remoteCopilot: [CLIENT_TOOL_SEARCH_REFERENCE_NAME],
			claude: [],
			codex: [],
		});
	});

	test('does not publish MCP tools as client tools even when an enabled tool set contains them', async () => {
		const tools = [mcpCreatePullRequestTool, createPullRequestTool];
		const expected = [['create_pull_request', 'Create a GitHub pull request']];
		assert.deepStrictEqual({
			local: await publishedTools(tools, AGENT_HOST_COPILOT_CLI_SESSION_TYPE),
			remote: await publishedTools(tools, REMOTE_COPILOT_CLI_SESSION_TYPE),
			other: await publishedTools(tools, 'agent-host-claude'),
		}, { local: expected, remote: expected, other: expected });
	});

	test('gates runTests and testFailure by workspace match, remote session type, controllers, and existing results', async () => {
		const workspaceFolder = URI.file('/workspace/repo');
		const worktreeFolder = URI.file('/workspace/repo/.worktrees/feature-1');
		const otherFolder = URI.file('/workspace/other');
		const tools: readonly IToolData[] = [RunTestTool.DEFINITION, TestFailureTool.DEFINITION, readFileTool];
		const enabledToolSet = new class extends mock<IToolSet>() {
			override readonly id = 'enabled';
			override readonly deprecated = false;
			override getTools(): Iterable<IToolData> { return tools; }
		};

		const controllers = observableValue<ReadonlyMap<string, IMainThreadTestController>>('controllers', new Map());
		let currentResults: readonly ITestResult[] = [];
		const onResultsChanged = disposables.add(new Emitter<ResultChangeEvent>());

		const client = createActiveClientService(
			constObservable(tools),
			constObservable([enabledToolSet]),
			undefined,
			undefined,
			undefined,
			{
				workspaceFolders: [workspaceFolder],
				testControllers: controllers,
				results: () => currentResults,
				onResultsChanged: onResultsChanged.event,
			},
		);

		const matchingScope = disposables.add(client.service.acquireScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, [workspaceFolder]));
		const worktreeScope = disposables.add(client.service.acquireScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, [worktreeFolder]));
		const otherScope = disposables.add(client.service.acquireScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, [otherFolder]));
		const emptyRootsScope = disposables.add(client.service.acquireScope(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, []));
		const remoteScope = disposables.add(client.service.acquireScope(REMOTE_COPILOT_CLI_SESSION_TYPE, [workspaceFolder]));

		const toolNames = (scope: { readonly tools: IObservable<readonly ToolDefinition[]> }) => scope.tools.get().map(t => t.name);

		const initialNoControllers = {
			matching: toolNames(matchingScope),
			worktree: toolNames(worktreeScope),
			other: toolNames(otherScope),
			emptyRoots: toolNames(emptyRootsScope),
			remote: toolNames(remoteScope),
		};

		// Results exist with 0 controllers -> testFailure becomes available only in matching local scope.
		currentResults = [{ tasks: [{}] } as unknown as ITestResult];
		onResultsChanged.fire({} as ResultChangeEvent);
		const withResultsOnly = {
			matching: toolNames(matchingScope),
			worktree: toolNames(worktreeScope),
			remote: toolNames(remoteScope),
		};

		// Controller registers -> both runTests and testFailure become available only in matching local scope.
		currentResults = [];
		onResultsChanged.fire({} as ResultChangeEvent);
		controllers.set(new Map([['ctrl', { id: 'ctrl' } as IMainThreadTestController]]), undefined);
		const withController = {
			matching: toolNames(matchingScope),
			worktree: toolNames(worktreeScope),
			other: toolNames(otherScope),
			emptyRoots: toolNames(emptyRootsScope),
			remote: toolNames(remoteScope),
		};

		assert.deepStrictEqual({
			initialNoControllers,
			withResultsOnly,
			withController,
		}, {
			initialNoControllers: {
				matching: ['readFile'],
				worktree: ['readFile'],
				other: ['readFile'],
				emptyRoots: ['readFile'],
				remote: ['readFile'],
			},
			withResultsOnly: {
				matching: ['testFailure', 'readFile'],
				worktree: ['readFile'],
				remote: ['readFile'],
			},
			withController: {
				matching: ['runTests', 'testFailure', 'readFile'],
				worktree: ['readFile'],
				other: ['readFile'],
				emptyRoots: ['readFile'],
				remote: ['readFile'],
			},
		});
	});

	test('publishes Copilot-only tools to Copilot sessions only', async () => {
		const copilotOnlyTool: IToolData = {
			id: 'vscode_suggestConnector',
			toolReferenceName: 'suggestConnector',
			displayName: 'Suggest Connector',
			modelDescription: 'Suggests a connector',
			source: ToolDataSource.Internal,
			tags: [COPILOT_AGENT_HOST_ONLY_TOOL_TAG],
		};
		const tools = [copilotOnlyTool, readFileTool];
		assert.deepStrictEqual({
			local: await publishedTools(tools, AGENT_HOST_COPILOT_CLI_SESSION_TYPE),
			remote: await publishedTools(tools, REMOTE_COPILOT_CLI_SESSION_TYPE),
			other: await publishedTools(tools, 'agent-host-claude'),
		}, {
			local: [['suggestConnector', 'Suggest Connector'], ['readFile', 'Read File']],
			remote: [['suggestConnector', 'Suggest Connector'], ['readFile', 'Read File']],
			other: [['readFile', 'Read File']],
		});
	});

	test('computes full reference names once per client tool update rather than once per tool', async () => {
		const extensionTools = [1, 2, 3].map((index): IToolData => ({
			id: `publisher.extension.tool${index}`,
			toolReferenceName: `tool${index}`,
			displayName: `Tool ${index}`,
			modelDescription: `Runs extension tool ${index}`,
			source: { type: 'extension', label: 'Extension', extensionId: new ExtensionIdentifier('Publisher.Extension') },
		}));
		const tools = observableValue<readonly IToolData[]>('tools', extensionTools.slice(0, 2));
		const extensionToolSet = new class extends mock<IToolSet>() {
			override readonly id = 'publisher.extension';
			override readonly deprecated = false;
			override getTools(): Iterable<IToolData> { return extensionTools; }
		};
		const client = createActiveClientService(tools, constObservable([extensionToolSet]), undefined, undefined, new Map(extensionTools.map(tool => [tool.id, `publisher.extension/${tool.toolReferenceName}`])));
		const scope = disposables.add(client.service.acquireScope('agent-host-claude', []));
		await scope.whenResolved();
		const published: (string | undefined)[][] = [];
		disposables.add(autorun(reader => {
			published.push(scope.tools.read(reader).map(definition => readAgentToolFullReferenceName(definition)));
		}));

		tools.set(extensionTools, undefined);

		assert.deepStrictEqual({ published, snapshots: client.getFullReferenceNameSnapshots() }, {
			published: [
				['publisher.extension/tool1', 'publisher.extension/tool2'],
				['publisher.extension/tool1', 'publisher.extension/tool2', 'publisher.extension/tool3'],
			],
			snapshots: 2,
		});
	});

	// ── toolDataToDefinition ─────────────────────────────────────────────

	suite('toolDataToDefinition', () => {

		test('publishes explicit loading and chat-scope preferences without guessing defaults', () => {
			const tool: IToolData = {
				id: 'tool', displayName: 'Tool', modelDescription: 'Tool', source: ToolDataSource.Internal,
				agentHostPreferences: { defer: 'auto', availability: 'userChats' },
			};
			assert.deepStrictEqual(toolDataToDefinition(tool), {
				name: 'tool', title: 'Tool', description: 'Tool',
				_meta: { 'copilot.toolDefer': 'auto', 'copilot.toolAvailability': 'userChats' },
			});
		});

		test('maps toolReferenceName, displayName, modelDescription, and inputSchema', () => {
			const tool: IToolData = {
				id: 'vscode.runTests',
				toolReferenceName: 'runTests',
				displayName: 'Run Tests',
				modelDescription: 'Runs unit tests in files',
				userDescription: 'Run tests',
				source: ToolDataSource.Internal,
				inputSchema: {
					type: 'object',
					properties: {
						files: { type: 'array', items: { type: 'string' } },
					},
				},
			};

			const def = toolDataToDefinition(tool);

			assert.deepStrictEqual(def, {
				name: 'runTests',
				title: 'Run Tests',
				description: 'Runs unit tests in files',
				inputSchema: {
					type: 'object',
					properties: {
						files: { type: 'array', items: { type: 'string' } },
					},
				},
			});
		});

		test('preserves the extension-qualified agent-file reference separately from the runtime name', () => {
			const tool: IToolData = {
				id: 'publisher.extension.tool',
				toolReferenceName: 'tool',
				displayName: 'Tool',
				modelDescription: 'Extension tool',
				source: { type: 'extension', label: 'Extension', extensionId: new ExtensionIdentifier('Publisher.Extension') },
			};

			assert.deepStrictEqual(toolDataToDefinition(tool, 'publisher.extension/tool'), {
				name: 'tool',
				title: 'Tool',
				description: 'Extension tool',
				_meta: { 'vscode.chat.fullReferenceName': 'publisher.extension/tool' },
			});
		});

		test('falls back to id when toolReferenceName is undefined', () => {
			const tool: IToolData = {
				id: 'vscode.runTests',
				displayName: 'Run Tests',
				modelDescription: 'Runs unit tests',
				source: ToolDataSource.Internal,
			};

			const def = toolDataToDefinition(tool);
			assert.strictEqual(def.name, 'vscode.runTests');
		});

		test('omits inputSchema when schema type is not object', () => {
			const tool: IToolData = {
				id: 'myTool',
				toolReferenceName: 'myTool',
				displayName: 'My Tool',
				modelDescription: 'A tool',
				source: ToolDataSource.Internal,
				inputSchema: { type: 'string' },
			};

			const def = toolDataToDefinition(tool);
			assert.strictEqual(def.inputSchema, undefined);
		});

		test('omits inputSchema when not provided', () => {
			const tool: IToolData = {
				id: 'myTool',
				toolReferenceName: 'myTool',
				displayName: 'My Tool',
				modelDescription: 'A tool',
				source: ToolDataSource.Internal,
			};

			const def = toolDataToDefinition(tool);
			assert.strictEqual(def.inputSchema, undefined);
		});
	});

	// ── toolResultToProtocol ─────────────────────────────────────────────

	suite('toolResultToProtocol', () => {

		test('converts successful result with text content', () => {
			const result: IToolResult = {
				content: [
					{ kind: 'text', value: 'All 5 tests passed' },
				],
				toolResultMessage: 'Ran 5 tests',
			};

			const proto = toolResultToProtocol(result, 'runTests');

			assert.deepStrictEqual(proto, {
				success: true,
				pastTenseMessage: 'Ran 5 tests',
				content: [{ type: ToolResultContentType.Text, text: 'All 5 tests passed' }],
				error: undefined,
			});
		});

		test('converts prompt TSX results to text content', () => {
			const result: IToolResult = {
				content: [{
					kind: 'promptTsx',
					value: {
						node: {
							type: PromptNodeType.Piece,
							ctor: PieceCtorKind.Other,
							children: [
								{ type: PromptNodeType.Text, text: '<diagnostics>', lineBreakBefore: undefined },
								{ type: PromptNodeType.Text, text: '1 problem found', lineBreakBefore: true },
								{ type: PromptNodeType.Text, text: '</diagnostics>', lineBreakBefore: true },
							],
						},
					},
				}],
				toolResultMessage: 'Checked math.js, 1 problem found',
			};

			assert.deepStrictEqual(toolResultToProtocol(result, 'problems'), {
				success: true,
				pastTenseMessage: 'Checked math.js, 1 problem found',
				content: [{
					type: ToolResultContentType.Text,
					text: '<diagnostics>\n1 problem found\n</diagnostics>',
				}],
				error: undefined,
			});
		});

		test('converts failed result with error', () => {
			const result: IToolResult = {
				content: [{ kind: 'text', value: 'Build failed' }],
				toolResultError: 'Compilation error in file.ts',
			};

			const proto = toolResultToProtocol(result, 'runTask');

			assert.deepStrictEqual(proto, {
				success: false,
				pastTenseMessage: 'runTask failed',
				content: [{ type: ToolResultContentType.Text, text: 'Build failed' }],
				error: { message: 'Compilation error in file.ts' },
			});
		});

		test('uses default past tense message when toolResultMessage is absent', () => {
			const result: IToolResult = {
				content: [{ kind: 'text', value: 'done' }],
			};

			const proto = toolResultToProtocol(result, 'myTool');
			assert.strictEqual(proto.pastTenseMessage, 'Ran myTool');
		});

		test('preserves markdown tool result messages', () => {
			const result: IToolResult = {
				content: [],
				toolResultMessage: new MarkdownString('Opened [Browser](vscode-browser:/page-1?vscodeLinkType=browser)'),
			};

			assert.deepStrictEqual(toolResultToProtocol(result, 'open_browser_page').pastTenseMessage, {
				markdown: 'Opened [Browser](vscode-browser:/page-1?vscodeLinkType=browser)',
			});
		});

		test('converts text and data content parts', () => {
			const binaryData = VSBuffer.fromString('hello binary');
			const result: IToolResult = {
				content: [
					{ kind: 'text', value: 'hello' },
					{ kind: 'data', value: { mimeType: 'image/png', data: binaryData } },
					{ kind: 'text', value: 'world' },
				],
			};

			const proto = toolResultToProtocol(result, 'tool');
			assert.strictEqual(proto.content?.length, 3);
			assert.deepStrictEqual(proto.content![0], { type: ToolResultContentType.Text, text: 'hello' });
			assert.strictEqual(proto.content![1].type, ToolResultContentType.EmbeddedResource);
			assert.strictEqual((proto.content![1] as { contentType: string }).contentType, 'image/png');
			// Verify data is base64-encoded, not raw UTF-8
			const embeddedData = (proto.content![1] as { data: string }).data;
			assert.ok(embeddedData.length > 0);
			assert.notStrictEqual(embeddedData, 'hello binary'); // should be base64, not raw text
			assert.deepStrictEqual(proto.content![2], { type: ToolResultContentType.Text, text: 'world' });
		});

		test('converts data parts to EmbeddedResource with base64 encoding', () => {
			const binaryData = VSBuffer.fromString('test data');
			const result: IToolResult = {
				content: [
					{ kind: 'data', value: { mimeType: 'image/png', data: binaryData } },
				],
			};

			const proto = toolResultToProtocol(result, 'tool');
			assert.strictEqual(proto.content?.length, 1);
			assert.strictEqual(proto.content![0].type, ToolResultContentType.EmbeddedResource);
			const embedded = proto.content![0] as { data: string; contentType: string };
			assert.strictEqual(embedded.contentType, 'image/png');
			assert.ok(embedded.data.length > 0);
			assert.notStrictEqual(embedded.data, 'test data'); // base64 encoded
		});

		test('uses boolean toolResultError as generic error message', () => {
			const result: IToolResult = {
				content: [],
				toolResultError: true,
			};

			const proto = toolResultToProtocol(result, 'myTool');
			assert.strictEqual(proto.success, false);
			assert.strictEqual(proto.error?.message, 'myTool encountered an error');
		});
	});

	// ── AgentHostSessionHandler client tools integration ─────────────────

	suite('client tools registration', () => {

		function createMockToolsService(disposables: DisposableStore, tools: IToolData[], options?: { requireConfirmation?: boolean; throwBeforeConfirmation?: Error; invokeResult?: DeferredPromise<IToolResult>; toolSets?: readonly IToolSet[] }) {
			const onDidChangeTools = disposables.add(new Emitter<void>());
			const pendingToolCalls = new Map<string, ChatToolInvocation>();
			const begunToolCalls: ChatToolInvocation[] = [];
			const begunToolCallOptions: IBeginToolCallOptions[] = [];
			const invokedToolCalls: IToolInvocation[] = [];
			const executedToolCalls: IToolInvocation[] = [];
			const invocationTokens: CancellationToken[] = [];
			const recordedStateKinds = new Map<string, IChatToolInvocation.StateKind[]>();
			return {
				onDidChangeTools: onDidChangeTools.event,
				getToolByName: (name: string) => tools.find(t => !t.sessionResource && t.toolReferenceName === name),
				observeTools: () => observableFromEvent(onDidChangeTools.event, () => tools.filter(t => !t.sessionResource)),
				registerToolData: () => toDisposable(() => { }),
				registerToolImplementation: () => toDisposable(() => { }),
				registerTool: () => toDisposable(() => { }),
				getTools: () => tools.filter(t => !t.sessionResource),
				getAllToolsIncludingDisabled: () => tools.filter(t => !t.sessionResource),
				getTool: (id: string) => tools.find(t => t.id === id),
				invokeTool: async (invocation: IToolInvocation, _countTokens, token?: CancellationToken) => {
					invokedToolCalls.push(invocation);
					invocationTokens.push(token ?? CancellationToken.None);
					const toolInvocation = pendingToolCalls.get(invocation.chatStreamToolCallId ?? invocation.callId);
					pendingToolCalls.delete(invocation.chatStreamToolCallId ?? invocation.callId);
					if (options?.throwBeforeConfirmation) {
						throw options.throwBeforeConfirmation;
					}
					if (options?.requireConfirmation && toolInvocation) {
						const prepared = {
							invocationMessage: `Run ${(invocation.parameters as { task?: string }).task}`,
							confirmationMessages: {
								title: 'Confirm tool execution',
								message: 'Run the task?',
								approveCombination: {
									label: `Approve ${(invocation.parameters as { task?: string }).task}`,
									key: JSON.stringify(invocation.parameters),
									arguments: JSON.stringify(invocation.parameters),
								},
							},
							presentation: ToolInvocationPresentation.HiddenAfterComplete,
							toolSpecificData: {
								kind: 'simpleToolInvocation' as const,
								input: JSON.stringify(invocation.parameters),
								output: '',
							},
						};
						if (toolInvocation.state.get().type === IChatToolInvocation.StateKind.Streaming) {
							toolInvocation.transitionFromStreaming(prepared, invocation.parameters, invocation.preApproved);
						} else {
							toolInvocation.updatePreparedInvocation(prepared, invocation.parameters);
						}
						const confirmed = await IChatToolInvocation.awaitConfirmation(toolInvocation, token ?? CancellationToken.None);
						// Mirror the real service: a cancelled/denied confirmation
						// aborts execution instead of producing a result. A token
						// cancellation resolves as `Denied`, so move the still-waiting
						// invocation to a terminal state and reject.
						if (confirmed.type === ToolConfirmKind.Denied || confirmed.type === ToolConfirmKind.Skipped) {
							const state = toolInvocation.state.get();
							if (state.type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
								state.confirm(confirmed);
							}
							throw new CancellationError();
						}
					} else {
						const prepared = toolInvocation?.toolSpecificData?.kind === 'subagent'
							? {
								invocationMessage: 'Delegating task',
								toolSpecificData: {
									kind: 'subagent' as const,
									description: 'Prepared delegated task',
								},
							}
							: undefined;
						toolInvocation?.transitionFromStreaming(prepared, invocation.parameters, { type: ToolConfirmKind.ConfirmationNotNeeded });
					}
					executedToolCalls.push(invocation);
					const result: IToolResult = options?.invokeResult
						? await options.invokeResult.p
						: { content: [{ kind: 'text', value: 'done' }] };
					await toolInvocation?.didExecuteTool(result);
					return result;
				},
				beginToolCall: options => {
					begunToolCallOptions.push(options);
					const toolData = tools.find(t => t.id === options.toolId);
					if (!toolData) {
						return undefined;
					}
					const invocation = ChatToolInvocation.createStreaming({
						toolCallId: options.toolCallId,
						toolId: options.toolId,
						toolData,
						subagentInvocationId: options.subagentInvocationId,
						chatRequestId: options.chatRequestId,
					});
					pendingToolCalls.set(options.toolCallId, invocation);
					begunToolCalls.push(invocation);
					// Record every state the invocation passes through so tests can
					// assert it never flickers into `WaitingForConfirmation` when
					// the call is auto-approved.
					const stateKinds: IChatToolInvocation.StateKind[] = [];
					recordedStateKinds.set(options.toolCallId, stateKinds);
					disposables.add(autorun(reader => {
						stateKinds.push(invocation.state.read(reader).type);
					}));
					return invocation;
				},
				updateToolStream: async () => { },
				cancelToolCallsForRequest: () => { },
				// Delivers a debounced registration that the test did not announce with `fireOnDidChangeTools`.
				flushToolUpdates: () => onDidChangeTools.fire(),
				toolSets: constObservable(options?.toolSets ?? []),
				getToolSetsForModel: () => [],
				getToolSet: () => undefined,
				getToolSetByName: () => undefined,
				createToolSet: () => { throw new Error('not impl'); },
				getFullReferenceNames: () => [],
				getFullReferenceName: () => '',
				createFullReferenceNameResolver: () => () => '',
				getFullReferenceNameMap: () => new Map(),
				getToolByFullReferenceName: () => undefined,
				getDeprecatedFullReferenceNames: () => new Map(),
				toToolAndToolSetEnablementMap: () => ToolAndToolSetEnablementMap.fromEntries([]),
				toFullReferenceNames: () => [],
				toToolReferences: () => [],
				vscodeToolSet: undefined!,
				executeToolSet: undefined!,
				readToolSet: undefined!,
				agentToolSet: undefined!,
				onDidPrepareToolCallBecomeUnresponsive: Event.None,
				onDidInvokeTool: Event.None,
				_serviceBrand: undefined,
				fireOnDidChangeTools: () => onDidChangeTools.fire(),
				begunToolCalls,
				begunToolCallOptions,
				invokedToolCalls,
				executedToolCalls,
				invocationTokens,
				recordedStateKinds,
			} satisfies ILanguageModelToolsService & { fireOnDidChangeTools: () => void; begunToolCalls: ChatToolInvocation[]; begunToolCallOptions: IBeginToolCallOptions[]; invokedToolCalls: IToolInvocation[]; executedToolCalls: IToolInvocation[]; invocationTokens: CancellationToken[]; recordedStateKinds: Map<string, IChatToolInvocation.StateKind[]> };
		}

		class MockAgentHostConnection extends mock<IAgentHostService>() {
			declare readonly _serviceBrand: undefined;
			override readonly clientId = 'test-client';
			private readonly _onDidAction = disposables.add(new Emitter<ActionEnvelope>());
			override readonly onDidAction = this._onDidAction.event;
			private readonly _onDidNotification = disposables.add(new Emitter<INotification>());
			override readonly onDidNotification = this._onDidNotification.event;
			override readonly onAgentHostExit = Event.None;
			override readonly onAgentHostStart = Event.None;
			override readonly initializeResult = constObservable(undefined);
			override readonly resourceUris = createAgentHostResourceUriMapper('local');

			private readonly _liveSubscriptions = new Map<string, { state: SessionState | ChatState; emitter: Emitter<SessionState | ChatState> }>();
			public dispatchedActions: { channel: string; action: SessionAction | ChatAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction }[] = [];
			private readonly _onDidDispatch = disposables.add(new Emitter<void>());
			public readonly resourceReadUris: URI[] = [];
			public resourceReadData = '{"task":"build"}';
			public resourceReadEncoding = ContentEncoding.Utf8;
			public readonly resourceReadResponses = new Map<string, Promise<{ data: string; encoding: ContentEncoding }>>();

			override async listSessions() {
				const sessions = new Set([AgentSession.uri('copilot', 'session-1').toString()]);
				for (const [resource, entry] of this._liveSubscriptions) {
					const parent = mintedTestChatOwner(resource);
					if (parent || hasKey(entry.state, { provider: true })) {
						sessions.add(parent ?? resource);
					}
				}
				return [...sessions].map(resource => ({ session: URI.parse(resource), provider: 'copilot', startTime: 0, modifiedTime: 0 }));
			}

			override async resourceRead(uri: URI) {
				this.resourceReadUris.push(uri);
				return this.resourceReadResponses.get(uri.toString())
					?? { data: this.resourceReadData, encoding: this.resourceReadEncoding };
			}

			override dispatch(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
				this.dispatchedActions.push({ channel, action });
				if (isSessionAction(action) || isChatAction(action)) {
					this.applySessionAction(channel, action);
				}
				this._onDidDispatch.fire();
			}

			/** Resolves once an action matching `predicate` has been dispatched, immediately if one already was. */
			async whenDispatched(predicate: (entry: MockAgentHostConnection['dispatchedActions'][number]) => boolean): Promise<void> {
				const isDispatched = () => this.dispatchedActions.some(predicate);
				if (!isDispatched()) {
					await Event.toPromise(Event.filter(this._onDidDispatch.event, isDispatched));
				}
			}

			applySessionAction(channel: string | URI, action: SessionAction | ChatAction): void {
				const channelStr = typeof channel === 'string' ? channel : channel.toString();
				if (isChatAction(action)) {
					const chatChannel = mintedTestChatOwner(channelStr) !== undefined ? channelStr : undefined;
					assert.ok(chatChannel, `chat actions must be dispatched on an ahp-chat channel: ${action.type}`);
					const entry = this._ensureLiveSubscription(StateComponents.Chat, chatChannel);
					entry.state = chatReducer(entry.state as ChatState, action as Parameters<typeof chatReducer>[1], () => { });
					entry.emitter.fire(entry.state);
					return;
				}
				const entry = this._ensureLiveSubscription(StateComponents.Session, channelStr);
				entry.state = sessionReducer(entry.state as SessionState, action as Parameters<typeof sessionReducer>[1], () => { });
				entry.emitter.fire(entry.state);
			}

			setChatState(chat: string, state: ChatState): void {
				const entry = this._ensureLiveSubscription(StateComponents.Chat, chat);
				entry.state = state;
				entry.emitter.fire(state);
			}

			override readonly rootState: IAgentSubscription<RootState> = {
				value: undefined,
				verifiedValue: undefined,
				onDidChange: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			};

			override getSubscription<T>(kind: StateComponents, resource: URI): IReference<IAgentSubscription<T>> {
				const resourceStr = resource.toString();
				this._ensureLiveSubscription(kind, resourceStr);
				const entry = this._liveSubscriptions.get(resourceStr)!;
				const emitter = entry.emitter as unknown as Emitter<T>;

				const self = this;
				const sub: IAgentSubscription<T> = {
					get value() { return self._liveSubscriptions.get(resourceStr)?.state as unknown as T; },
					get verifiedValue() { return self._liveSubscriptions.get(resourceStr)?.state as unknown as T; },
					onDidChange: emitter.event,
					onWillApplyAction: Event.None,
					onDidApplyAction: Event.None,
				};
				return {
					object: sub,
					dispose: () => {
						this._liveSubscriptions.delete(resourceStr);
					},
				};
			}

			override getSubscriptionUnmanaged<T extends StateComponents>(_kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
				const resourceStr = resource.toString();
				const entry = this._liveSubscriptions.get(resourceStr);
				if (!entry) {
					return undefined;
				}
				const self = this;
				return {
					get value() { return self._liveSubscriptions.get(resourceStr)?.state as ComponentToState[T] | undefined; },
					get verifiedValue() { return self._liveSubscriptions.get(resourceStr)?.state as ComponentToState[T] | undefined; },
					onDidChange: entry.emitter.event as unknown as Event<ComponentToState[T]>,
					onWillApplyAction: Event.None,
					onDidApplyAction: Event.None,
				};
			}

			private _ensureLiveSubscription(kind: StateComponents, resourceStr: string): { state: SessionState | ChatState; emitter: Emitter<SessionState | ChatState> } {
				let entry = this._liveSubscriptions.get(resourceStr);
				if (entry) {
					return entry;
				}
				const emitter = disposables.add(new Emitter<SessionState | ChatState>());
				const sessionResource = kind === StateComponents.Chat ? mintedTestChatOwner(resourceStr) : resourceStr;
				assert.ok(sessionResource, `chat subscriptions must use an ahp-chat channel: ${resourceStr}`);
				const summary: SessionSummary = {
					resource: sessionResource,
					provider: 'copilot',
					title: 'Test',
					status: SessionStatus.Idle,
					createdAt: new Date().toISOString(),
					modifiedAt: new Date().toISOString(),
				};
				const defaultChat = buildDefaultChatUri(sessionResource);
				const initialState = kind === StateComponents.Chat
					? createChatState(createDefaultChatSummary(summary, resourceStr))
					: {
						...createSessionState(summary),
						lifecycle: SessionLifecycle.Ready,
						defaultChat,
						chats: [createDefaultChatSummary(summary, defaultChat)],
					};
				entry = { state: initialState, emitter };
				this._liveSubscriptions.set(resourceStr, entry);
				return entry;
			}
		}

		function createHandlerWithMocks(
			disposables: DisposableStore,
			tools: IToolData[],
			toolServiceOptions?: { requireConfirmation?: boolean; throwBeforeConfirmation?: Error; invokeResult?: DeferredPromise<IToolResult>; toolSets?: readonly IToolSet[] },
			sessionType: string = AGENT_HOST_COPILOT_CLI_SESSION_TYPE,
			startupToolsRegistered?: Promise<void>,
		) {
			const instantiationService = disposables.add(new TestInstantiationService());
			const connection = new MockAgentHostConnection();

			instantiationService.stub(IAccessibilitySignalService, {
				playSignal: async () => { },
			} as Partial<IAccessibilitySignalService> as IAccessibilitySignalService);
			instantiationService.stub(IAccessibilityService, new TestAccessibilityService());

			const toolsService = createMockToolsService(disposables, tools, toolServiceOptions);
			const inputNotifications = new Map<string, IChatInputNotification>();
			const configValues: Record<string, unknown> = {};
			const configService = new TestConfigurationService(configValues);
			const onDidChangeConfig = disposables.add(configService.onDidChangeConfigurationEmitter);

			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAgentHostService, connection);
			instantiationService.stub(IAgentHostEnablementService, {
				_serviceBrand: undefined,
				enabled: constObservable(true),
				managedSandboxEnforced: constObservable(false),
				managedSandboxAllowsBypass: constObservable(false),
			} satisfies IAgentHostEnablementService);
			instantiationService.stub(IRemoteAgentHostService, new NullRemoteAgentHostService());
			instantiationService.stub(IPathService, { registerPathProvider: () => Disposable.None });
			const connectionsService = disposables.add(instantiationService.createInstance(AgentHostConnectionsService));
			instantiationService.stub(IAgentHostConnectionsService, connectionsService);
			instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() {
				override readonly extUri = extUriBiasedIgnorePathCase;
			});
			instantiationService.stub(IProductService, { quality: 'insider' });
			instantiationService.stub(IChatEntitlementService, Object.assign(new TestChatEntitlementService(), {
				entitlement: ChatEntitlement.Free,
				entitlementObs: constObservable(ChatEntitlement.Free),
			}));
			instantiationService.stub(IChatAgentService, {
				registerDynamicAgent: () => toDisposable(() => { }),
			});
			instantiationService.stub(IFileService, TestFileService);
			instantiationService.stub(ILabelService, MockLabelService);
			instantiationService.stub(IChatSessionsService, {
				registerChatSessionItemController: () => toDisposable(() => { }),
				registerChatSessionContentProvider: () => toDisposable(() => { }),
				registerChatSessionContribution: () => toDisposable(() => { }),
			});
			instantiationService.stub(IChatWidgetService, {
				onDidChangeFocusedSession: Event.None,
				onDidChangeWidgetVisibility: Event.None,
				getWidgetBySessionResource: () => undefined,
			});
			instantiationService.stub(IChatInputNotificationService, {
				setNotification: notification => inputNotifications.set(notification.id, notification),
				deleteNotification: id => inputNotifications.delete(id),
			});
			instantiationService.stub(IDefaultAccountService, { onDidChangeDefaultAccount: Event.None, getDefaultAccount: async () => null });
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None });
			instantiationService.stub(ILanguageModelsService, {
				onDidChangeLanguageModels: Event.None,
				deltaLanguageModelChatProviderDescriptors: () => { },
				registerLanguageModelProvider: () => toDisposable(() => { }),
				lookupLanguageModel: () => undefined,
			});
			instantiationService.stub(IConfigurationService, configService);
			instantiationService.stub(IOutputService, { getChannel: () => undefined });
			instantiationService.stub(IWorkspaceContextService, { getWorkspace: () => (testIWorkspace({ id: '', folders: [] })), getWorkspaceFolder: () => null });
			instantiationService.stub(IChatEditingService, {
				registerEditingSessionProvider: () => toDisposable(() => { }),
			});
			instantiationService.stub(IChatResponseFileChangesService, {
				registerProvider: () => toDisposable(() => { }),
			});
			instantiationService.stub(IChatService, {
				getSession: () => undefined,
				onDidCreateModel: Event.None,
				removePendingRequest: () => { },
			});
			instantiationService.stub(IAgentHostFileSystemService, {
				registerAuthority: () => toDisposable(() => { }),
				ensureSyncedCustomizationProvider: () => { },
			});
			instantiationService.stub(IAgentHostCustomizationService, new NullAgentHostCustomizationService());
			instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
			instantiationService.stub(IAgentHostImportConversationStore, {
				set: () => { },
				take: () => undefined,
				rename: () => { },
			} as Partial<IAgentHostImportConversationStore> as IAgentHostImportConversationStore);
			instantiationService.stub(ICustomizationHarnessService, {
				registerExternalHarness: () => toDisposable(() => { }),
			});
			instantiationService.stub(IAgentPluginService, {
				plugins: observableValue('plugins', []),
			});
			// Acquiring a customization scope is now infallible, so the handler
			// constructs a real one — which reads these on its first autorun.
			instantiationService.stub(IMcpService, {
				servers: observableValue('mcpServers', []),
			});
			instantiationService.stub(IConfigurationResolverService, {} as Partial<IConfigurationResolverService>);
			instantiationService.stub(IWorkbenchEnvironmentService, {} as Partial<IWorkbenchEnvironmentService>);
			instantiationService.stub(IPromptsService, new class extends mock<IPromptsService>() {
				override readonly onDidChangeCustomAgents = Event.None;
				override readonly onDidChangeSlashCommands = Event.None;
				override readonly onDidChangeSkills = Event.None;
				override readonly onDidChangeInstructions = Event.None;
				override readonly onDidChangeAgentInstructions = Event.None;

				override async listPromptFilesForStorage() {
					return [];
				}
			}());
			instantiationService.stub(IChatExtensionCustomizationsService, new class extends mock<IChatExtensionCustomizationsService>() {
				override readonly onDidChange = Event.None;
				override async getExtensionPromptFiles() { return []; }
			}());
			instantiationService.stub(IAgenticSkillsService, new NullAgenticSkillsService());
			instantiationService.stub(ITerminalChatService, {
				onDidContinueInBackground: Event.None,
				registerTerminalInstanceWithToolSession: () => { },
				getAhpCommandSource: () => undefined,
			});
			instantiationService.stub(IAgentHostTerminalService, {
				reviveTerminal: async () => undefined!,
				createTerminalForEntry: async () => undefined,
				profiles: observableValue('test', []),
				getProfileForConnection: () => undefined,
				registerEntry: () => ({ setName() { }, dispose() { } }),
			});
			instantiationService.stub(IAgentHostSandboxRepairService, { createCommandRunner: () => undefined });
			instantiationService.stub(IAgentHostSessionWorkingDirectoryResolver, {
				registerResolver: () => toDisposable(() => { }),
				resolve: () => undefined,
				isNewSession: () => false,
			});
			instantiationService.stub(IAgentHostSessionWorkingDirectorySynchronizer, {
				register: () => toDisposable(() => { }),
				reconcile: async () => { },
			} as Partial<IAgentHostSessionWorkingDirectorySynchronizer> as IAgentHostSessionWorkingDirectorySynchronizer);
			instantiationService.stub(IAgentHostShellInitSynchronizer, {
				register: () => toDisposable(() => { }),
				reconcile: async () => { },
			});
			instantiationService.stub(IWorkbenchAssignmentService, new NullWorkbenchAssignmentService());
			instantiationService.stub(IAgentHostUntitledProvisionalSessionService, {
				onDidChange: Event.None,
				get: () => undefined,
				getInitialSessionConfig: () => undefined,
				waitForPending: async () => undefined,
				getOrCreate: async () => undefined,
				applyConfigChange: async () => undefined,
				tryRebind: async () => undefined,
				disposeSession: async () => { },
				getResolvedConfig: () => undefined,
				refreshResolvedConfig: async () => { },
			} as Partial<IAgentHostUntitledProvisionalSessionService> as IAgentHostUntitledProvisionalSessionService);
			instantiationService.stub(ILanguageModelToolsService, toolsService);
			instantiationService.stub(IEditorService, new class extends mock<IEditorService>() { });
			instantiationService.stub(IAgentHostToolSetEnablementService, {
				observe: () => constObservable<IToolEnablementState>({ toolSets: new Map(), tools: new Map() }),
				getState: () => ({ toolSets: new Map(), tools: new Map() }),
				setToolSetEnabled: () => { },
				setToolEnabled: () => { },
			});

			// Use the real active-client service so the handler's tools autorun
			// observes the mocked ILanguageModelToolsService tool sets.
			instantiationService.stub(ITestService, {
				testControllers: constObservable(new Map<string, IMainThreadTestController>()),
			} as Partial<ITestService> as ITestService);
			instantiationService.stub(ITestResultService, {
				results: [],
				onResultsChanged: Event.None,
			} as Partial<ITestResultService> as ITestResultService);
			instantiationService.stub(IAllowedMcpServersService, {
				_serviceBrand: undefined,
				onDidChangeAllowedMcpServers: Event.None,
				hasManagedAllowlist: false,
				isAllowed: () => true,
				isServerAllowedBeforeResolution: () => true,
				isServerAllowed: () => true,
				getServerPolicyVariableValues: () => [],
			});
			instantiationService.stub(IExtensionService, upcastPartial<IExtensionService>({ extensions: [] }));
			instantiationService.stub(IAgentHostClientCustomizationsService, instantiationService.createInstance(AgentHostClientCustomizationsService));
			const activeClientService = disposables.add(instantiationService.createInstance(AgentHostActiveClientService, startupToolsRegistered));
			instantiationService.stub(IAgentHostActiveClientService, activeClientService);
			const appTools = observableValue<readonly ToolDefinition[]>('appTools', []);
			const appToolsBySession = new ResourceMap<Map<string, IToolData>>();
			const appToolsService = disposables.add(instantiationService.createInstance(AgentHostMcpAppToolsService));
			instantiationService.stub(IAgentHostMcpAppToolsService, {
				_serviceBrand: undefined,
				acquire: () => { throw new Error('Unexpected app acquisition'); },
				registerApp: () => Disposable.None,
				getToolDefinitions: () => appTools,
				getTool: (resource, name) => appToolsBySession.get(appToolsService.getToolSessionResource(resource))?.get(name),
				getToolSessionResource: resource => appToolsService.getToolSessionResource(resource),
			} satisfies IAgentHostMcpAppToolsService);

			const handler = disposables.add(instantiationService.createInstance(AgentHostSessionHandler, {
				provider: 'copilot' as const,
				agentId: 'agent-host-copilot',
				sessionType,
				fullName: 'Test',
				description: 'Test',
				connection,
				connectionAuthority: 'local',
			}));

			return { handler, connection, toolsService, configValues, onDidChangeConfig, inputNotifications, instantiationService, activeClientService, appTools, appToolsBySession, connectionsService };
		}

		const testRunTestsTool: IToolData = {
			id: 'vscode.runTests',
			toolReferenceName: 'runTests',
			displayName: 'Run Tests',
			modelDescription: 'Runs unit tests',
			source: ToolDataSource.Internal,
			inputSchema: { type: 'object', properties: { files: { type: 'array' } } },
		};

		const testRunTaskTool: IToolData = {
			id: 'vscode.runTask',
			toolReferenceName: 'runTask',
			displayName: 'Run Task',
			modelDescription: 'Runs a VS Code task',
			source: ToolDataSource.Internal,
			inputSchema: { type: 'object', properties: { task: { type: 'string' } } },
		};

		const testSubagentTool: IToolData = {
			id: 'runSubagent',
			toolReferenceName: 'task',
			displayName: 'Run Subagent',
			modelDescription: 'Runs a delegated task',
			source: ToolDataSource.Internal,
			inputSchema: { type: 'object', properties: {} },
		};

		const testUnlistedTool: IToolData = {
			id: 'vscode.readFile',
			toolReferenceName: 'readFile',
			displayName: 'Read File',
			modelDescription: 'Reads a file',
			source: ToolDataSource.Internal,
		};

		const testToolSearchTool: IToolData = {
			id: 'vscode.toolSearch',
			toolReferenceName: CLIENT_TOOL_SEARCH_REFERENCE_NAME,
			displayName: 'Search Tools',
			modelDescription: 'Searches for tools',
			source: ToolDataSource.Internal,
			inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
		};

		// A tool that might ask for pre-approval: the handler treats it as
		// requiring confirmation, so an unclaimed call waits for an observer.
		const testConfirmTool: IToolData = {
			id: 'vscode.deleteAll',
			toolReferenceName: 'deleteAll',
			displayName: 'Delete Everything',
			modelDescription: 'A destructive action that needs confirmation',
			source: ToolDataSource.Internal,
			canRequestPreApproval: true,
			inputSchema: { type: 'object', properties: {} },
		};

		async function provideSessionWithReadyRunTaskTool(handler: AgentHostSessionHandler, connection: MockAgentHostConnection): Promise<void> {
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmationTitle: 'Run Task',
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, buildDefaultChatUri(backendSession), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
			});
			await timeout(0);
			await timeout(0);
		}

		function getToolCallConfirmationAndCompletionActions(connection: MockAgentHostConnection) {
			return connection.dispatchedActions
				.filter(entry => isChatAction(entry.action)
					&& (entry.action.type === ActionType.ChatToolCallConfirmed || entry.action.type === ActionType.ChatToolCallComplete)
					&& entry.action.toolCallId === 'tool-call-1')
				.map(entry => {
					if (entry.action.type === ActionType.ChatToolCallConfirmed) {
						return {
							type: entry.action.type,
							approved: entry.action.approved,
							success: undefined,
							error: undefined,
						};
					}
					if (entry.action.type === ActionType.ChatToolCallComplete) {
						return {
							type: entry.action.type,
							approved: undefined,
							success: entry.action.result.success,
							error: entry.action.result.error?.message,
						};
					}
					throw new Error(`Unexpected action type: ${entry.action.type}`);
				});
		}

		// The watcher is the single point of truth for client-tool execution:
		// it only acts on a `ToolClientExecution` blocker. Tests that drive a
		// client tool through a chat turn must therefore also surface the
		// matching running record so the tool actually runs.
		function applyRunningClientExecution(
			connection: MockAgentHostConnection,
			chat: string,
			turnId: string,
			toolCall: {
				toolCallId: string;
				toolName: string;
				displayName: string;
				invocationMessage: string;
				toolInput: ToolInput;
				confirmed?: ToolCallConfirmationReason;
				_meta?: Record<string, unknown>;
			},
			backendSession = AgentSession.uri('copilot', 'session-1'),
		): void {
			connection.applySessionAction(backendSession, {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: `exec-${toolCall.toolCallId}`,
					kind: SessionInputRequestKind.ToolClientExecution,
					clientId: connection.clientId,
					chat,
					turnId,
					toolCall: {
						status: ToolCallStatus.Running,
						toolCallId: toolCall.toolCallId,
						toolName: toolCall.toolName,
						displayName: toolCall.displayName,
						invocationMessage: toolCall.invocationMessage,
						toolInput: toolCall.toolInput,
						confirmed: toolCall.confirmed ?? ToolCallConfirmationReason.NotNeeded,
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
						...(toolCall._meta ? { _meta: toolCall._meta } : {}),
					},
				},
			});
		}

		function applyReferencedRunTask(
			connection: MockAgentHostConnection,
			chatURI: URI,
			toolInput: ToolInput,
			confirmed?: ToolCallConfirmationReason,
		): void {
			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput,
				...(confirmed === undefined
					? { confirmationTitle: 'Run Task' }
					: { confirmed }),
			});
		}

		test('publishes live app tools after base and session tools without overriding them', async () => {
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const baseTool: IToolData = {
				...testRunTestsTool,
				id: CLIENT_SEMANTIC_SEARCH_TOOL_ID,
				toolReferenceName: CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME,
			};
			const appTask: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.task', toolReferenceName: undefined, sessionResource };
			const appSearch: IToolData = { ...baseTool, id: 'mcpApp.tool.search', toolReferenceName: undefined, sessionResource };
			const { handler, connection, activeClientService, appTools, appToolsBySession, toolsService } = createHandlerWithMocks(disposables, [appTask, appSearch, baseTool, testRunTaskTool]);
			appToolsBySession.set(sessionResource, new Map([['runTask', appTask], [SEMANTIC_SEARCH_TOOL_NAME, appSearch]]));
			activeClientService.setSessionTools(sessionResource, [testRunTaskTool.id]);
			const chat = disposables.add(await handler.provideChatSessionContent(sessionResource, CancellationToken.None));
			assert.ok(chat.prepareForClientTools);
			await chat.prepareForClientTools(CancellationToken.None);

			appTools.set([
				{ name: SEMANTIC_SEARCH_TOOL_NAME, title: 'App Search' },
				{ name: 'runTask', title: 'App Task' },
				{ name: 'appTool', title: 'App Tool' },
			], undefined);
			await connection.whenDispatched(({ action }) => action.type === ActionType.SessionActiveClientSet
				&& action.activeClient.tools.some(tool => tool.name === 'appTool'));
			for (const name of ['runTask', SEMANTIC_SEARCH_TOOL_NAME]) {
				applyRunningClientExecution(connection, buildDefaultChatUri(AgentSession.uri('copilot', 'session-1').toString()), 'turn-1', {
					toolCallId: `base-${name}`, toolName: name, displayName: name, invocationMessage: name, toolInput: '{}',
				});
				await connection.whenDispatched(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === `base-${name}`);
			}
			const removalStart = connection.dispatchedActions.length;
			appTools.set([], undefined);
			await connection.whenDispatched(entry => connection.dispatchedActions.indexOf(entry) >= removalStart
				&& entry.action.type === ActionType.SessionActiveClientSet
				&& !entry.action.activeClient.tools.some(tool => tool.name === 'appTool'));

			assert.deepStrictEqual({
				published: connection.dispatchedActions.flatMap(({ action }) => action.type === ActionType.SessionActiveClientSet
					? [action.activeClient.tools.map(tool => ({ name: tool.name, title: tool.title }))]
					: []),
				invoked: toolsService.invokedToolCalls.map(call => call.toolId),
			}, {
				published: [
					[{ name: SEMANTIC_SEARCH_TOOL_NAME, title: 'Run Tests' }, { name: 'runTask', title: 'Run Task' }],
					[{ name: SEMANTIC_SEARCH_TOOL_NAME, title: 'Run Tests' }, { name: 'runTask', title: 'Run Task' }, { name: 'appTool', title: 'App Tool' }],
					[{ name: SEMANTIC_SEARCH_TOOL_NAME, title: 'Run Tests' }, { name: 'runTask', title: 'Run Task' }],
				],
				invoked: [testRunTaskTool.id, baseTool.id],
			});
		});

		suite('tools registered after startup', () => {
			const lateTool: IToolData = { ...testRunTaskTool, id: 'test.lateTool', toolReferenceName: 'lateTool', displayName: 'Late Tool' };
			const lateToolSet = new class extends mock<IToolSet>() {
				override readonly id = 'late';
				override readonly deprecated = false;
				override getTools(): Iterable<IToolData> { return [lateTool]; }
			};

			async function prepareTurn(startupToolsRegistered: Promise<void>, beforeStartupToolsRegistered: (tools: IToolData[]) => Promise<void>) {
				const tools: IToolData[] = [];
				const { handler, connection } = createHandlerWithMocks(disposables, tools, { toolSets: [lateToolSet] }, undefined, startupToolsRegistered);
				const chat = disposables.add(await handler.provideChatSessionContent(URI.parse('agent-host-copilot:/session-1'), CancellationToken.None));
				assert.ok(chat.prepareForClientTools);
				const preparingAt = Date.now();
				const prepared = chat.prepareForClientTools(CancellationToken.None);
				await beforeStartupToolsRegistered(tools);
				await prepared;
				return {
					published: connection.dispatchedActions.flatMap(({ action }) => action.type === ActionType.SessionActiveClientSet
						? [action.activeClient.tools.map(tool => tool.name)]
						: []),
					waitedMs: Date.now() - preparingAt,
				};
			}

			test('a turn started before startup tools are registered publishes them', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const startupToolsRegistered = new DeferredPromise<void>();
				const result = await prepareTurn(startupToolsRegistered.p, async tools => {
					await timeout(1_000);
					// Registration announces the change only after a debounce.
					tools.push(lateTool);
					startupToolsRegistered.complete();
				});
				assert.deepStrictEqual(result, { published: [['lateTool']], waitedMs: 1_000 });
			}));

			test('a turn stops waiting for startup tools after a bounded time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const result = await prepareTurn(new Promise<void>(() => { }), async () => { });
				assert.deepStrictEqual(result, { published: [[]], waitedMs: 5_000 });
			}));
		});

		for (const disabled of [false, true]) {
			test(`prefers a published app over an unpublished global tool and preserves non-app fallback (disabled: ${disabled})`, async () => {
				const resource = URI.parse('agent-host-copilot:/session-1');
				const globalTool: IToolData = {
					...testRunTaskTool, id: 'unrelated.shared', toolReferenceName: 'shared',
					when: disabled ? ContextKeyExpr.false() : undefined,
				};
				const appTool: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.shared', toolReferenceName: undefined, sessionResource: resource };
				const { handler, connection, toolsService, appTools, appToolsBySession } = createHandlerWithMocks(disposables, [globalTool, appTool]);
				appToolsBySession.set(resource, new Map([['shared', appTool]]));
				appTools.set([{ name: 'shared', title: 'App Shared' }], undefined);
				const session = disposables.add(await handler.provideChatSessionContent(resource, CancellationToken.None));
				assert.ok(session.prepareForClientTools);
				await session.prepareForClientTools(CancellationToken.None);
				const published = connection.dispatchedActions.flatMap(({ action }) => action.type === ActionType.SessionActiveClientSet
					? action.activeClient.tools.filter(tool => tool.name === 'shared').map(tool => tool.title)
					: []);
				applyRunningClientExecution(connection, buildDefaultChatUri(AgentSession.uri('copilot', 'session-1').toString()), 'turn', {
					toolCallId: 'published-app', toolName: 'shared', displayName: 'Shared', invocationMessage: 'Shared', toolInput: '{}',
				});
				await connection.whenDispatched(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === 'published-app');
				appToolsBySession.delete(resource);
				const removalStart = connection.dispatchedActions.length;
				appTools.set([], undefined);
				await connection.whenDispatched(entry => connection.dispatchedActions.indexOf(entry) >= removalStart
					&& entry.action.type === ActionType.SessionActiveClientSet
					&& !entry.action.activeClient.tools.some(tool => tool.name === 'shared'));
				applyRunningClientExecution(connection, buildDefaultChatUri(AgentSession.uri('copilot', 'session-1').toString()), 'turn', {
					toolCallId: 'generic-fallback', toolName: 'shared', displayName: 'Shared', invocationMessage: 'Shared', toolInput: '{}',
				});
				await connection.whenDispatched(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === 'generic-fallback');
				assert.deepStrictEqual({ published, invoked: toolsService.invokedToolCalls.map(call => call.toolId) }, {
					published: ['App Shared'], invoked: [appTool.id, globalTool.id],
				});
			});
		}

		test('routes equal original app names headlessly by authoritative opaque backend identity', async () => {
			const tools: IToolData[] = [];
			const { handler, connection, toolsService, appToolsBySession, connectionsService } = createHandlerWithMocks(disposables, tools);
			const backends = [URI.parse('vendor-session://host/opaque-one?key=one'), URI.parse('vendor-session://host/opaque-two?key=two')];
			const resources = backends.map(backend => connectionsService.registerSessionResource(backend, 'local', 'copilot'));
			const firstTool: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.first', toolReferenceName: undefined, sessionResource: resources[0] };
			const secondTool: IToolData = { ...firstTool, id: 'mcpApp.tool.second', sessionResource: resources[1] };
			tools.push(firstTool, secondTool);
			appToolsBySession.set(resources[0], new Map([['app.lookup', firstTool]]));
			appToolsBySession.set(resources[1], new Map([['app.lookup', secondTool]]));
			for (const [index, backend] of backends.entries()) {
				disposables.add(await handler.provideChatSessionContent(resources[index], CancellationToken.None));
				applyRunningClientExecution(connection, buildDefaultChatUri(backend.toString()), 'turn', {
					toolCallId: `app-${index}`, toolName: 'app.lookup', displayName: 'Lookup', invocationMessage: 'Lookup', toolInput: '{}',
				}, backend);
				await connection.whenDispatched(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === `app-${index}`);
			}
			appToolsBySession.delete(resources[0]);
			applyRunningClientExecution(connection, buildDefaultChatUri(backends[0].toString()), 'turn', {
				toolCallId: 'removed-app', toolName: 'app.lookup', displayName: 'Lookup', invocationMessage: 'Lookup', toolInput: '{}',
			}, backends[0]);
			await connection.whenDispatched(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === 'removed-app');
			assert.deepStrictEqual({
				invocations: toolsService.invokedToolCalls.map(call => ({ id: call.toolId, context: call.context, scope: call.toolSessionResource?.toString(), origin: call.originatingChatResource?.toString() })),
				begun: toolsService.begunToolCallOptions.map(call => ({ scope: call.toolSessionResource?.toString(), presentation: call.sessionResource })),
				removed: connection.dispatchedActions.flatMap(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === 'removed-app' ? [action.result.error?.code] : []),
			}, {
				invocations: [
					{ id: firstTool.id, context: undefined, scope: resources[0].toString(), origin: resources[0].toString() },
					{ id: secondTool.id, context: undefined, scope: resources[1].toString(), origin: resources[1].toString() },
				],
				begun: resources.map(resource => ({ scope: resource.toString(), presentation: undefined })),
				removed: ['toolUnavailable'],
			});
		});

		test('runs an app named semantic_search when the base semantic search tool is absent', async () => {
			const resource = URI.parse('agent-host-copilot:/session-1');
			const appTool: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.search', toolReferenceName: undefined, sessionResource: resource };
			const { handler, connection, toolsService, appToolsBySession } = createHandlerWithMocks(disposables, [appTool]);
			appToolsBySession.set(resource, new Map([[SEMANTIC_SEARCH_TOOL_NAME, appTool]]));
			disposables.add(await handler.provideChatSessionContent(resource, CancellationToken.None));
			applyRunningClientExecution(connection, buildDefaultChatUri(AgentSession.uri('copilot', 'session-1').toString()), 'turn', {
				toolCallId: 'app-search', toolName: SEMANTIC_SEARCH_TOOL_NAME, displayName: 'Search', invocationMessage: 'Search', toolInput: '{}',
			});
			await connection.whenDispatched(({ action }) => action.type === ActionType.ChatToolCallComplete && action.toolCallId === 'app-search');
			assert.deepStrictEqual(toolsService.invokedToolCalls.map(call => call.toolId), [appTool.id]);
		});

		test('maps tool data to protocol definitions', async () => {
			const { connection } = createHandlerWithMocks(disposables, [testRunTestsTool, testRunTaskTool, testUnlistedTool]);

			// The handler dispatches activeClientSet in the constructor when
			// customizations observable fires, but here it fires during provideChatSessionContent.
			// Verify tools are built correctly by checking what would be dispatched.
			assert.ok(connection);

			// Verify that the tool conversion works correctly.
			const runTestsDef = toolDataToDefinition(testRunTestsTool);
			assert.strictEqual(runTestsDef.name, 'runTests');
			assert.strictEqual(runTestsDef.title, 'Run Tests');
			assert.strictEqual(runTestsDef.description, 'Runs unit tests');
		});

		test('handles tools with when clauses via observeTools filtering', () => {
			// The observeTools method already filters by `when` clauses.
			// When a tool has a `when` clause that doesn't match, it won't
			// appear in the observable, and thus won't be included.
			// Our mock observeTools returns all tools directly, but in
			// production, tools with non-matching when clauses are excluded
			// before reaching getClientTools.
			const def = toolDataToDefinition(testRunTestsTool);
			assert.strictEqual(def.name, 'runTests');
		});

		test('shows sandbox diagnostics for a provided session and clears them on disposal', async () => {
			const { handler, connection, inputNotifications } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), {
				type: ActionType.SessionMetaChanged,
				_meta: { [agentSandboxDiagnosticsMetaKey]: ['Install bubblewrap.'] },
			});
			const session = await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			const shown = [...inputNotifications.values()].map(notification => ({
				description: notification.description,
				actions: notification.actions.map(action => ({ label: action.label, filled: action.filled })),
				sessions: notification.sessionResources?.map(resource => resource.toString()),
			}));
			session.dispose();
			assert.deepStrictEqual({ shown, remaining: inputNotifications.size }, {
				shown: [{
					description: 'Install bubblewrap.',
					actions: [
						{ label: 'Troubleshooting Guide', filled: true },
						{ label: 'Disable Sandboxing', filled: true },
					],
					sessions: [sessionResource.toString()],
				}],
				remaining: 0,
			});
		});

		test('invokes an owned client tool when reconnecting to an active turn', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, buildDefaultChatUri(backendSession), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual(toolsService.invokedToolCalls.map(call => ({
				callId: call.callId,
				toolId: call.toolId,
				parameters: call.parameters,
				chatStreamToolCallId: call.chatStreamToolCallId,
			})), [{
				callId: 'tool-call-1',
				toolId: 'vscode.runTask',
				parameters: { task: 'build' },
				chatStreamToolCallId: 'tool-call-1',
			}]);
			assert.ok(connection.dispatchedActions.some(entry => isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'tool-call-1'));
		});

		for (const mcpFirst of [true, false]) {
			test(`invokes the extension client tool when an MCP tool has the same name (MCP first: ${mcpFirst})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const tools = mcpFirst ? [mcpCreatePullRequestTool, createPullRequestTool] : [createPullRequestTool, mcpCreatePullRequestTool];
				const { handler, connection, toolsService } = createHandlerWithMocks(disposables, tools);
				const sessionResource = URI.parse('agent-host-copilot:/session-1');
				const backendSession = AgentSession.uri('copilot', 'session-1').toString();
				const chat = buildSubagentChatUri(backendSession, 'task-call-1');
				const parameters = { repo: { owner: 'microsoft', name: 'vscode' }, title: 'Fix tool routing', head: 'fix-tool-routing' };
				await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

				applyRunningClientExecution(connection, chat, 'turn-1', {
					toolCallId: 'create-pr',
					toolName: 'create_pull_request',
					displayName: 'Create Pull Request',
					invocationMessage: 'Creating pull request',
					toolInput: JSON.stringify(parameters),
				});
				await timeout(0);

				assert.deepStrictEqual({
					begun: toolsService.begunToolCalls.map(call => call.toolId),
					invoked: toolsService.invokedToolCalls.map(call => ({ toolId: call.toolId, parameters: call.parameters })),
					completed: connection.dispatchedActions.flatMap(entry => entry.action.type === ActionType.ChatToolCallComplete
						? [{ channel: entry.channel, success: entry.action.result.success }]
						: []),
				}, {
					begun: [createPullRequestTool.id],
					invoked: [{ toolId: createPullRequestTool.id, parameters }],
					completed: [{ channel: chat, success: true }],
				});
			}));
		}

		test('rejects a client tool request when only an MCP tool has the requested name', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [mcpCreatePullRequestTool]);
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(URI.parse('agent-host-copilot:/session-1'), CancellationToken.None);

			applyRunningClientExecution(connection, chat, 'turn-1', {
				toolCallId: 'create-pr',
				toolName: 'create_pull_request',
				displayName: 'Create Pull Request',
				invocationMessage: 'Creating pull request',
				toolInput: '{}',
			});
			await timeout(0);

			assert.deepStrictEqual({
				begun: toolsService.begunToolCalls.length,
				invoked: toolsService.invokedToolCalls.length,
				completed: connection.dispatchedActions.flatMap(entry => entry.action.type === ActionType.ChatToolCallComplete
					? [{ channel: entry.channel, success: entry.action.result.success, code: entry.action.result.error?.code }]
					: []),
			}, {
				begun: 0,
				invoked: 0,
				completed: [{ channel: chat, success: false, code: 'toolUnavailable' }],
			});
		}));

		test('resolves base64 referenced input before invoking an owned client tool', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const toolInputURI = URI.parse('session-db:/tool-input');
			const toolInput = { uri: toolInputURI.toString(), contentType: 'application/json' };
			connection.resourceReadData = encodeBase64(VSBuffer.fromString('{"task":"build"}'));
			connection.resourceReadEncoding = ContentEncoding.Base64;

			applyReferencedRunTask(connection, chatURI, toolInput, ToolCallConfirmationReason.NotNeeded);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput,
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				resourceReadUris: connection.resourceReadUris.map(uri => uri.toString()),
				parameters: toolsService.invokedToolCalls[0]?.parameters,
			}, {
				resourceReadUris: [toolInputURI.toString()],
				parameters: { task: 'build' },
			});
		});

		test('waits until referenced input is running before reading it', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true });
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const toolInputURI = URI.parse('session-db:/tool-input');
			const toolInput = { uri: toolInputURI.toString(), contentType: 'application/json' };

			applyReferencedRunTask(connection, chatURI, toolInput);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);
			assert.strictEqual(connection.resourceReadUris.length, 0);

			IChatToolInvocation.confirmWith(
				toolsService.begunToolCalls.find(invocation => invocation.toolCallId === 'tool-call-1'),
				{ type: ToolConfirmKind.UserAction },
			);
			await timeout(0);
			connection.resourceReadData = '{"task":"confirmed"}';
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput,
				confirmed: ToolCallConfirmationReason.UserAction,
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				resourceReadUris: connection.resourceReadUris.map(uri => uri.toString()),
				parameters: toolsService.invokedToolCalls[0]?.parameters,
			}, {
				resourceReadUris: [toolInputURI.toString()],
				parameters: { task: 'confirmed' },
			});
		});

		test('supersedes a hung referenced input read when the request changes', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const firstInputURI = URI.parse('session-db:/tool-input-1');
			const secondInputURI = URI.parse('session-db:/tool-input-2');
			const firstInput = { uri: firstInputURI.toString(), contentType: 'application/json' };
			const secondInput = { uri: secondInputURI.toString(), contentType: 'application/json' };
			connection.resourceReadResponses.set(firstInputURI.toString(), new DeferredPromise<{ data: string; encoding: ContentEncoding }>().p);
			connection.resourceReadResponses.set(secondInputURI.toString(), Promise.resolve({
				data: '{"task":"latest"}',
				encoding: ContentEncoding.Utf8,
			}));

			applyReferencedRunTask(connection, chatURI, firstInput, ToolCallConfirmationReason.NotNeeded);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: firstInput,
			});
			await timeout(0);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: secondInput,
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				resourceReadUris: connection.resourceReadUris.map(uri => uri.toString()),
				parameters: toolsService.invokedToolCalls[0]?.parameters,
			}, {
				resourceReadUris: [firstInputURI.toString(), secondInputURI.toString()],
				parameters: { task: 'latest' },
			});
		});

		test('does not re-execute when the request changes after invocation starts', async () => {
			const invokeResult = new DeferredPromise<IToolResult>();
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { invokeResult });
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));

			applyReferencedRunTask(connection, chatURI, '{"task":"first"}', ToolCallConfirmationReason.NotNeeded);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"first"}',
			});
			await timeout(0);
			assert.strictEqual(toolsService.invokedToolCalls.length, 1);

			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"second"}',
			});
			await timeout(0);
			assert.strictEqual(toolsService.invokedToolCalls.length, 1);

			invokeResult.complete({ content: [{ kind: 'text', value: 'done' }] });
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				invocations: toolsService.invokedToolCalls.map(call => call.parameters),
				completions: connection.dispatchedActions.filter(entry => isChatAction(entry.action)
					&& entry.action.type === ActionType.ChatToolCallComplete
					&& entry.action.toolCallId === 'tool-call-1').length,
			}, {
				invocations: [{ task: 'first' }],
				completions: 1,
			});
		});

		test('settles local and protocol state when referenced input cannot be read', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const toolInputURI = URI.parse('session-db:/tool-input');
			const toolInput = { uri: toolInputURI.toString(), contentType: 'application/json' };
			const read = new DeferredPromise<{ data: string; encoding: ContentEncoding }>();
			connection.resourceReadResponses.set(toolInputURI.toString(), read.p);

			applyReferencedRunTask(connection, chatURI, toolInput, ToolCallConfirmationReason.NotNeeded);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput,
			});
			await timeout(0);
			await read.error(new Error('read failed'));
			await timeout(0);

			const completion = connection.dispatchedActions.find(entry => isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'tool-call-1');
			assert.deepStrictEqual({
				invocationState: toolsService.begunToolCalls[0]?.state.get().type,
				completionError: completion?.action.type === ActionType.ChatToolCallComplete ? completion.action.result.error?.message : undefined,
			}, {
				invocationState: IChatToolInvocation.StateKind.Completed,
				completionError: 'read failed',
			});
		});

		test('settles local and protocol state when referenced input resolves to invalid JSON', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const toolInput = { uri: 'session-db:/tool-input', contentType: 'application/json' };
			connection.resourceReadData = 'not json';

			applyReferencedRunTask(connection, chatURI, toolInput, ToolCallConfirmationReason.NotNeeded);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput,
			});
			await timeout(0);
			await timeout(0);

			const completion = connection.dispatchedActions.find(entry => isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'tool-call-1');
			assert.deepStrictEqual({
				invocationState: toolsService.begunToolCalls[0]?.state.get().type,
				completionError: completion?.action.type === ActionType.ChatToolCallComplete ? completion.action.result.error?.message : undefined,
			}, {
				invocationState: IChatToolInvocation.StateKind.Completed,
				completionError: 'Invalid tool input for "runTask": expected JSON object parameters.',
			});
		});

		test('waits for tool-search candidates and drops them from completion metadata', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testToolSearchTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const toolSearchCandidates = [{ name: 'calculator', description: 'Adds numbers' }];

			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'find a calculator', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: {
					futureMetadata: { preserve: true },
				},
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-search-call-1',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				_meta: {
					futureMetadata: { preserve: true },
				},
			});
			await timeout(0);
			assert.strictEqual(toolsService.invokedToolCalls.length, 0);

			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: {
					toolSearchCandidates,
					futureMetadata: { preserve: true },
				},
			} as ChatAction);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-search-call-1',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				_meta: {
					toolSearchCandidates,
					futureMetadata: { preserve: true },
				},
			});
			await timeout(0);
			await timeout(0);

			const completion = connection.dispatchedActions.find(entry => isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'tool-search-call-1');
			assert.ok(completion && isChatAction(completion.action) && completion.action.type === ActionType.ChatToolCallComplete);
			assert.deepStrictEqual({
				parameters: toolsService.invokedToolCalls[0]?.parameters,
				meta: completion.action._meta,
			}, {
				parameters: {
					query: 'calculator',
					candidateTools: toolSearchCandidates,
				},
				meta: { futureMetadata: { preserve: true } },
			});
		});

		test('invalid tool-search input drops candidates while preserving unknown metadata', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testToolSearchTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));

			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'find a calculator', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-invalid',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-invalid',
				invocationMessage: 'Search Tools',
				toolInput: '{invalid',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: {
					toolSearchCandidates: [{ name: 'calculator', description: 'Adds numbers' }],
					futureMetadata: { preserve: true },
				},
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-search-call-invalid',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				invocationMessage: 'Search Tools',
				toolInput: '{invalid',
				_meta: {
					toolSearchCandidates: [{ name: 'calculator', description: 'Adds numbers' }],
					futureMetadata: { preserve: true },
				},
			});
			await timeout(0);
			await timeout(0);

			const completion = connection.dispatchedActions.find(entry => isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'tool-search-call-invalid');
			assert.ok(completion && isChatAction(completion.action) && completion.action.type === ActionType.ChatToolCallComplete);
			assert.deepStrictEqual({
				invokedToolCalls: toolsService.invokedToolCalls.length,
				success: completion.action.result.success,
				meta: completion.action._meta,
			}, {
				invokedToolCalls: 0,
				success: false,
				meta: { futureMetadata: { preserve: true } },
			});
		});

		async function provideSessionWithPendingToolSearchConfirmation(handler: AgentHostSessionHandler, connection: MockAgentHostConnection): Promise<URI> {
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));
			const pendingCall = {
				toolCallId: 'tool-search-call-1',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				confirmationTitle: 'Allow Search Tools?',
				options: [
					{ id: 'allow-once', label: 'Allow Once', kind: ConfirmationOptionKind.Approve },
					{ id: 'skip', label: 'Skip', kind: ConfirmationOptionKind.Deny },
				],
				_meta: { 'vscode.assistedApprovalFeedbackAccepted': true },
			};

			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'find a calculator', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(chatURI, { type: ActionType.ChatToolCallReady, turnId: 'turn-1', ...pendingCall } as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'confirmation-tool-search-call-1',
					kind: SessionInputRequestKind.ToolConfirmation,
					chat: chatURI.toString(),
					turnId: 'turn-1',
					toolCall: {
						...pendingCall,
						status: ToolCallStatus.PendingConfirmation,
						toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
						displayName: 'Search Tools',
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					},
				},
			});
			await timeout(0);
			await timeout(0);
			return chatURI;
		}

		function getToolSearchConfirmationAndCompletionActions(connection: MockAgentHostConnection) {
			return connection.dispatchedActions.flatMap((entry): { type: ActionType; approved?: boolean; decisionSource?: string; userFeedback?: string; success?: boolean }[] => {
				const action = entry.action;
				if (action.type === ActionType.ChatToolCallConfirmed && action.toolCallId === 'tool-search-call-1') {
					const { decisionSource, userFeedback } = readAgentPermissionResponseMeta(action);
					return [{ type: action.type, approved: action.approved, decisionSource, ...(userFeedback ? { userFeedback } : {}) }];
				}
				if (action.type === ActionType.ChatToolCallComplete && action.toolCallId === 'tool-search-call-1') {
					return [{ type: action.type, success: action.result.success }];
				}
				return [];
			});
		}

		test('asks to approve a tool search before it runs, then searches the candidates that follow', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testToolSearchTool]);
			const chatURI = await provideSessionWithPendingToolSearchConfirmation(handler, connection);
			const invocation = toolsService.begunToolCalls[0];
			const beforeApproval = {
				state: invocation?.state.get().type,
				title: invocation?.confirmationMessages?.title,
				offersFeedback: !!invocation?.confirmationMessages?.feedback,
				invocations: toolsService.invokedToolCalls.length,
			};

			invocation.confirmationFeedback = 'Searching tools is fine';
			IChatToolInvocation.confirmWith(invocation, { type: ToolConfirmKind.UserAction, selectedButton: 'allow-once', selectedButtonKind: ConfirmationOptionKind.Approve });
			await timeout(0);
			const afterApproval = {
				invocations: toolsService.invokedToolCalls.length,
				actions: getToolSearchConfirmationAndCompletionActions(connection),
			};

			const toolSearchCandidates = [{ name: 'calculator', description: 'Adds numbers' }];
			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), { type: ActionType.SessionInputNeededRemoved, id: 'confirmation-tool-search-call-1' });
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: { toolSearchCandidates },
			} as ChatAction);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-search-call-1',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				_meta: { toolSearchCandidates },
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				beforeApproval,
				afterApproval,
				parameters: toolsService.invokedToolCalls.map(call => call.parameters),
				actions: getToolSearchConfirmationAndCompletionActions(connection),
			}, {
				beforeApproval: { state: IChatToolInvocation.StateKind.WaitingForConfirmation, title: 'Allow Search Tools?', offersFeedback: true, invocations: 0 },
				afterApproval: {
					invocations: 0,
					actions: [{ type: ActionType.ChatToolCallConfirmed, approved: true, decisionSource: 'human_response', userFeedback: 'Searching tools is fine' }],
				},
				parameters: [{ query: 'calculator', candidateTools: toolSearchCandidates }],
				actions: [
					{ type: ActionType.ChatToolCallConfirmed, approved: true, decisionSource: 'human_response', userFeedback: 'Searching tools is fine' },
					{ type: ActionType.ChatToolCallComplete, success: true },
				],
			});
		});

		test('settles a tool search confirmation another client approved, then runs the search', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testToolSearchTool]);
			const chatURI = await provideSessionWithPendingToolSearchConfirmation(handler, connection);
			const invocation = toolsService.begunToolCalls[0];

			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), { type: ActionType.SessionInputNeededRemoved, id: 'confirmation-tool-search-call-1' });
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				approved: true,
				confirmed: ToolCallConfirmationReason.UserAction,
			});
			await timeout(0);
			const afterRemoteApproval = invocation?.state.get().type;

			const toolSearchCandidates = [{ name: 'calculator', description: 'Adds numbers' }];
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-search-call-1',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				confirmed: ToolCallConfirmationReason.UserAction,
				_meta: { toolSearchCandidates },
			} as ChatAction);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-search-call-1',
				toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
				displayName: 'Search Tools',
				invocationMessage: 'Search Tools',
				toolInput: '{"query":"calculator"}',
				confirmed: ToolCallConfirmationReason.UserAction,
				_meta: { toolSearchCandidates },
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				afterRemoteApproval,
				finalState: invocation?.state.get().type,
				invocations: toolsService.invokedToolCalls.length,
				actions: getToolSearchConfirmationAndCompletionActions(connection),
			}, {
				afterRemoteApproval: IChatToolInvocation.StateKind.Executing,
				finalState: IChatToolInvocation.StateKind.Completed,
				invocations: 1,
				actions: [{ type: ActionType.ChatToolCallComplete, success: true }],
			});
		});

		test('reports a denied tool search confirmation with its feedback without running the search', async () => {
			const denials: ConfirmedReason[] = [
				{ type: ToolConfirmKind.UserAction, selectedButton: 'skip', selectedButtonKind: ConfirmationOptionKind.Deny },
				{ type: ToolConfirmKind.Skipped, source: 'user' },
			];
			const results = [];
			for (const denial of denials) {
				const local = disposables.add(new DisposableStore());
				const { handler, connection, toolsService } = createHandlerWithMocks(local, [testToolSearchTool]);
				await provideSessionWithPendingToolSearchConfirmation(handler, connection);
				const invocation = toolsService.begunToolCalls[0];

				invocation.confirmationFeedback = 'Not needed';
				IChatToolInvocation.confirmWith(invocation, denial);
				await timeout(0);
				results.push({
					invocations: toolsService.invokedToolCalls.length,
					actions: getToolSearchConfirmationAndCompletionActions(connection),
				});
			}

			const expected = {
				invocations: 0,
				actions: [{ type: ActionType.ChatToolCallConfirmed, approved: false, decisionSource: 'human_response', userFeedback: 'Not needed' }],
			};
			assert.deepStrictEqual(results, [expected, expected]);
		});

		test('rejects a tool search confirmation no chat claims', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testToolSearchTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'confirmation-tool-search-call-1',
					kind: SessionInputRequestKind.ToolConfirmation,
					chat: buildSubagentChatUri(backendSession, 'task-call-1'),
					turnId: 'subagent-turn-1',
					toolCall: {
						status: ToolCallStatus.PendingConfirmation,
						toolCallId: 'tool-search-call-1',
						toolName: RUNTIME_TOOL_SEARCH_TOOL_NAME,
						displayName: 'Search Tools',
						invocationMessage: 'Search Tools',
						toolInput: '{"query":"calculator"}',
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					},
				},
			});
			await timeout(UNOBSERVED_CLIENT_TOOL_GRACE_MS + 1);

			assert.deepStrictEqual({
				invocations: toolsService.invokedToolCalls.length,
				actions: getToolSearchConfirmationAndCompletionActions(connection),
			}, {
				invocations: 0,
				actions: [{ type: ActionType.ChatToolCallConfirmed, approved: false, decisionSource: 'unattended_fallback' }],
			});
		}));

		test('shows another client tool as cancellable progress without invoking or confirming it', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));

			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'owner-client' },
			} as ChatAction);
			connection.applySessionAction(chatURI, chatToolCallReady('turn-1', 'tool-call-1', 'Run Task', { toolInput: '{"task":"build"}', confirmationTitle: 'Allow Run Task?' }));

			const session = await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);
			await timeout(0);
			const invocation = (session as unknown as { progressObs: { get(): IChatProgress[] } })
				.progressObs.get()
				.find((part): part is ChatToolInvocation => part instanceof ChatToolInvocation && part.toolCallId === 'tool-call-1');
			assert.ok(invocation);

			const actionsBeforeSkip = getToolCallConfirmationAndCompletionActions(connection);
			const stateBeforeSkip = invocation.state.get().type;
			const messageBeforeSkip = invocation.invocationMessage;
			invocation.otherClientToolCall?.cancel();
			await timeout(0);

			assert.deepStrictEqual({
				messageBeforeSkip,
				messageAfterSkip: invocation.invocationMessage,
				stateBeforeSkip,
				stateAfterSkip: invocation.state.get().type,
				invokedToolCallCount: toolsService.invokedToolCalls.length,
				actionsBeforeSkip,
				actionsAfterSkip: getToolCallConfirmationAndCompletionActions(connection),
			}, {
				messageBeforeSkip: 'Running Run Task on another client...',
				messageAfterSkip: 'Run Task',
				stateBeforeSkip: IChatToolInvocation.StateKind.Executing,
				stateAfterSkip: IChatToolInvocation.StateKind.Completed,
				invokedToolCallCount: 0,
				actionsBeforeSkip: [],
				actionsAfterSkip: [{
					type: ActionType.ChatToolCallConfirmed,
					approved: false,
					success: undefined,
					error: undefined,
				}],
			});
		});

		test('reports client tool prepare failures before confirmation as failed completion', async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, [testRunTaskTool], { throwBeforeConfirmation: new Error('prepare failed') });

			await provideSessionWithReadyRunTaskTool(handler, connection);

			assert.deepStrictEqual(getToolCallConfirmationAndCompletionActions(connection), [{
				type: ActionType.ChatToolCallComplete,
				approved: undefined,
				success: false,
				error: 'prepare failed',
			}]);
		});

		test('reports client tool cancellation before confirmation as failed completion when protocol call is not terminal', async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, [testRunTaskTool], { throwBeforeConfirmation: new CancellationError() });

			await provideSessionWithReadyRunTaskTool(handler, connection);

			assert.deepStrictEqual(getToolCallConfirmationAndCompletionActions(connection), [{
				type: ActionType.ChatToolCallComplete,
				approved: undefined,
				success: false,
				error: 'Canceled',
			}]);
		});

		test('auto-approves client tool confirmation as a setting when the agent host marks the call', async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true });
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmationTitle: 'Run Task',
				_meta: { autoApproveBySetting: true },
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, buildDefaultChatUri(backendSession), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.Setting,
				_meta: { autoApproveBySetting: true },
			});
			await timeout(0);
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual(connection.dispatchedActions
				.filter(entry => isChatAction(entry.action)
					&& (entry.action.type === ActionType.ChatToolCallConfirmed || entry.action.type === ActionType.ChatToolCallComplete)
					&& entry.action.toolCallId === 'tool-call-1')
				.map(entry => {
					if (entry.action.type === ActionType.ChatToolCallConfirmed) {
						return {
							type: entry.action.type,
							approved: entry.action.approved,
							confirmed: entry.action.approved ? entry.action.confirmed : undefined,
							success: undefined,
						};
					}
					if (entry.action.type === ActionType.ChatToolCallComplete) {
						return {
							type: entry.action.type,
							approved: undefined,
							confirmed: undefined,
							success: entry.action.result.success,
						};
					}
					throw new Error(`Unexpected action type: ${entry.action.type}`);
				}), [
				{
					type: ActionType.ChatToolCallConfirmed,
					approved: true,
					confirmed: ToolCallConfirmationReason.Setting,
					success: undefined,
				},
				{
					type: ActionType.ChatToolCallComplete,
					approved: undefined,
					confirmed: undefined,
					success: true,
				},
			]);
		});

		test('protocol-confirmed client tool never enters WaitingForConfirmation (no needs-input flicker)', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true });
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, buildDefaultChatUri(backendSession), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			await timeout(0);
			await timeout(0);
			await timeout(0);

			// The invocation carries the pre-resolved approval, and it transitions
			// straight from streaming to executing without ever surfacing a pending
			// confirmation (which would flicker "needs input" in the sessions list).
			assert.deepStrictEqual(
				{
					preApprovedKind: toolsService.invokedToolCalls[0]?.preApproved?.type,
					sawWaitingForConfirmation: (toolsService.recordedStateKinds.get('tool-call-1') ?? []).includes(IChatToolInvocation.StateKind.WaitingForConfirmation),
				},
				{
					preApprovedKind: ToolConfirmKind.ConfirmationNotNeeded,
					sawWaitingForConfirmation: false,
				},
			);
		});

		async function provideSessionWithPendingConfirmationClientTool(handler: AgentHostSessionHandler, connection: MockAgentHostConnection): Promise<URI> {
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));

			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmationTitle: 'Run Task',
				options: [
					{ id: 'allow-once', label: 'Allow Once', kind: ConfirmationOptionKind.Approve },
					{ id: 'skip', label: 'Skip', kind: ConfirmationOptionKind.Deny },
				],
			} as ChatAction);

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'confirmation-tool-call-1',
					kind: SessionInputRequestKind.ToolConfirmation,
					chat: chatURI.toString(),
					turnId: 'turn-1',
					toolCall: {
						status: ToolCallStatus.PendingConfirmation,
						toolCallId: 'tool-call-1',
						toolName: 'runTask',
						displayName: 'Run Task',
						invocationMessage: 'Run Task',
						toolInput: '{"task":"build"}',
						confirmationTitle: 'Run Task',
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					},
				},
			});
			await timeout(0);
			await timeout(0);
			return chatURI;
		}

		test('invokes a ready client tool and reflects its local confirmation', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true });
			await provideSessionWithPendingConfirmationClientTool(handler, connection);

			const invocation = toolsService.begunToolCalls.find(invocation => invocation.toolCallId === 'tool-call-1');
			const stateBeforeApproval = invocation?.state.get().type;
			const parametersBeforeExecution = invocation?.parameters;

			const hydratedInvocation = invocation && {
				state: invocation.state.get().type,
				parameters: invocation.parameters,
				invocationMessage: invocation.invocationMessage,
				confirmationTitle: invocation.confirmationMessages?.title,
				approveCombination: invocation.confirmationMessages?.approveCombination,
				presentation: invocation.presentation,
				toolSpecificData: invocation.toolSpecificData,
			};
			const confirmationAccepted = IChatToolInvocation.confirmWith(invocation, { type: ToolConfirmKind.UserAction });
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				stateBeforeApproval,
				parametersBeforeExecution,
				hydratedInvocation,
				confirmationAccepted,
				invocationsAfterClientExecution: toolsService.invokedToolCalls.length,
				actions: connection.dispatchedActions
					.filter(entry => isChatAction(entry.action)
						&& (entry.action.type === ActionType.ChatToolCallConfirmed || entry.action.type === ActionType.ChatToolCallComplete)
						&& entry.action.toolCallId === 'tool-call-1')
					.map(entry => {
						if (entry.action.type === ActionType.ChatToolCallConfirmed) {
							return { type: entry.action.type, approved: entry.action.approved, confirmed: entry.action.approved ? entry.action.confirmed : undefined };
						}
						if (entry.action.type === ActionType.ChatToolCallComplete) {
							return { type: entry.action.type, success: entry.action.result.success };
						}
						throw new Error(`Unexpected action type: ${entry.action.type}`);
					}),
			}, {
				stateBeforeApproval: IChatToolInvocation.StateKind.WaitingForConfirmation,
				parametersBeforeExecution: { task: 'build' },
				hydratedInvocation: {
					state: IChatToolInvocation.StateKind.WaitingForConfirmation,
					parameters: { task: 'build' },
					invocationMessage: 'Run build',
					confirmationTitle: 'Confirm tool execution',
					approveCombination: {
						label: 'Approve build',
						key: '{"task":"build"}',
						arguments: '{"task":"build"}',
					},
					presentation: ToolInvocationPresentation.HiddenAfterComplete,
					toolSpecificData: {
						kind: 'simpleToolInvocation',
						input: '{"task":"build"}',
						output: '',
					},
				},
				confirmationAccepted: true,
				invocationsAfterClientExecution: 1,
				actions: [
					{ type: ActionType.ChatToolCallConfirmed, approved: true, confirmed: ToolCallConfirmationReason.UserAction },
					{ type: ActionType.ChatToolCallComplete, success: true },
				],
			});
		});

		test('ignores protocol confirmation when the client tool does not require it', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			await provideSessionWithPendingConfirmationClientTool(handler, connection);
			await timeout(0);

			const invocation = toolsService.begunToolCalls[0];
			const confirmation = connection.dispatchedActions.find(entry => isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallConfirmed
				&& entry.action.toolCallId === 'tool-call-1');
			assert.deepStrictEqual({
				invocations: toolsService.invokedToolCalls.length,
				preApproved: toolsService.invokedToolCalls[0]?.preApproved,
				sawWaitingForConfirmation: (toolsService.recordedStateKinds.get('tool-call-1') ?? []).includes(IChatToolInvocation.StateKind.WaitingForConfirmation),
				confirmationMessages: invocation.confirmationMessages,
				confirmation: confirmation?.action,
			}, {
				invocations: 1,
				preApproved: undefined,
				sawWaitingForConfirmation: false,
				confirmationMessages: undefined,
				confirmation: {
					type: ActionType.ChatToolCallConfirmed,
					turnId: 'turn-1',
					toolCallId: 'tool-call-1',
					approved: true,
					confirmed: ToolCallConfirmationReason.NotNeeded,
					_meta: { 'agentHost.permissionDecisionSource': 'host_policy' },
				},
			});
		});

		test('attributes explicit client decisions and preserves current tool metadata for approval and denial', async () => {
			const cases: { reason: ConfirmedReason; approved: boolean; decisionSource?: string }[] = [
				{ reason: { type: ToolConfirmKind.UserAction }, approved: true, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.Denied, source: 'user' }, approved: false, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.Skipped, source: 'user' }, approved: false, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.Denied, source: 'hook' }, approved: false, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.Skipped, source: 'riskAssessment' }, approved: false, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.UserAction, selectedButton: 'skip', selectedButtonKind: ConfirmationOptionKind.Deny }, approved: false, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.Setting, id: 'setting' }, approved: true, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.ConfirmationNotNeeded }, approved: true, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.LmServicePerTool, scope: 'session' }, approved: true, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.Denied }, approved: false },
				{ reason: { type: ToolConfirmKind.Skipped }, approved: false },
			];
			const currentMeta = { toolKind: 'terminal', language: 'pwsh', isSandboxWrapped: true, futureMetadata: { preserve: true } };
			const results = [];
			for (const entry of cases) {
				const local = disposables.add(new DisposableStore());
				const { handler, connection, toolsService } = createHandlerWithMocks(local, [testRunTaskTool], { requireConfirmation: true });
				const chatURI = await provideSessionWithPendingConfirmationClientTool(handler, connection);
				connection.applySessionAction(chatURI, {
					type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tool-call-1', invocationMessage: 'Run Task',
					toolInput: '{"task":"build"}', confirmationTitle: 'Run Task',
					_meta: { ...currentMeta, 'agentHost.permissionDecisionSource': 'human_response' },
				});
				const subscription = local.add(connection.getSubscription<ChatState>(StateComponents.Chat, chatURI));
				IChatToolInvocation.confirmWith(toolsService.begunToolCalls[0], entry.reason);
				await timeout(0);
				await timeout(0);
				const action = connection.dispatchedActions.find(entry => entry.action.type === ActionType.ChatToolCallConfirmed)?.action;
				assert.ok(action?.type === ActionType.ChatToolCallConfirmed);
				const state = subscription.object.value;
				assert.ok(state && !(state instanceof Error));
				const part = state.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tool-call-1');
				results.push({
					approved: action.approved,
					decisionSource: readAgentPermissionResponseMeta(action).decisionSource,
					actionMeta: action._meta,
					stateMeta: part?.kind === ResponsePartKind.ToolCall ? part.toolCall._meta : undefined,
				});
				disposables.delete(local);
			}
			assert.deepStrictEqual(results, cases.map(({ approved, decisionSource }) => ({
				approved, decisionSource,
				actionMeta: { ...currentMeta, ...(decisionSource ? { 'agentHost.permissionDecisionSource': decisionSource } : {}) },
				stateMeta: { ...currentMeta, ...(decisionSource ? { 'agentHost.permissionDecisionSource': decisionSource } : {}) },
			})));
		});

		test('preserves server confirmation reason and decision provenance including custom deny', async () => {
			const cases: { reason: ConfirmedReason; approved: boolean; confirmed?: ToolCallConfirmationReason; decisionSource?: string }[] = [
				{ reason: { type: ToolConfirmKind.UserAction }, approved: true, confirmed: ToolCallConfirmationReason.UserAction, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.UserAction, selectedButton: 'skip', selectedButtonKind: ConfirmationOptionKind.Deny }, approved: false, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.Skipped, source: 'user' }, approved: false, decisionSource: 'human_response' },
				{ reason: { type: ToolConfirmKind.Denied, source: 'hook' }, approved: false, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.Skipped, source: 'riskAssessment' }, approved: false, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.Denied }, approved: false },
				{ reason: { type: ToolConfirmKind.Setting, id: 'setting' }, approved: true, confirmed: ToolCallConfirmationReason.Setting, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.ConfirmationNotNeeded }, approved: true, confirmed: ToolCallConfirmationReason.NotNeeded, decisionSource: 'host_policy' },
				{ reason: { type: ToolConfirmKind.LmServicePerTool, scope: 'session' }, approved: true, confirmed: ToolCallConfirmationReason.Setting, decisionSource: 'host_policy' },
			];
			const currentMeta = { toolKind: 'terminal', language: 'pwsh', isSandboxWrapped: true, mcpServerName: 'server', futureMetadata: { preserve: true } };
			const results = [];
			for (const entry of cases) {
				const local = disposables.add(new DisposableStore());
				const { handler, connection } = createHandlerWithMocks(local, []);
				const chatURI = URI.parse(buildDefaultChatUri(AgentSession.uri('copilot', 'session-1').toString()));
				connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'run tool', '2025-01-01T00:00:00.000Z'));
				connection.applySessionAction(chatURI, chatToolCallStart('turn-1', 'server-tool', 'shell', 'Shell'));
				connection.applySessionAction(chatURI, {
					type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'server-tool', invocationMessage: 'Run tool', confirmationTitle: 'Allow tool?',
					options: [{ id: 'skip', label: 'Skip', kind: ConfirmationOptionKind.Deny }],
					_meta: { toolKind: 'terminal', language: 'bash', removed: 'stale' },
				});
				const session = await handler.provideChatSessionContent(URI.parse('agent-host-copilot:/session-1'), CancellationToken.None);
				const invocation = session.progressObs?.get().find((part): part is IChatToolInvocation => part.kind === 'toolInvocation');
				assert.ok(invocation);
				connection.applySessionAction(chatURI, {
					type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'server-tool', invocationMessage: 'Run tool', confirmationTitle: 'Allow tool?',
					options: [{ id: 'skip', label: 'Skip', kind: ConfirmationOptionKind.Deny }],
					_meta: { ...currentMeta, 'agentHost.permissionDecisionSource': 'human_response' },
				});
				const subscription = local.add(connection.getSubscription<ChatState>(StateComponents.Chat, chatURI));
				IChatToolInvocation.confirmWith(invocation, entry.reason);
				await timeout(0);
				const action = connection.dispatchedActions.find(entry => entry.action.type === ActionType.ChatToolCallConfirmed)?.action;
				assert.ok(action?.type === ActionType.ChatToolCallConfirmed);
				const state = subscription.object.value;
				assert.ok(state && !(state instanceof Error));
				const part = state.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'server-tool');
				results.push({
					approved: action.approved, confirmed: action.approved ? action.confirmed : undefined,
					decisionSource: readAgentPermissionResponseMeta(action).decisionSource,
					actionMeta: action._meta,
					stateMeta: part?.kind === ResponsePartKind.ToolCall ? part.toolCall._meta : undefined,
				});
				disposables.delete(local);
			}
			assert.deepStrictEqual(results, cases.map(({ approved, confirmed, decisionSource }) => ({
				approved, confirmed, decisionSource,
				actionMeta: { ...currentMeta, ...(decisionSource ? { 'agentHost.permissionDecisionSource': decisionSource } : {}) },
				stateMeta: { ...currentMeta, ...(decisionSource ? { 'agentHost.permissionDecisionSource': decisionSource } : {}) },
			})));
		});

		test('preserves the client tool confirmation reason through execution', async () => {
			const reasons = [
				ToolCallConfirmationReason.NotNeeded,
				ToolCallConfirmationReason.Setting,
				ToolCallConfirmationReason.UserAction,
			];

			const results: unknown[] = [];
			for (const reason of reasons) {
				const local = disposables.add(new DisposableStore());
				const { handler, connection, toolsService } = createHandlerWithMocks(local, [testRunTaskTool], { requireConfirmation: true });
				await provideSessionWithPendingConfirmationClientTool(handler, connection);
				const confirmedReason = reason === ToolCallConfirmationReason.NotNeeded
					? { type: ToolConfirmKind.ConfirmationNotNeeded as const }
					: reason === ToolCallConfirmationReason.Setting
						? { type: ToolConfirmKind.Setting as const, id: 'test-setting' }
						: { type: ToolConfirmKind.UserAction as const };

				IChatToolInvocation.confirmWith(
					toolsService.begunToolCalls.find(invocation => invocation.toolCallId === 'tool-call-1'),
					confirmedReason,
				);
				await timeout(0);
				await timeout(0);

				const confirmedAction = connection.dispatchedActions.find(entry => isChatAction(entry.action)
					&& entry.action.type === ActionType.ChatToolCallConfirmed
					&& entry.action.toolCallId === 'tool-call-1');
				results.push({
					reason,
					dispatchedConfirmed: confirmedAction && confirmedAction.action.type === ActionType.ChatToolCallConfirmed && confirmedAction.action.approved
						? confirmedAction.action.confirmed
						: undefined,
					completed: connection.dispatchedActions.some(entry => isChatAction(entry.action)
						&& entry.action.type === ActionType.ChatToolCallComplete
						&& entry.action.toolCallId === 'tool-call-1'
						&& entry.action.result.success === true),
				});

				disposables.delete(local);
			}

			assert.deepStrictEqual(results, reasons.map(reason => ({
				reason,
				dispatchedConfirmed: reason,
				completed: true,
			})));
		});

		test('does not execute again when the protocol advances the locally invoked tool to running', async () => {
			const invokeResult = new DeferredPromise<IToolResult>();
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { invokeResult });
			const chatURI = await provideSessionWithPendingConfirmationClientTool(handler, connection);

			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			await timeout(0);

			assert.deepStrictEqual({
				invoked: toolsService.invokedToolCalls.filter(invocation => invocation.chatStreamToolCallId === 'tool-call-1').length,
				dispatchedApproval: connection.dispatchedActions.some(entry => isChatAction(entry.action)
					&& entry.action.type === ActionType.ChatToolCallConfirmed
					&& entry.action.toolCallId === 'tool-call-1'
					&& entry.action.approved === true),
			}, {
				invoked: 1,
				dispatchedApproval: true,
			});
			invokeResult.complete({ content: [{ kind: 'text', value: 'done' }] });
			await timeout(0);
		});

		test('cancels a confirming client tool when its confirmation request disappears', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true });
			await provideSessionWithPendingConfirmationClientTool(handler, connection);

			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), {
				type: ActionType.SessionInputNeededRemoved,
				id: 'confirmation-tool-call-1',
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				cancelled: toolsService.invocationTokens[0]?.isCancellationRequested,
				state: toolsService.begunToolCalls[0]?.state.get().type,
				humanResponses: connection.dispatchedActions.filter(entry => entry.action.type === ActionType.ChatToolCallConfirmed
					&& readAgentPermissionResponseMeta(entry.action).decisionSource === 'human_response').length,
			}, {
				cancelled: true,
				state: IChatToolInvocation.StateKind.Cancelled,
				humanResponses: 0,
			});
		});

		test('does not execute a client tool skipped from another client while confirming', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true });
			const chatURI = await provideSessionWithPendingConfirmationClientTool(handler, connection);

			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				approved: false,
				reason: ToolCallCancellationReason.Skipped,
				reasonMessage: 'Run Task was skipped from another client',
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				executed: toolsService.executedToolCalls.length,
				state: toolsService.begunToolCalls[0]?.state.get().type,
				confirmations: connection.dispatchedActions.filter(entry => entry.action.type === ActionType.ChatToolCallConfirmed).length,
				completions: connection.dispatchedActions.filter(entry => isChatAction(entry.action)
					&& entry.action.type === ActionType.ChatToolCallComplete
					&& entry.action.toolCallId === 'tool-call-1').length,
			}, {
				executed: 0,
				state: IChatToolInvocation.StateKind.Cancelled,
				confirmations: 0,
				completions: 0,
			});
		});

		test('transfers cancellation authority from confirmation to execution', async () => {
			const invokeResult = new DeferredPromise<IToolResult>();
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool], { requireConfirmation: true, invokeResult });
			const chatURI = await provideSessionWithPendingConfirmationClientTool(handler, connection);
			const invocation = toolsService.begunToolCalls[0];

			IChatToolInvocation.confirmWith(invocation, { type: ToolConfirmKind.UserAction });
			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), {
				type: ActionType.SessionInputNeededRemoved,
				id: 'confirmation-tool-call-1',
			});
			await timeout(0);
			assert.strictEqual(toolsService.invocationTokens[0]?.isCancellationRequested, false);

			applyRunningClientExecution(connection, chatURI.toString(), 'turn-1', {
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.UserAction,
			});
			await timeout(0);
			connection.applySessionAction(AgentSession.uri('copilot', 'session-1'), {
				type: ActionType.SessionInputNeededRemoved,
				id: 'exec-tool-call-1',
			});
			await timeout(0);

			assert.deepStrictEqual({
				cancelled: toolsService.invocationTokens[0]?.isCancellationRequested,
				confirmations: connection.dispatchedActions.filter(entry => isChatAction(entry.action)
					&& entry.action.type === ActionType.ChatToolCallConfirmed
					&& entry.action.toolCallId === 'tool-call-1').length,
			}, {
				cancelled: true,
				confirmations: 1,
			});

			invokeResult.complete({ content: [{ kind: 'text', value: 'done' }] });
			await timeout(0);
		});

		test('reconnecting to an active turn with owned client tool completes the initial snapshot invocation', async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			} as ChatAction);
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			} as ChatAction);

			const session = await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			// activeTurnToProgress creates a generic ChatToolInvocation for
			// the running client tool which appears in the session's progress
			// observable. Grab it before _reconnectToActiveTurn replaces it.
			const snapshotInvocation = (session as unknown as { progressObs: { get(): IChatProgress[] } })
				.progressObs.get()
				.find((p): p is ChatToolInvocation => p instanceof ChatToolInvocation && p.toolCallId === 'tool-call-1');
			assert.ok(snapshotInvocation, 'activeTurnToProgress should have created a snapshot invocation');

			await timeout(0);
			await timeout(0);

			// The snapshot invocation from activeTurnToProgress should have
			// been completed (via didExecuteTool) so it does not remain
			// orphaned in the UI while the replacement from
			// _beginClientToolInvocation takes over.
			assert.ok(IChatToolInvocation.isComplete(snapshotInvocation),
				'the initial snapshot invocation should be completed, not orphaned');
		});

		test('does not auto-deny an unclaimed session confirmation', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const subagentChat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'approval-1',
					kind: SessionInputRequestKind.ToolConfirmation,
					chat: subagentChat,
					turnId: 'subagent-turn-1',
					toolCall: {
						status: ToolCallStatus.PendingConfirmation,
						toolCallId: 'powershell-call-1',
						toolName: 'powershell',
						displayName: 'PowerShell',
						invocationMessage: 'Run PowerShell',
					},
				},
			});
			await timeout(UNOBSERVED_CLIENT_TOOL_GRACE_MS + 1);

			assert.strictEqual(connection.dispatchedActions.some(entry => entry.action.type === ActionType.ChatToolCallConfirmed && entry.action.toolCallId === 'powershell-call-1'), false);
		}));

		test('does not cancel an unclaimed chat input request', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const subagentChat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'input-1',
					kind: SessionInputRequestKind.ChatInput,
					chat: subagentChat,
					request: { id: 'elicit-1', message: 'Pick one', questions: [] },
				},
			});
			await timeout(UNOBSERVED_CLIENT_TOOL_GRACE_MS + 1);

			assert.strictEqual(connection.dispatchedActions.some(entry => entry.action.type === ActionType.ChatInputCompleted), false);
		}));

		test('does not cancel a chat input request a turn observer is rendering', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = buildDefaultChatUri(backendSession);

			// The default-chat turn observer renders the elicitation, so it
			// claims the request and the watcher must leave it alone.
			connection.applySessionAction(URI.parse(chatURI), chatTurnStarted('turn-1', 'ask me', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(chatURI), {
				type: ActionType.ChatInputRequested,
				request: { id: 'elicit-1', message: 'Pick one', questions: [] },
			} as ChatAction);
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'input-1',
					kind: SessionInputRequestKind.ChatInput,
					chat: chatURI,
					request: { id: 'elicit-1', message: 'Pick one', questions: [] },
				},
			});
			await timeout(5001);

			assert.strictEqual(connection.dispatchedActions.some(entry => entry.action.type === ActionType.ChatInputCompleted), false);

			// Settle the elicitation so the rendered carousel's cancellation
			// listener is disposed before teardown.
			connection.applySessionAction(URI.parse(chatURI), {
				type: ActionType.ChatInputCompleted,
				requestId: 'elicit-1',
				response: ChatInputResponseKind.Cancel,
			} as ChatAction);
			await timeout(0);
		}));

		test('does not cancel an unclaimed MCP authentication tool call', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const subagentChat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'auth-1',
					kind: SessionInputRequestKind.ToolAuthentication,
					chat: subagentChat,
					turnId: 'subagent-turn-1',
					toolCall: {
						status: ToolCallStatus.AuthRequired,
						toolCallId: 'mcp-call-1',
						toolName: 'notionSearch',
						displayName: 'Notion Search',
						invocationMessage: 'Search Notion',
						confirmed: ToolCallConfirmationReason.UserAction,
						contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'notion-mcp' },
						auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.notion.com/mcp', authorization_servers: [] } },
					},
				},
			});
			await timeout(UNOBSERVED_CLIENT_TOOL_GRACE_MS + 1);

			assert.strictEqual(connection.dispatchedActions.some(entry => entry.action.type === ActionType.ChatToolCallComplete && entry.action.toolCallId === 'mcp-call-1'), false);
		}));

		test('does not cancel an MCP authentication tool call a turn observer is rendering', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = buildDefaultChatUri(backendSession);

			// The default-chat observer renders the MCP tool call as it pauses
			// for authentication, so it claims the call and the watcher must
			// leave it alone.
			connection.applySessionAction(URI.parse(chatURI), chatTurnStarted('turn-1', 'search notion', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(chatURI), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'mcp-call-1',
				toolName: 'notionSearch',
				displayName: 'Notion Search',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'notion-mcp' },
			} as ChatAction);
			connection.applySessionAction(URI.parse(chatURI), chatToolCallReady('turn-1', 'mcp-call-1', 'Search Notion', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);
			connection.applySessionAction(URI.parse(chatURI), {
				type: ActionType.ChatToolCallAuthRequired,
				turnId: 'turn-1',
				toolCallId: 'mcp-call-1',
				auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.notion.com/mcp', authorization_servers: [] } },
			} as ChatAction);
			await timeout(0);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'auth-1',
					kind: SessionInputRequestKind.ToolAuthentication,
					chat: chatURI,
					turnId: 'turn-1',
					toolCall: {
						status: ToolCallStatus.AuthRequired,
						toolCallId: 'mcp-call-1',
						toolName: 'notionSearch',
						displayName: 'Notion Search',
						invocationMessage: 'Search Notion',
						confirmed: ToolCallConfirmationReason.UserAction,
						contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'notion-mcp' },
						auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.notion.com/mcp', authorization_servers: [] } },
					},
				},
			});
			await timeout(5001);

			assert.strictEqual(connection.dispatchedActions.some(entry => entry.action.type === ActionType.ChatToolCallComplete && entry.action.toolCallId === 'mcp-call-1'), false);
		}));

		/**
		 * Renders a running MCP tool call in an observed turn, then pauses it for
		 * authentication. `sessions` are the remembered accounts the silent
		 * authentication attempt can reuse. Like the real host, a forwarded token
		 * resolves the tool call's pending authentication. With
		 * `challengeBeforeRender`, the tool call is already waiting for
		 * authentication when the chat is first rendered, as after a reconnect.
		 */
		async function renderMcpToolCallRequiringAuthentication(sessions: AuthenticationSession[], challengeBeforeRender = false) {
			const { handler, connection, instantiationService } = createHandlerWithMocks(disposables, []);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const chatURI = URI.parse(buildDefaultChatUri(AgentSession.uri('copilot', 'session-1').toString()));
			instantiationService.stub(IAuthenticationService, {
				onDidChangeSessions: Event.None,
				getOrActivateProviderIdForServer: async () => 'notion-provider',
				getSessions: async () => sessions,
			});
			instantiationService.stub(IAuthenticationMcpAccessService, { isAccessAllowedForUrl: () => true });
			instantiationService.stub(IAuthenticationMcpService, { getAccountPreference: () => undefined });
			instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
			const authenticateRequests: { resource: string; token: string; target?: AuthenticateTarget }[] = [];
			connection.authenticate = async params => {
				authenticateRequests.push({ resource: params.resource, token: params.token, target: params.target });
				connection.applySessionAction(chatURI, {
					type: ActionType.ChatToolCallAuthResolved,
					turnId: 'turn-1',
					toolCallId: 'mcp-call-1',
				} as ChatAction);
				return { authenticated: true };
			};
			const challenge = async () => {
				connection.applySessionAction(chatURI, {
					type: ActionType.ChatToolCallAuthRequired,
					turnId: 'turn-1',
					toolCallId: 'mcp-call-1',
					auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.notion.com/mcp', authorization_servers: ['https://auth.notion.com'] } },
				} as ChatAction);
				await timeout(0);
				await timeout(0);
			};

			connection.applySessionAction(chatURI, chatTurnStarted('turn-1', 'search notion', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'mcp-call-1',
				toolName: 'notionSearch',
				displayName: 'Notion Search',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'notion-mcp' },
			} as ChatAction);
			connection.applySessionAction(chatURI, chatToolCallReady('turn-1', 'mcp-call-1', 'Search Notion', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));
			if (challengeBeforeRender) {
				await challenge();
			}
			const session = await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);

			const invocation = (session as unknown as { progressObs: { get(): IChatProgress[] } }).progressObs.get()
				.find((part): part is ChatToolInvocation => part instanceof ChatToolInvocation && part.toolCallId === 'mcp-call-1');
			assert.ok(invocation, 'the turn observer should render the MCP tool call');
			const stateKinds: IChatToolInvocation.StateKind[] = [];
			disposables.add(autorun(reader => {
				stateKinds.push(invocation.state.read(reader).type);
			}));

			if (!challengeBeforeRender) {
				await challenge();
			}

			return { invocation, stateKinds, authenticateRequests, sessionResource, challenge };
		}

		const rememberedNotionSession: AuthenticationSession = {
			id: 'notion-session',
			accessToken: 'notion-token',
			account: { id: 'notion-account', label: 'Notion Account' },
			scopes: [],
		};

		test('does not show authentication UI when silent MCP authentication resolves the tool call', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { stateKinds, authenticateRequests } = await renderMcpToolCallRequiringAuthentication([rememberedNotionSession]);

			assert.deepStrictEqual({
				showedAuthentication: stateKinds.includes(IChatToolInvocation.StateKind.WaitingForAuthentication),
				authenticateRequests,
			}, {
				showedAuthentication: false,
				authenticateRequests: [{ resource: 'https://mcp.notion.com/mcp', token: 'notion-token', target: { kind: AuthenticateTargetKind.McpServer, session: 'copilot:/session-1', customizationId: 'notion-mcp' } }],
			});
		}));

		test('shows authentication UI once silent MCP authentication fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { invocation, authenticateRequests, sessionResource } = await renderMcpToolCallRequiringAuthentication([]);

			const state = invocation.state.get();
			assert.deepStrictEqual({
				state: state.type,
				server: state.type === IChatToolInvocation.StateKind.WaitingForAuthentication ? { id: state.server.id, resource: state.server.resource } : undefined,
				authenticateRequests,
			}, {
				state: IChatToolInvocation.StateKind.WaitingForAuthentication,
				server: { id: `${sessionResource.authority}/notion-mcp`, resource: 'https://mcp.notion.com/mcp' },
				authenticateRequests: [],
			});
		}));

		test('shows authentication UI when the server rejects the silently supplied credential', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { invocation, authenticateRequests, challenge } = await renderMcpToolCallRequiringAuthentication([rememberedNotionSession]);

			// The server challenges again after the silent token resolved the first challenge.
			await challenge();

			assert.deepStrictEqual({
				state: invocation.state.get().type,
				authenticateRequests: authenticateRequests.length,
			}, {
				state: IChatToolInvocation.StateKind.WaitingForAuthentication,
				authenticateRequests: 1,
			});
		}));

		test('silently authenticates a tool call that already required authentication when rendered', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { invocation, authenticateRequests } = await renderMcpToolCallRequiringAuthentication([rememberedNotionSession], true);
			await timeout(0);

			assert.deepStrictEqual({
				state: invocation.state.get().type,
				authenticateRequests: authenticateRequests.length,
			}, {
				state: IChatToolInvocation.StateKind.Executing,
				authenticateRequests: 1,
			});
		}));

		async function assertSubagentClientTool(appProvided: boolean): Promise<void> {
			// The subagent observer renders the shared invocation and the
			// watcher executes it: both act on one object, invoked exactly once,
			// and the card renders in the subagent's own group.
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const taskTool = appProvided ? { ...testRunTaskTool, id: 'mcpApp.tool.task', toolReferenceName: undefined, sessionResource } : testRunTaskTool;
			const { handler, connection, toolsService, appToolsBySession } = createHandlerWithMocks(disposables, [testSubagentTool, taskTool]);
			if (appProvided) {
				appToolsBySession.set(sessionResource, new Map([['runTask', taskTool]]));
			}
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const parentToolCallId = 'client-task-1';
			const subagentChat = buildSubagentChatUri(backendSession, parentToolCallId);
			const parentChat = URI.parse(buildDefaultChatUri(backendSession));

			connection.applySessionAction(parentChat, chatTurnStarted('turn-1', 'delegate work', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(parentChat, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: parentToolCallId,
				toolName: 'task',
				displayName: 'Delegated Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
				_meta: { toolKind: 'subagent', subagentChatUri: subagentChat },
			});
			const session = await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);
			connection.applySessionAction(parentChat, chatToolCallReady('turn-1', parentToolCallId, 'Delegating task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

			// The subagent runs a client tool.
			connection.applySessionAction(URI.parse(subagentChat), chatTurnStarted('sub-turn-1', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat), {
				type: ActionType.ChatToolCallStart,
				turnId: 'sub-turn-1',
				toolCallId: 'runTask-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(URI.parse(subagentChat), chatToolCallReady('sub-turn-1', 'runTask-call-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));
			await timeout(0);

			// The host reports it as a running client-execution obligation.
			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'exec-1',
					kind: SessionInputRequestKind.ToolClientExecution,
					clientId: connection.clientId,
					chat: subagentChat,
					turnId: 'sub-turn-1',
					toolCall: {
						status: ToolCallStatus.Running,
						toolCallId: 'runTask-call-1',
						toolName: 'runTask',
						displayName: 'Run Task',
						invocationMessage: 'Run Task',
						toolInput: '{}',
						confirmed: ToolCallConfirmationReason.NotNeeded,
					},
				},
			});
			await timeout(0);

			const rendered = (session as unknown as { progressObs: { get(): IChatProgress[] } }).progressObs.get()
				.find((part): part is ChatToolInvocation => part instanceof ChatToolInvocation && part.toolCallId === 'runTask-call-1');

			assert.deepStrictEqual({
				renderedInSubagentGroup: rendered?.subAgentInvocationId,
				renderedIsTheBegunInvocation: rendered === toolsService.begunToolCalls.find(inv => inv.toolCallId === 'runTask-call-1'),
				begun: toolsService.begunToolCalls.filter(inv => inv.toolCallId === 'runTask-call-1').length,
				invoked: toolsService.invokedToolCalls.filter(inv => inv.chatStreamToolCallId === 'runTask-call-1').length,
				requests: toolsService.invokedToolCalls.filter(inv => inv.chatStreamToolCallId === 'runTask-call-1').map(inv => ({ chatRequestId: inv.chatRequestId, invocationRequestId: inv.context?.requestId })),
				scopes: toolsService.invokedToolCalls.filter(inv => inv.chatStreamToolCallId === 'runTask-call-1').map(inv => inv.toolSessionResource?.toString()),
				streamScopes: toolsService.begunToolCallOptions.filter(options => options.toolCallId === 'runTask-call-1').map(options => options.toolSessionResource?.toString()),
				toolId: rendered?.toolId,
			}, {
				renderedInSubagentGroup: parentToolCallId,
				renderedIsTheBegunInvocation: true,
				begun: 1,
				invoked: 1,
				requests: [{ chatRequestId: 'turn-1', invocationRequestId: 'sub-turn-1' }],
				scopes: [sessionResource.toString()],
				streamScopes: [sessionResource.toString()],
				toolId: taskTool.id,
			});
		}

		for (const appProvided of [false, true]) {
			test(`renders a subagent client tool as the same invocation the watcher executes (app provided: ${appProvided})`, () => runWithFakedTimers({ useFakeTimers: true }, () => assertSubagentClientTool(appProvided)));
		}

		for (const subagentViewOpenedLast of [false, true]) {
			test(`pairs a subagent client tool's request with the chat that claims it (subagent view opened last: ${subagentViewOpenedLast})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				// The parent chat and the subagent's own chat both render the
				// call, and each has its own request for it. The chat that claims
				// the call last supplies both the context and the request id.
				const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testSubagentTool, testRunTaskTool]);
				const sessionResource = URI.parse('agent-host-copilot:/session-1');
				const backendSession = AgentSession.uri('copilot', 'session-1').toString();
				const parentToolCallId = 'client-task-1';
				const subagentChat = buildSubagentChatUri(backendSession, parentToolCallId);
				const parentChat = URI.parse(buildDefaultChatUri(backendSession));
				const subagentResource = sessionResource.with({
					fragment: `subagent/${parentToolCallId}`,
					query: new URLSearchParams({ [CHAT_SUBAGENT_RESOURCE_QUERY_PARAM]: subagentChat }).toString(),
				});

				connection.applySessionAction(parentChat, chatTurnStarted('turn-1', 'delegate work', '2025-01-01T00:00:00.000Z'));
				connection.applySessionAction(parentChat, {
					type: ActionType.ChatToolCallStart,
					turnId: 'turn-1',
					toolCallId: parentToolCallId,
					toolName: 'task',
					displayName: 'Delegated Task',
					contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					_meta: { toolKind: 'subagent', subagentChatUri: subagentChat },
				});
				connection.applySessionAction(URI.parse(subagentChat), chatTurnStarted('sub-turn-1', '', '2025-01-01T00:00:00.000Z'));
				await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
				if (!subagentViewOpenedLast) {
					await handler.provideChatSessionContent(subagentResource, CancellationToken.None);
				}
				connection.applySessionAction(parentChat, chatToolCallReady('turn-1', parentToolCallId, 'Delegating task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));
				await timeout(0);

				connection.applySessionAction(URI.parse(subagentChat), chatToolCallStart('sub-turn-1', 'runTask-call-1', 'runTask', 'Run Task', {
					contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
				}));
				connection.applySessionAction(URI.parse(subagentChat), chatToolCallReady('sub-turn-1', 'runTask-call-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));
				await timeout(0);
				if (subagentViewOpenedLast) {
					await handler.provideChatSessionContent(subagentResource, CancellationToken.None);
					await timeout(0);
				}
				applyRunningClientExecution(connection, subagentChat, 'sub-turn-1', {
					toolCallId: 'runTask-call-1',
					toolName: 'runTask',
					displayName: 'Run Task',
					invocationMessage: 'Run Task',
					toolInput: '{}',
					confirmed: ToolCallConfirmationReason.NotNeeded,
				});
				await timeout(0);

				assert.deepStrictEqual(
					toolsService.invokedToolCalls
						.filter(invocation => invocation.chatStreamToolCallId === 'runTask-call-1')
						.map(invocation => ({ session: invocation.context?.sessionResource.toString(), chatRequestId: invocation.chatRequestId })),
					[subagentViewOpenedLast
						? { session: subagentResource.toString(), chatRequestId: 'sub-turn-1' }
						: { session: sessionResource.toString(), chatRequestId: 'turn-1' }],
				);
			}));
		}

		test('runs an unclaimed non-confirmable client tool headlessly without waiting for the grace window', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const subagentChat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'execution-1',
					kind: SessionInputRequestKind.ToolClientExecution,
					chat: subagentChat,
					turnId: 'subagent-turn-1',
					clientId: connection.clientId,
					toolCall: {
						status: ToolCallStatus.Running,
						toolCallId: 'client-tool-1',
						toolName: 'runTask',
						displayName: 'Run Task',
						invocationMessage: 'Run Task',
						toolInput: '{"task":"build"}',
						confirmed: ToolCallConfirmationReason.NotNeeded,
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					},
				},
			});
			// No grace wait: a non-confirmable tool that nobody is rendering
			// runs immediately and headlessly.
			await timeout(0);

			assert.deepStrictEqual({
				// Executed headlessly: no chat `context`, so the invocation does
				// not depend on the owning turn still being live.
				invocation: toolsService.invokedToolCalls.map(call => ({
					callId: call.callId,
					parameters: call.parameters,
					hasContext: call.context !== undefined,
					chatRequestId: call.chatRequestId,
					origin: call.originatingChatResource?.toString(),
					preApprovedKind: call.preApproved?.type,
				})),
				completion: connection.dispatchedActions.find(entry =>
					entry.channel === subagentChat
					&& entry.action.type === ActionType.ChatToolCallComplete),
			}, {
				invocation: [{
					callId: 'client-tool-1',
					parameters: { task: 'build' },
					hasContext: false,
					chatRequestId: undefined,
					origin: sessionResource.with({ fragment: 'subagent/task-call-1' }).toString(),
					preApprovedKind: ToolConfirmKind.ConfirmationNotNeeded,
				}],
				completion: {
					channel: subagentChat,
					action: {
						type: ActionType.ChatToolCallComplete,
						turnId: 'subagent-turn-1',
						toolCallId: 'client-tool-1',
						result: {
							success: true,
							pastTenseMessage: 'Ran runTask',
							content: [{ type: 'text', text: 'done' }],
							error: undefined,
						},
					},
				},
			});
		}));

		test('maps semantic search to codebase only for Copilot sessions', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const invoke = async (sessionType: string, toolCallId: string) => {
				const isCopilot = sessionType === AGENT_HOST_COPILOT_CLI_SESSION_TYPE || sessionType === REMOTE_COPILOT_CLI_SESSION_TYPE || sessionType === CLOUD_SANDBOX_SESSION_TYPE;
				const codebaseTool = isCopilot
					? semanticSearchTool
					: { ...semanticSearchTool, canRequestPreApproval: true };
				const { handler, connection, toolsService } = createHandlerWithMocks(
					disposables,
					[collidingCodebaseTool, codebaseTool, collidingSemanticSearchTool],
					undefined,
					sessionType,
				);
				const sessionResource = URI.from({ scheme: sessionType, path: '/session-1' });
				const backendSession = AgentSession.uri('copilot', 'session-1').toString();
				await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

				connection.applySessionAction(URI.parse(backendSession), {
					type: ActionType.SessionInputNeededSet,
					request: {
						id: `execution-${toolCallId}`,
						kind: SessionInputRequestKind.ToolClientExecution,
						chat: buildSubagentChatUri(backendSession, `task-${toolCallId}`),
						turnId: `turn-${toolCallId}`,
						clientId: connection.clientId,
						toolCall: {
							status: ToolCallStatus.Running,
							toolCallId,
							toolName: SEMANTIC_SEARCH_TOOL_NAME,
							displayName: 'Semantic Search',
							invocationMessage: 'Searching',
							toolInput: '{"query":"tool routing"}',
							confirmed: ToolCallConfirmationReason.NotNeeded,
							contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
						},
					},
				});
				await timeout(0);

				return toolsService.invokedToolCalls[0]?.toolId;
			};

			assert.deepStrictEqual(
				[
					await invoke(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, 'copilot-semantic'),
					await invoke(REMOTE_COPILOT_CLI_SESSION_TYPE, 'remote-copilot-semantic'),
					await invoke(CLOUD_SANDBOX_SESSION_TYPE, 'sandbox-copilot-semantic'),
					await invoke('agent-host-claude', 'claude-semantic'),
				],
				[semanticSearchTool.id, semanticSearchTool.id, semanticSearchTool.id, collidingSemanticSearchTool.id],
			);
		}));

		test('renders non-Copilot semantic search as the exact client tool', async () => {
			const sessionType = 'agent-host-claude';
			const { handler, connection, toolsService } = createHandlerWithMocks(
				disposables,
				[semanticSearchTool, collidingSemanticSearchTool],
				undefined,
				sessionType,
			);
			const sessionResource = URI.from({ scheme: sessionType, path: '/session-1' });
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chatURI = URI.parse(buildDefaultChatUri(backendSession));

			connection.applySessionAction(chatURI, chatTurnStarted('turn-semantic', 'search', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-semantic',
				toolCallId: 'semantic-call',
				toolName: SEMANTIC_SEARCH_TOOL_NAME,
				displayName: 'Semantic Search',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(chatURI, {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-semantic',
				toolCallId: 'semantic-call',
				invocationMessage: 'Searching',
				toolInput: '{"query":"tool routing"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, chatURI.toString(), 'turn-semantic', {
				toolCallId: 'semantic-call',
				toolName: SEMANTIC_SEARCH_TOOL_NAME,
				displayName: 'Semantic Search',
				invocationMessage: 'Searching',
				toolInput: '{"query":"tool routing"}',
			});
			await timeout(0);
			await timeout(0);

			assert.deepStrictEqual({
				begun: toolsService.begunToolCalls[0]?.toolId,
				invoked: toolsService.invokedToolCalls[0]?.toolId,
			}, {
				begun: collidingSemanticSearchTool.id,
				invoked: collidingSemanticSearchTool.id,
			});
		});

		test('waits for a late claimant for a client tool that requires chat context', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [{ ...testRunTaskTool, requiresChatContext: true }]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const chat = buildDefaultChatUri(backendSession);
			const unobservedChat = buildSubagentChatUri(backendSession, 'unobserved');
			const turnId = 'turn-1';
			connection.applySessionAction(URI.parse(chat), chatTurnStarted(turnId, 'use the tool', '2025-01-01T00:00:00.000Z'));
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			const call = {
				toolCallId: 'client-tool-1',
				toolName: testRunTaskTool.toolReferenceName!,
				displayName: testRunTaskTool.displayName,
				invocationMessage: testRunTaskTool.displayName,
				toolInput: '{}',
			};
			applyRunningClientExecution(connection, chat, turnId, call);
			applyRunningClientExecution(connection, unobservedChat, 'subagent-turn', { ...call, toolCallId: 'unclaimed-tool' });
			await timeout(0);
			const invocationsBeforeClaim = toolsService.invokedToolCalls.length;

			connection.applySessionAction(URI.parse(chat), chatToolCallStart(turnId, call.toolCallId, call.toolName, call.displayName, {
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			}));
			connection.applySessionAction(URI.parse(chat), chatToolCallReady(turnId, call.toolCallId, call.invocationMessage, {
				toolInput: call.toolInput,
				confirmed: ToolCallConfirmationReason.NotNeeded,
			}));
			await timeout(UNOBSERVED_CLIENT_TOOL_GRACE_MS + 1);

			assert.deepStrictEqual({
				invocationsBeforeClaim,
				invocations: toolsService.invokedToolCalls.map(invocation => [invocation.callId, invocation.context?.sessionResource.toString(), invocation.toolSessionResource?.toString()]),
				completions: connection.dispatchedActions.flatMap(({ channel, action }) => action.type === ActionType.ChatToolCallComplete
					? [[channel, action.toolCallId, action.result.success, action.result.error?.code]]
					: []),
			}, {
				invocationsBeforeClaim: 0,
				invocations: [[call.toolCallId, sessionResource.toString(), sessionResource.toString()]],
				completions: [[chat, call.toolCallId, true, undefined], [unobservedChat, 'unclaimed-tool', false, 'clientUnavailable']],
			});
		}));

		// Two sibling resources (default chat + peer chat) share one backend
		// session and therefore one session-level `inputNeeded` queue. Opening
		// each used to install its own watcher, so a single client-tool request
		// was invoked once per open resource — running real side effects N
		// times. The watcher is now ref-counted per backend session, so it
		// executes exactly once no matter how many siblings are open.
		async function openSiblingResourcesWithClaimedClientTool(
			handler: AgentHostSessionHandler,
			connection: MockAgentHostConnection,
			peerFirst = false,
			toolInPeer = false,
			prepareTools = false,
		): Promise<{ sessionResource: URI; peerResource: URI; chat: string; closeFirst: () => void }> {
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const peerResource = URI.from({ scheme: 'agent-host-copilot', path: '/session-1', fragment: 'peer-1' });
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const peerChat = buildChatUri(backendSession, 'peer-1');
			const chat = toolInPeer ? peerChat : buildDefaultChatUri(backendSession);
			const summary: SessionSummary = {
				resource: backendSession,
				provider: 'copilot',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: '2025-01-01T00:00:00.000Z',
				modifiedAt: '2025-01-01T00:00:00.000Z',
			};

			// Advertise the peer chat so the sibling resource resolves and
			// installs its own turn/inputNeeded watchers against the shared
			// backend session.
			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionChatAdded,
				summary: createDefaultChatSummary(summary, peerChat),
			} as SessionAction);

			connection.applySessionAction(URI.parse(chat), chatTurnStarted('turn-1', 'run the task', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(chat), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'client-tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(URI.parse(chat), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: 'client-tool-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			// Only the chat carrying the tool call claims it; the other observer renders an empty chat.
			let closeFirst: (() => void) | undefined;
			for (const resource of peerFirst ? [peerResource, sessionResource] : [sessionResource, peerResource]) {
				const session = disposables.add(await handler.provideChatSessionContent(resource, CancellationToken.None));
				closeFirst ??= () => session.dispose();
				if (prepareTools) {
					assert.ok(session.prepareForClientTools);
					await session.prepareForClientTools(CancellationToken.None);
				}
			}

			applyRunningClientExecution(connection, chat, 'turn-1', {
				toolCallId: 'client-tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
			});
			await timeout(5001);
			return { sessionResource, peerResource, chat, closeFirst: closeFirst! };
		}

		for (const peerFirst of [false, true]) {
			test(`closing the watcher creator preserves the surviving sibling's session tool precedence (peer first: ${peerFirst})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const root = URI.parse('agent-host-copilot:/session-1');
				const peer = root.with({ fragment: 'peer-1' });
				const appTool: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.colliding', toolReferenceName: undefined, sessionResource: root };
				const { handler, connection, toolsService, activeClientService, appTools, appToolsBySession } = createHandlerWithMocks(disposables, [testRunTaskTool, appTool]);
				appToolsBySession.set(root, new Map([['runTask', appTool]]));
				appTools.set([{ name: 'runTask', title: 'App Task' }], undefined);
				activeClientService.setSessionTools(root, [testRunTaskTool.id]);
				activeClientService.setSessionTools(peer, [testRunTaskTool.id]);
				const { closeFirst } = await openSiblingResourcesWithClaimedClientTool(handler, connection, peerFirst, false, true);
				closeFirst();
				const backend = AgentSession.uri('copilot', 'session-1').toString();
				const survivingChat = peerFirst ? buildDefaultChatUri(backend) : buildChatUri(backend, 'peer-1');
				applyRunningClientExecution(connection, survivingChat, 'turn-after-close', {
					toolCallId: 'after-close', toolName: 'runTask', displayName: 'Run Task', invocationMessage: 'Run Task', toolInput: '{}',
				});
				await timeout(5001);
				assert.deepStrictEqual({
					published: connection.dispatchedActions.flatMap(({ action }) => action.type === ActionType.SessionActiveClientSet
						? action.activeClient.tools.filter(tool => tool.name === 'runTask').map(tool => tool.title) : []).at(-1),
					invoked: toolsService.invokedToolCalls.map(call => ({ id: call.toolId, scope: call.toolSessionResource?.toString() })),
				}, {
					published: 'Run Task',
					invoked: [
						{ id: testRunTaskTool.id, scope: root.toString() },
						{ id: testRunTaskTool.id, scope: root.toString() },
					],
				});
			}));
		}

		test('two sibling resources on one backend session execute a client tool exactly once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			await openSiblingResourcesWithClaimedClientTool(handler, connection);

			assert.deepStrictEqual({
				invocations: toolsService.invokedToolCalls.filter(invocation => invocation.chatStreamToolCallId === 'client-tool-1').length,
			}, {
				invocations: 1,
			});
		}));

		test('a claimed client tool executes with the claiming observer\'s session resource as context', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const { sessionResource } = await openSiblingResourcesWithClaimedClientTool(handler, connection);

			assert.deepStrictEqual(
				toolsService.invokedToolCalls
					.filter(invocation => invocation.chatStreamToolCallId === 'client-tool-1')
					.map(invocation => ({ session: invocation.context?.sessionResource.toString(), chatRequestId: invocation.chatRequestId, invocationRequestId: invocation.context?.requestId })),
				[{ session: sessionResource.toString(), chatRequestId: 'turn-1', invocationRequestId: 'turn-1' }],
			);
		}));

		test('routes an app tool consistently when a sibling owns the watcher and a different chat renders it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const root = URI.parse('agent-host-copilot:/session-1');
			const rootTool: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.root', toolReferenceName: undefined, sessionResource: root };
			const peerTool: IToolData = { ...rootTool, id: 'mcpApp.tool.peer' };
			const { handler, connection, toolsService, appToolsBySession } = createHandlerWithMocks(disposables, [rootTool, peerTool]);
			appToolsBySession.set(root, new Map([['runTask', rootTool]]));
			appToolsBySession.set(root.with({ fragment: 'peer-1' }), new Map([['runTask', peerTool]]));
			await openSiblingResourcesWithClaimedClientTool(handler, connection, true);
			assert.deepStrictEqual({
				invoked: toolsService.invokedToolCalls.map(call => ({ id: call.toolId, context: call.context?.sessionResource.toString(), scope: call.toolSessionResource?.toString() })),
				begun: toolsService.begunToolCallOptions.map(call => ({ scope: call.toolSessionResource?.toString(), presentation: call.sessionResource })),
				rendered: toolsService.begunToolCalls.map(call => call.toolId),
			}, {
				invoked: [{ id: rootTool.id, context: root.toString(), scope: root.toString() }],
				begun: [{ scope: root.toString(), presentation: undefined }],
				rendered: [rootTool.id],
			});
		}));

		test('keeps canonical app ownership separate from the sibling rendering context', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const root = URI.parse('agent-host-copilot:/session-1');
			const appTool: IToolData = { ...testRunTaskTool, id: 'mcpApp.tool.sibling', toolReferenceName: undefined, sessionResource: root };
			const { handler, connection, toolsService, appToolsBySession } = createHandlerWithMocks(disposables, [appTool]);
			appToolsBySession.set(root, new Map([['runTask', appTool]]));
			const { peerResource } = await openSiblingResourcesWithClaimedClientTool(handler, connection, false, true);
			assert.deepStrictEqual({
				invoked: toolsService.invokedToolCalls.map(call => ({ id: call.toolId, context: call.context?.sessionResource.toString(), scope: call.toolSessionResource?.toString() })),
				begun: toolsService.begunToolCallOptions.map(call => ({ scope: call.toolSessionResource?.toString(), presentation: call.sessionResource })),
			}, {
				invoked: [{ id: appTool.id, context: peerResource.toString(), scope: root.toString() }],
				begun: [{ scope: root.toString(), presentation: undefined }],
			});
		}));

		test('parallel background chats retain client tool context when their snapshots include optimistic turn starts', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testConfirmTool]);
			const contexts: string[] = [];
			let clientSeq = 0;
			let serverSeq = 0;

			for (const index of [1, 2, 3]) {
				const backendSession = AgentSession.uri('copilot', `session-${index}`);
				const sessionResource = URI.from({ scheme: 'agent-host-copilot', path: `/session-${index}` });
				const chat = buildDefaultChatUri(backendSession.toString());
				connection.applySessionAction(backendSession, { type: ActionType.SessionTitleChanged, title: 'Test' });
				const subscription = disposables.add(new ChatStateSubscription(chat, connection.clientId, () => ++clientSeq, () => { }));
				disposables.add(subscription.onDidChange(state => connection.setChatState(chat, state)));
				await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
				contexts.push(sessionResource.toString());

				const initial = createChatState({
					resource: chat,
					title: 'Test',
					status: SessionStatus.Idle,
					modifiedAt: '2025-01-01T00:00:00.000Z',
				});
				const start = chatTurnStarted(`turn-${index}`, 'reply to origin', '2025-01-01T00:00:00.000Z');
				if (index === 1) {
					subscription.handleSnapshot(initial, serverSeq);
				}
				const startSeq = subscription.applyOptimistic(start);
				subscription.receiveEnvelope({
					channel: chat,
					action: start,
					serverSeq: ++serverSeq,
					origin: { clientId: connection.clientId, clientSeq: startSeq },
				});
				if (index !== 1) {
					subscription.handleSnapshot(chatReducer(initial, start, () => { }), serverSeq);
				}

				const toolCallId = `tool-${index}`;
				subscription.receiveEnvelope({
					channel: chat,
					serverSeq: ++serverSeq,
					origin: undefined,
					action: {
						type: ActionType.ChatToolCallStart,
						turnId: start.turnId,
						toolCallId,
						toolName: testConfirmTool.toolReferenceName!,
						displayName: testConfirmTool.displayName,
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					},
				});
				subscription.receiveEnvelope({
					channel: chat,
					serverSeq: ++serverSeq,
					origin: undefined,
					action: chatToolCallReady(start.turnId, toolCallId, 'Reply', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }),
				});
				applyRunningClientExecution(connection, chat, start.turnId, {
					toolCallId,
					toolName: testConfirmTool.toolReferenceName!,
					displayName: testConfirmTool.displayName,
					invocationMessage: 'Reply',
					toolInput: '{}',
				}, backendSession);
			}
			await timeout(UNOBSERVED_CLIENT_TOOL_GRACE_MS + 1);

			assert.deepStrictEqual({
				contexts: toolsService.invokedToolCalls.map(invocation => invocation.context?.sessionResource.toString()),
				declines: connection.dispatchedActions.filter(entry =>
					entry.action.type === ActionType.ChatToolCallComplete
					&& entry.action.result.error?.code === 'clientUnavailable').length,
			}, {
				contexts,
				declines: 0,
			});
		}));

		test('denies an unclaimed confirmable client tool after the grace window without executing it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testConfirmTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const subagentChat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);

			// A tool that might ask for confirmation, with no observer to render
			// it: running headlessly would pop a modal nobody could answer, so
			// the watcher waits and then denies once the grace window expires.
			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'execution-1',
					kind: SessionInputRequestKind.ToolClientExecution,
					chat: subagentChat,
					turnId: 'subagent-turn-1',
					clientId: connection.clientId,
					toolCall: {
						status: ToolCallStatus.Running,
						toolCallId: 'client-tool-1',
						toolName: 'deleteAll',
						displayName: 'Delete Everything',
						invocationMessage: 'Delete everything',
						toolInput: '{}',
						confirmed: ToolCallConfirmationReason.UserAction,
						contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
					},
				},
			});
			await timeout(5001);

			assert.deepStrictEqual({
				invocations: toolsService.invokedToolCalls.filter(invocation => invocation.chatStreamToolCallId === 'client-tool-1').length,
				denial: connection.dispatchedActions.find(entry =>
					entry.channel === subagentChat
					&& entry.action.type === ActionType.ChatToolCallComplete
					&& entry.action.toolCallId === 'client-tool-1')?.action,
			}, {
				invocations: 0,
				denial: {
					type: ActionType.ChatToolCallComplete,
					turnId: 'subagent-turn-1',
					toolCallId: 'client-tool-1',
					result: {
						success: false,
						pastTenseMessage: 'Couldn\'t run Delete Everything',
						error: {
							message: 'Delete Everything cannot run without a live chat request.',
							code: 'clientUnavailable',
						},
					},
				},
			});
		}));

		test('does not run foreign or already-resolved client tools', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { handler, connection } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const subagentChat = buildSubagentChatUri(backendSession, 'task-call-1');
			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			const request = {
				id: 'execution-1',
				kind: SessionInputRequestKind.ToolClientExecution,
				chat: subagentChat,
				turnId: 'subagent-turn-1',
				clientId: 'other-client',
				toolCall: {
					status: ToolCallStatus.Running,
					toolCallId: 'client-tool-1',
					toolName: 'runTask',
					displayName: 'Run Task',
					invocationMessage: 'Run Task',
					toolInput: '{"task":"build"}',
					confirmed: ToolCallConfirmationReason.NotNeeded,
					contributor: { kind: ToolCallContributorKind.Client, clientId: 'other-client' },
				},
			} as const;
			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request,
			});
			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededSet,
				request: { ...request, id: 'execution-2', clientId: connection.clientId },
			});
			connection.applySessionAction(URI.parse(backendSession), {
				type: ActionType.SessionInputNeededRemoved,
				id: 'execution-2',
			});
			await timeout(5001);

			assert.strictEqual(connection.dispatchedActions.some(entry => entry.action.type === ActionType.ChatToolCallComplete), false);
		}));

		test('invokes a client tool inside a subagent session and dispatches completion against the subagent URI', async () => {
			// Regression: a client-provided tool running inside a subagent
			// must be invoked locally (the renderer owns the tool
			// implementation, not the agent host). Before the fix, the
			// renderer skipped local invocation for subagent tool calls,
			// leaving the subagent's deferred unresolved. After the fix the
			// tool is invoked locally and the ChatToolCallComplete is
			// dispatched against the subagent session URI — the agent then
			// resolves it back to the parent session that owns the deferred.
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const parentToolCallId = 'tc-parent-task';
			const subagentChat = buildSubagentChatUri(backendSession, parentToolCallId);

			// Parent turn with a `task` tool that spawns a subagent.
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'do work', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatToolCallStart('turn-1', parentToolCallId, 'task', 'Task', { _meta: { toolKind: 'subagent' } }));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: parentToolCallId,
				invocationMessage: 'Spawning subagent',
				toolInput: '{}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallContentChanged,
				turnId: 'turn-1',
				toolCallId: parentToolCallId,
				content: [{ type: ToolResultContentType.Subagent, resource: subagentChat, title: 'Subagent' }],
			});

			// Subagent turn carrying a client-provided tool call (toolClientId
			// matches the renderer's clientId so the renderer owns the
			// invocation).
			connection.applySessionAction(URI.parse(subagentChat), chatTurnStarted('sub-turn-1', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat), {
				type: ActionType.ChatToolCallStart,
				turnId: 'sub-turn-1',
				toolCallId: 'inner-tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(URI.parse(subagentChat), {
				type: ActionType.ChatToolCallReady,
				turnId: 'sub-turn-1',
				toolCallId: 'inner-tool-call-1',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, subagentChat, 'sub-turn-1', {
				toolCallId: 'inner-tool-call-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			await timeout(0);
			await timeout(0);

			// The inner client tool must have been invoked locally — without
			// the fix the renderer would skip subagent client-tool setup and
			// `invokedToolCalls` would be empty for the inner call.
			const innerInvocation = toolsService.invokedToolCalls.find(call => call.callId === 'inner-tool-call-1');
			assert.ok(innerInvocation, 'inner client tool inside the subagent should be invoked locally');
			assert.strictEqual(innerInvocation!.toolId, 'vscode.runTask');
			assert.deepStrictEqual(innerInvocation!.parameters, { task: 'build' });

			// The completion must be dispatched against the subagent session
			// URI (the agent will then resolve it to the parent session that
			// owns the SDK deferred).
			const completionEntry = connection.dispatchedActions.find(entry =>
				isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'inner-tool-call-1'
			);
			assert.ok(completionEntry, 'completion for the inner client tool should be dispatched');
			assert.strictEqual(
				completionEntry.channel.toString(),
				subagentChat,
				'completion should target the subagent default chat URI'
			);
		});

		test('observes child tools from a client-provided delegated task', async () => {
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testSubagentTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const parentToolCallId = 'client-task-1';
			const subagentChat = buildSubagentChatUri(backendSession, parentToolCallId);

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'delegate work', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: parentToolCallId,
				toolName: 'task',
				displayName: 'Delegated Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
				_meta: { toolKind: 'subagent', subagentChatUri: subagentChat },
			});

			const session = await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			await timeout(0);
			const parentInvocation = toolsService.begunToolCalls.find(part => part.toolCallId === parentToolCallId);
			assert.strictEqual(parentInvocation?.toolSpecificData?.kind, 'subagent');

			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady,
				turnId: 'turn-1',
				toolCallId: parentToolCallId,
				invocationMessage: 'Delegating task',
				toolInput: '{}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			// The delegated `task` tool is client-contributed, so the watcher
			// runs it locally; invoking it is what prepares the subagent
			// container (mock sets the `Prepared delegated task` description).
			applyRunningClientExecution(connection, buildDefaultChatUri(backendSession), 'turn-1', {
				toolCallId: parentToolCallId,
				toolName: 'task',
				displayName: 'Delegated Task',
				invocationMessage: 'Delegating task',
				toolInput: '{}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			await timeout(0);
			connection.applySessionAction(URI.parse(subagentChat), chatTurnStarted('sub-turn-1', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat), chatToolCallStart('sub-turn-1', 'child-tool-1', 'bash', 'Bash'));
			connection.applySessionAction(URI.parse(subagentChat), {
				type: ActionType.ChatToolCallReady,
				turnId: 'sub-turn-1',
				toolCallId: 'child-tool-1',
				invocationMessage: 'Inspecting changes',
				toolInput: '{}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			await timeout(0);
			await timeout(0);

			const progress = (session as unknown as { progressObs: { get(): IChatProgress[] } }).progressObs.get();
			const childInvocations = progress.filter((part): part is ChatToolInvocation =>
				part instanceof ChatToolInvocation && part.toolCallId === 'child-tool-1');
			assert.deepStrictEqual({
				parent: parentInvocation?.toolSpecificData,
				childCount: childInvocations.length,
				childSubAgentInvocationId: childInvocations[0]?.subAgentInvocationId,
			}, {
				parent: {
					kind: 'subagent',
					hasStarted: true,
					description: 'Prepared delegated task',
					agentName: undefined,
					chatResource: subagentChat,
					isChatAvailable: true,
					isActive: true,
					isError: false,
					startedAt: Date.parse('2025-01-01T00:00:00.000Z'),
					duration: undefined,
				},
				childCount: 1,
				childSubAgentInvocationId: parentToolCallId,
			});
		});

		test('invokes a client tool inside a nested (level-2) subagent and groups it under the root', async () => {
			// Regression: a subagent spawned by another subagent was not
			// observed (observation stopped at the first level), so a client
			// tool deep in the tree never ran. With recursive observation the
			// level-2 client tool is invoked locally, its completion is
			// dispatched against the level-2 subagent chat, and it is grouped
			// under the ROOT subagent invocation so the renderer nests the
			// whole tree under one container.
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const rootToolCallId = 'tc-l1-task';
			const nestedToolCallId = 'tc-l2-task';
			const subagentChat1 = buildSubagentChatUri(backendSession, rootToolCallId);
			const subagentChat2 = buildSubagentChatUri(backendSession, nestedToolCallId);

			// Default turn spawns the level-1 subagent.
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'do work', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatToolCallStart('turn-1', rootToolCallId, 'task', 'Task', { _meta: { toolKind: 'subagent' } }));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady, turnId: 'turn-1',
				toolCallId: rootToolCallId, invocationMessage: 'Spawning subagent', toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallContentChanged, turnId: 'turn-1',
				toolCallId: rootToolCallId, content: [{ type: ToolResultContentType.Subagent, resource: subagentChat1, title: 'Subagent L1' }],
			});

			// Level-1 subagent spawns the level-2 subagent.
			connection.applySessionAction(URI.parse(subagentChat1), chatTurnStarted('sub-turn-1', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat1), chatToolCallStart('sub-turn-1', nestedToolCallId, 'task', 'Task', { _meta: { toolKind: 'subagent' } }));
			connection.applySessionAction(URI.parse(subagentChat1), {
				type: ActionType.ChatToolCallReady, turnId: 'sub-turn-1',
				toolCallId: nestedToolCallId, invocationMessage: 'Spawning nested subagent', toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			connection.applySessionAction(URI.parse(subagentChat1), {
				type: ActionType.ChatToolCallContentChanged, turnId: 'sub-turn-1',
				toolCallId: nestedToolCallId, content: [{ type: ToolResultContentType.Subagent, resource: subagentChat2, title: 'Subagent L2' }],
			});

			// Level-2 subagent runs a client-provided tool.
			connection.applySessionAction(URI.parse(subagentChat2), chatTurnStarted('sub-turn-2', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat2), {
				type: ActionType.ChatToolCallStart, turnId: 'sub-turn-2',
				toolCallId: 'deep-tool-call', toolName: 'runTask', displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(URI.parse(subagentChat2), {
				type: ActionType.ChatToolCallReady, turnId: 'sub-turn-2',
				toolCallId: 'deep-tool-call', invocationMessage: 'Run Task', toolInput: '{"task":"build"}', confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, subagentChat2, 'sub-turn-2', {
				toolCallId: 'deep-tool-call',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			await connection.whenDispatched(e => isChatAction(e.action) && e.action.type === ActionType.ChatToolCallComplete && e.action.toolCallId === 'deep-tool-call');

			const deepInvocation = toolsService.invokedToolCalls.find(call => call.callId === 'deep-tool-call');
			assert.ok(deepInvocation, 'client tool inside a nested subagent should be invoked locally');
			assert.deepStrictEqual(deepInvocation!.parameters, { task: 'build' });

			const completionEntry = connection.dispatchedActions.find(entry =>
				isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'deep-tool-call'
			);
			assert.ok(completionEntry, 'completion for the nested client tool should be dispatched');
			assert.strictEqual(completionEntry.channel.toString(), subagentChat2, 'completion should target the level-2 subagent chat URI');

			const deepBegun = toolsService.begunToolCalls.find(c => c.toolCallId === 'deep-tool-call');
			assert.strictEqual(deepBegun?.subAgentInvocationId, rootToolCallId, 'descendant tools should be grouped under the root subagent invocation');
		});

		test('observes a nested subagent without a discovery content block (agent-host misroutes it)', async () => {
			// Regression for the logged stall: the agent host emits the
			// subagent-discovery `ChatToolCallContentChanged` block on the
			// top-level chat rather than the immediate parent subagent chat
			// (the `subagent_started` signal carries no parent tool call id),
			// so a nested subagent's parent chat only ever sees
			// start + ready (Running) with `_meta.toolKind === 'subagent'`.
			// Observation must therefore proceed from `_meta` alone — without
			// it the level-2 subagent (and its client tool) is never observed
			// and the session hangs in "Input Needed" with nothing to act on.
			const { handler, connection, toolsService } = createHandlerWithMocks(disposables, [testRunTaskTool]);
			const sessionResource = URI.parse('agent-host-copilot:/session-1');
			const backendSession = AgentSession.uri('copilot', 'session-1').toString();
			const rootToolCallId = 'tc-l1-task';
			const nestedToolCallId = 'tc-l2-task';
			const subagentChat1 = buildSubagentChatUri(backendSession, rootToolCallId);
			const subagentChat2 = buildSubagentChatUri(backendSession, nestedToolCallId);

			// Default turn spawns the level-1 subagent (no content block).
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatTurnStarted('turn-1', 'do work', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), chatToolCallStart('turn-1', rootToolCallId, 'task', 'Task', { _meta: { toolKind: 'subagent' } }));
			connection.applySessionAction(URI.parse(buildDefaultChatUri(backendSession)), {
				type: ActionType.ChatToolCallReady, turnId: 'turn-1',
				toolCallId: rootToolCallId, invocationMessage: 'Spawning subagent', toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			// Level-1 subagent spawns the level-2 subagent (no content block).
			connection.applySessionAction(URI.parse(subagentChat1), chatTurnStarted('sub-turn-1', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat1), chatToolCallStart('sub-turn-1', nestedToolCallId, 'task', 'Task', { _meta: { toolKind: 'subagent' } }));
			connection.applySessionAction(URI.parse(subagentChat1), {
				type: ActionType.ChatToolCallReady, turnId: 'sub-turn-1',
				toolCallId: nestedToolCallId, invocationMessage: 'Spawning nested subagent', toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			// Level-2 subagent runs a client-provided tool.
			connection.applySessionAction(URI.parse(subagentChat2), chatTurnStarted('sub-turn-2', '', '2025-01-01T00:00:00.000Z'));
			connection.applySessionAction(URI.parse(subagentChat2), {
				type: ActionType.ChatToolCallStart, turnId: 'sub-turn-2',
				toolCallId: 'deep-tool-call', toolName: 'runTask', displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: connection.clientId },
			});
			connection.applySessionAction(URI.parse(subagentChat2), {
				type: ActionType.ChatToolCallReady, turnId: 'sub-turn-2',
				toolCallId: 'deep-tool-call', invocationMessage: 'Run Task', toolInput: '{"task":"build"}', confirmed: ToolCallConfirmationReason.NotNeeded,
			});

			await handler.provideChatSessionContent(sessionResource, CancellationToken.None);
			applyRunningClientExecution(connection, subagentChat2, 'sub-turn-2', {
				toolCallId: 'deep-tool-call',
				toolName: 'runTask',
				displayName: 'Run Task',
				invocationMessage: 'Run Task',
				toolInput: '{"task":"build"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
			});
			await connection.whenDispatched(e => isChatAction(e.action) && e.action.type === ActionType.ChatToolCallComplete && e.action.toolCallId === 'deep-tool-call');

			const deepInvocation = toolsService.invokedToolCalls.find(call => call.callId === 'deep-tool-call');
			assert.ok(deepInvocation, 'client tool inside a content-block-less nested subagent should still be invoked locally');
			assert.deepStrictEqual(deepInvocation!.parameters, { task: 'build' });

			const completionEntry = connection.dispatchedActions.find(entry =>
				isChatAction(entry.action)
				&& entry.action.type === ActionType.ChatToolCallComplete
				&& entry.action.toolCallId === 'deep-tool-call'
			);
			assert.ok(completionEntry, 'completion for the nested client tool should be dispatched');
			assert.strictEqual(completionEntry.channel.toString(), subagentChat2, 'completion should target the level-2 subagent chat URI');
		});
	});

	test('withholds semantic_search from Copilot sessions when signed out without anonymous access', () => {
		const tools = observableValue<readonly IToolData[]>('tools', [
			{
				id: CLIENT_SEMANTIC_SEARCH_TOOL_ID,
				displayName: 'Semantic Search',
				modelDescription: 'Search codebase',
				source: { type: 'internal', label: 'Built-In' },
				toolReferenceName: 'codebase',
			},
			{
				id: 'other_tool',
				displayName: 'Other Tool',
				modelDescription: 'Other',
				source: { type: 'internal', label: 'Built-In' },
				toolReferenceName: 'other',
			},
		]);
		const toolSet = {
			id: 'test-set',
			referenceName: 'test-set',
			displayName: 'Test Set',
			icon: { id: 'tools' },
			source: { type: 'internal', label: 'Built-In' },
			getTools: () => tools.get(),
		} as unknown as IToolSet;
		const toolSets = observableValue<Iterable<IToolSet>>('toolSets', [toolSet]);
		const enablement = observableValue<IToolEnablementState>('enablement', {
			toolSets: new Map([['test-set', true]]),
			tools: new Map([
				[CLIENT_SEMANTIC_SEARCH_TOOL_ID, true],
				['other_tool', true],
			]),
		});
		const entitlementObs = observableValue<ChatEntitlement>('entitlement', ChatEntitlement.Unknown);
		const anonymousObs = observableValue<boolean>('anonymous', false);

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFileService, TestFileService);
		instantiationService.stub(IAgentHostFileSystemService, {
			ensureSyncedCustomizationProvider: () => { },
		});
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUriBiasedIgnorePathCase;
		});
		instantiationService.stub(IConfigurationService, { getValue: () => false, onDidChangeConfiguration: Event.None } as Partial<IConfigurationService>);
		instantiationService.stub(IConfigurationResolverService, {} as Partial<IConfigurationResolverService>);
		instantiationService.stub(IWorkbenchEnvironmentService, {});
		instantiationService.stub(IPromptsService, new class extends mock<IPromptsService>() {
			override readonly onDidChangeCustomAgents = Event.None;
			override readonly onDidChangeSlashCommands = Event.None;
			override readonly onDidChangeSkills = Event.None;
			override readonly onDidChangeInstructions = Event.None;
			override getDisabledPromptFiles() { return new ResourceSet(); }
			override async listPromptFilesForStorage() { return []; }
		}());
		instantiationService.stub(IAgentPluginService, { plugins: observableValue('plugins', []) });
		instantiationService.stub(IMcpService, {
			servers: observableValue('mcpServers', []),
			lazyCollectionState: observableValue('mcpLazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
			enablementModel: new class extends mock<IEnablementModel>() {
				override readProfileEnabled() { return true; }
			}(),
		});
		instantiationService.stub(IMcpWorkbenchService, {
			local: [],
			onChange: Event.None,
			whenInitialLocalMcpServersLoaded: Promise.resolve(),
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService);
		instantiationService.stub(ILanguageModelToolsService, {
			observeTools: () => tools,
			toolSets,
			getTool: id => tools.get().find(tool => tool.id === id),
			createFullReferenceNameResolver: () => tool => tool.id,
		} as Partial<ILanguageModelToolsService> as ILanguageModelToolsService);
		instantiationService.stub(IAgentHostToolSetEnablementService, {
			observe: () => enablement,
			getState: () => enablement.get(),
			setToolSetEnabled: () => { },
			setToolEnabled: () => { },
		});
		instantiationService.stub(IChatEntitlementService, Object.assign(new TestChatEntitlementService(), {
			entitlementObs,
			anonymousObs,
		}));

		const service = disposables.add(instantiationService.createInstance(AgentHostActiveClientService));
		const scope = disposables.add(service.acquireScope('agent-host-copilotcli', [URI.file('/workspace')]));

		assert.deepStrictEqual(scope.tools.get().map(t => t.name), ['other']);

		entitlementObs.set(ChatEntitlement.Free, undefined);
		assert.deepStrictEqual(scope.tools.get().map(t => t.name), [SEMANTIC_SEARCH_TOOL_NAME, 'other']);

		entitlementObs.set(ChatEntitlement.Unknown, undefined);
		assert.deepStrictEqual(scope.tools.get().map(t => t.name), ['other']);

		anonymousObs.set(true, undefined);
		assert.deepStrictEqual(scope.tools.get().map(t => t.name), [SEMANTIC_SEARCH_TOOL_NAME, 'other']);
	});
});
