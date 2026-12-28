/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IChatSuggestedRequestService } from '../../../../contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { ChatSuggestedRequestService } from '../../../../contrib/chat/browser/sessionObserver/chatSuggestedRequestService.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CodeEditorWidget, ICodeEditorWidgetOptions } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IVoiceModeOnboardingService } from '../../../../contrib/agentsVoice/browser/voiceModeOnboarding.js';
import { IChatInputNotificationService } from '../../../../contrib/chat/browser/widget/input/chatInputNotificationService.js';
import { IDictationOnboardingService } from '../../../../contrib/chat/browser/speechToText/dictationOnboarding.js';
import { ChatSpeechToTextState, IChatSpeechToTextService } from '../../../../contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { IChatInputNoticeHubService } from '../../../../contrib/chat/browser/widget/input/chatInputNoticeHub.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IChatWidgetService, IChatAccessibilityService } from '../../../../contrib/chat/browser/chat.js';
import { IChatContextPickService } from '../../../../contrib/chat/browser/attachments/chatContextPickService.js';
import { IChatUserImageAttachmentService } from '../../../../contrib/chat/browser/attachments/chatUserImageAttachments.js';
import { IChatAttachmentResolveService } from '../../../../contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { IChatAttachmentWidgetRegistry } from '../../../../contrib/chat/browser/attachments/chatAttachmentWidgetRegistry.js';
import { IChatContextService } from '../../../../contrib/chat/browser/contextContrib/chatContextService.js';
import { IChatImageCarouselService } from '../../../../contrib/chat/browser/chatImageCarouselService.js';
import { IChatTipService } from '../../../../contrib/chat/browser/chatTipService.js';
import { ChatAgentLocation } from '../../../../contrib/chat/common/constants.js';
import { IChatService } from '../../../../contrib/chat/common/chatService/chatService.js';
import { IChatSessionsService } from '../../../../contrib/chat/common/chatSessionsService.js';
import { IChatModeService, ChatMode } from '../../../../contrib/chat/common/chatModes.js';
import { ILanguageModelsService } from '../../../../contrib/chat/common/languageModels.js';
import { IChatAgentService } from '../../../../contrib/chat/common/participants/chatAgents.js';
import { IChatSlashCommandService } from '../../../../contrib/chat/common/participants/chatSlashCommands.js';
import { ILanguageModelToolsService } from '../../../../contrib/chat/common/tools/languageModelToolsService.js';
import { IChatArtifacts, IChatArtifactsService, IArtifactSourceGroup } from '../../../../contrib/chat/common/tools/chatArtifactsService.js';
import { IChatTodoListService } from '../../../../contrib/chat/common/tools/chatTodoListService.js';
import { IChatDebugService } from '../../../../contrib/chat/common/chatDebugService.js';
import { ChatOpenDiagnosticsService, IChatOpenDiagnosticsService } from '../../../../contrib/chat/common/chatOpenDiagnosticsService.js';
import { IPromptsService } from '../../../../contrib/chat/common/promptSyntax/service/promptsService.js';
import { IChatWidgetHistoryService } from '../../../../contrib/chat/common/widget/chatWidgetHistoryService.js';
import { CHAT_DEFAULT_MAX_CONTENT_WIDTH, IChatLayoutService } from '../../../../contrib/chat/common/widget/chatLayoutService.js';
import { IAgentSessionsService } from '../../../../contrib/chat/browser/agentSessions/agentSessionsService.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { AgentHostConnectionsService } from '../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostEnablementService } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IRemoteAgentHostService, NullRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import { RootState } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostNewSessionFolderService } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { IAgentHostCustomizationService } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { TestPathService, TestRemoteAgentService } from '../../workbenchTestServices.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { IWorkspaceContextService, IWorkspace } from '../../../../../platform/workspace/common/workspace.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { INotebookDocumentService } from '../../../../services/notebook/common/notebookDocumentService.js';
import { ISCMService } from '../../../../contrib/scm/common/scm.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ISharedWebContentExtractorService } from '../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { IUpdateService, StateType } from '../../../../../platform/update/common/update.js';
import { extUri } from '../../../../../base/common/resources.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { ComponentFixtureContext, createEditorServices, createTextModel, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from '../fixtureUtils.js';
import { InlineChatZoneWidget } from '../../../../contrib/inlineChat/browser/inlineChatZoneWidget.js';
import { ChatModel } from '../../../../contrib/chat/common/model/chatModel.js';
import { IChatEditingService } from '../../../../contrib/chat/common/editing/chatEditingService.js';
import { Target } from '../../../../contrib/chat/common/promptSyntax/promptTypes.js';
import { ICustomizationHarnessService } from '../../../../contrib/chat/common/customizationHarnessService.js';

// Side-effect import: registers InputEditorDecorations into ChatWidget.CONTRIBS
// so the placeholder decoration is rendered.
import '../../../../contrib/chat/browser/widget/input/editor/chatInputEditorContrib.js';

// CSS imports
import '../../../../contrib/inlineChat/browser/media/inlineChat.css';
import '../../../../contrib/chat/browser/widget/media/chat.css';
import '../../../../../editor/contrib/zoneWidget/browser/zoneWidget.css';
import '../../../../../base/browser/ui/codicons/codiconStyles.js';
import { MockChatModeService } from '../../../../contrib/chat/test/common/mockChatModeService.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { ILocalChatAvailabilityService, LocalChatAvailabilityService } from '../../../../contrib/chat/common/localChatAvailability.js';

const SAMPLE_CODE = `import { useState, useEffect } from 'react';

interface User {
	id: number;
	name: string;
	email: string;
}

function useUsers() {
	const [users, setUsers] = useState<User[]>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		fetch('/api/users')
			.then(res => res.json())
			.then(data => {
				setUsers(data);
				setLoading(false);
			});
	}, []);

	return { users, loading };
}

export function UserList() {
	const { users, loading } = useUsers();

	if (loading) {
		return <div>Loading...</div>;
	}

	return (
		<ul>
			{users.map(user => (
				<li key={user.id}>{user.name}</li>
			))}
		</ul>
	);
}
`;

// Register fake menu items once at module scope (not per-render) to avoid
// duplicates when Dark and Light fixtures are rendered simultaneously,
// since MenuRegistry is a global singleton.
MenuRegistry.appendMenuItem(MenuId.ChatEditorInlineExecute, {
	group: 'navigation', order: 1,
	command: { id: 'inlineChat.accept', title: 'Accept' },
});
MenuRegistry.appendMenuItem(MenuId.ChatEditorInlineExecute, {
	group: 'navigation', order: 2,
	command: { id: 'inlineChat.discard', title: 'Discard' },
});
MenuRegistry.appendMenuItem(MenuId.ChatInput, {
	group: 'navigation', order: -1,
	command: { id: 'workbench.action.chat.attachContext', title: '+', icon: Codicon.add },
});
MenuRegistry.appendMenuItem(MenuId.ChatInput, {
	group: 'navigation', order: 3,
	command: { id: 'workbench.action.chat.openModelPicker', title: 'GPT-4.1' },
});
MenuRegistry.appendMenuItem(MenuId.ChatExecute, {
	group: 'navigation', order: 4,
	command: { id: 'workbench.action.chat.submit', title: 'Send', icon: Codicon.newLine },
});

function renderInlineChatZoneWidget({ container, disposableStore, theme, focus }: ComponentFixtureContext, showTerminationCard: boolean): void {
	container.style.width = '600px';
	container.style.height = '700px';
	container.style.border = '1px solid var(--vscode-editorWidget-border)';

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.define(IContextKeyService, ContextKeyService);
			reg.define(IMenuService, MenuService);
			reg.define(IMarkdownRendererService, MarkdownRendererService);
			reg.define(IChatSuggestedRequestService, ChatSuggestedRequestService);
			reg.defineInstance(IRemoteAgentService, new TestRemoteAgentService());

			reg.defineInstance(IAccessibleViewService, new class extends mock<IAccessibleViewService>() {
				declare readonly _serviceBrand: undefined;
				override getOpenAriaHint() { return ''; }
			}());
			reg.defineInstance(IProductService, new class extends mock<IProductService>() {
				override readonly urlProtocol = 'vscode';
			}());
			reg.defineInstance(ILifecycleService, new class extends mock<ILifecycleService>() {
				declare readonly _serviceBrand: undefined;
				override readonly onBeforeShutdown = Event.None;
				override readonly onWillShutdown = Event.None;
				override readonly onDidShutdown = Event.None;
				override readonly onShutdownVeto = Event.None;
			}());

			// Chat services
			reg.defineInstance(IChatService, new class extends mock<IChatService>() {
				override readonly onDidPerformUserAction = Event.None;
				override readonly onDidSubmitRequest = Event.None;
				override readonly requestInProgressObs = observableValue('requestInProgress', false);
				override hasSessions() { return false; }
			}());
			reg.defineInstance(IChatAgentService, new class extends mock<IChatAgentService>() {
				override readonly onDidChangeAgents = Event.None;
				override getAgents() { return []; }
				override getActivatedAgents() { return []; }
			}());
			reg.defineInstance(IChatWidgetService, new class extends mock<IChatWidgetService>() {
				getWidgetBySessionId() { return undefined; }
				override register() { return { dispose() { } }; }
			}());
			reg.defineInstance(IChatAccessibilityService, new class extends mock<IChatAccessibilityService>() {
				override acceptRequest() { }
				override acceptResponse() { }
			}());
			reg.defineInstance(IChatSpeechToTextService, new class extends mock<IChatSpeechToTextService>() {
				override readonly onDidChangeState = Event.None;
				override readonly onDidChangePreparingModel = Event.None;
				override readonly state = ChatSpeechToTextState.Idle;
				override readonly isPreparingModel = false;
			}());
			reg.defineInstance(IChatSlashCommandService, new class extends mock<IChatSlashCommandService>() {
				override readonly onDidChangeCommands = Event.None;
				override getCommands() { return []; }
			}());
			reg.defineInstance(IPromptsService, new class extends mock<IPromptsService>() { }());
			reg.defineInstance(IChatLayoutService, new class extends mock<IChatLayoutService>() {
				override readonly fontFamily = observableValue<string | null>('fontFamily', null);
				override readonly fontSize = observableValue('fontSize', 13);
				override readonly maxContentWidth = observableValue('maxContentWidth', CHAT_DEFAULT_MAX_CONTENT_WIDTH);
			}());
			reg.defineInstance(IChatTipService, new class extends mock<IChatTipService>() {
				override readonly onDidChangeTip = Event.None;
				override resetSession() { }
			}());
			reg.define(IChatOpenDiagnosticsService, ChatOpenDiagnosticsService);
			reg.defineInstance(IChatDebugService, new class extends mock<IChatDebugService>() {
				override readonly onDidAddEvent = Event.None;
				override getEvents() { return []; }
			}());
			reg.defineInstance(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
				override readonly sentimentObs = observableValue('sentiment', { completed: true });
				override readonly anonymousObs = observableValue('anonymous', false);
				override readonly onDidChangeAnonymous = Event.None;
				override readonly onDidChangeEntitlement = Event.None;
				override readonly onDidChangeSentiment = Event.None;
				// A signed-in, set-up user so the model picker renders normally
				// (no Restricted / Sign In state) in this fixture.
				override readonly sentiment = { completed: true };
				override readonly entitlement = ChatEntitlement.Pro;
				override readonly anonymous = false;
				override readonly hasByokModels = false;
				override readonly quotas = {};
				override readonly onDidChangeQuotaRemaining = Event.None;
				override readonly onDidChangeUsageBasedBilling = Event.None;
			}());
			reg.defineInstance(IChatModeService, new MockChatModeService());
			reg.defineInstance(IChatSessionsService, new class extends mock<IChatSessionsService>() {
				override getAllChatSessionContributions() { return []; }
				override readonly onDidChangeSessionOptions = Event.None;
				override readonly onDidChangeOptionGroups = Event.None;
				override readonly onDidChangeAvailability = Event.None;
				override readonly onDidChangeCustomizations = Event.None;
				override readonly onDidChangeContentProviderSchemes = Event.None;
				override readonly onDidChangeItemsProviders = Event.None;
				override readonly onDidChangeSessionItems = Event.None;
				override readonly onDidCommitSession = Event.None;
				override readonly onDidChangeInProgress = Event.None;
				override sessionSupportsFork() { return false; }
				override sessionSupportsSideChat() { return false; }
				override supportsDelegationForSessionType() { return false; }
				override getOptionGroupsForSessionType() { return undefined; }
				override getCustomAgentTargetForSessionType() { return Target.Undefined; }
				override requiresCustomModelsForSessionType() { return false; }
				override supportsAutoModelForSessionType() { return true; }
				override getChatSessionContribution() { return undefined; }
				override getCapabilitiesForSessionType() { return undefined; }
				override getSessionOptions() { return undefined; }
				override hasCustomizationsProvider() { return false; }
			}());
			reg.defineInstance(ILanguageModelsService, new class extends mock<ILanguageModelsService>() {
				override readonly onDidChangeLanguageModels = Event.None;
				override readonly onDidChangeModelVisibility = Event.None;
				override getLanguageModelIds() { return []; }
				override getVendors() { return []; }
			}());
			reg.defineInstance(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() {
				override readonly onDidChangeTools = Event.None;
				override getTools() { return []; }
				override observeTools() { return observableValue('tools', []); }
				override getToolSetsForModel() { return []; }
			}());
			reg.defineInstance(IAgentSessionsService, new class extends mock<IAgentSessionsService>() {
				override getSession() { return undefined; }
				override readonly model = new class extends mock<IAgentSessionsService['model']>() {
					override readonly onDidChangeSessions = Event.None;
				}();
			}());
			reg.defineInstance(IAgentHostService, new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override readonly onDidNotification = Event.None;
				override readonly rootState: IAgentSubscription<RootState> = {
					value: undefined,
					verifiedValue: undefined,
					onDidChange: Event.None,
					onWillApplyAction: Event.None,
					onDidApplyAction: Event.None,
				};
			}());
			reg.defineInstance(IRemoteAgentHostService, new NullRemoteAgentHostService());
			reg.define(IAgentHostConnectionsService, AgentHostConnectionsService);
			reg.defineInstance(IAgentHostUntitledProvisionalSessionService, new class extends mock<IAgentHostUntitledProvisionalSessionService>() {
				override readonly onDidChange = Event.None;
				override get() { return undefined; }
			}());
			reg.defineInstance(IAgentHostSessionWorkingDirectoryResolver, new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() {
				override resolve() { return undefined; }
			}());
			reg.defineInstance(IAgentHostNewSessionFolderService, new class extends mock<IAgentHostNewSessionFolderService>() {
				override readonly onDidChangeFolder = Event.None;
				override getFolder() { return undefined; }
			}());
			reg.defineInstance(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getFolderPickerDecision() { return undefined; }
			}());
			reg.defineInstance(IAgentHostEnablementService, new class extends mock<IAgentHostEnablementService>() {
				override readonly enabled = constObservable(false);
				override readonly managedSandboxEnforced = constObservable(false);
				override readonly managedSandboxAllowsBypass = constObservable(true);
			}());
			reg.define(ILocalChatAvailabilityService, LocalChatAvailabilityService);
			reg.defineInstance(IChatContextService, new class extends mock<IChatContextService>() { }());
			reg.defineInstance(IChatAttachmentWidgetRegistry, new class extends mock<IChatAttachmentWidgetRegistry>() { }());
			reg.defineInstance(IChatAttachmentResolveService, new class extends mock<IChatAttachmentResolveService>() { }());
			reg.defineInstance(IChatImageCarouselService, new class extends mock<IChatImageCarouselService>() { }());
			reg.defineInstance(IChatArtifactsService, new class extends mock<IChatArtifactsService>() {
				override getArtifacts(): IChatArtifacts {
					return new class extends mock<IChatArtifacts>() {
						override readonly artifactGroups = observableValue<readonly IArtifactSourceGroup[]>('artifactGroups', []);
						override setAgentArtifacts() { }
						override clearAgentArtifacts() { }
						override clearSubagentArtifacts() { }
						override migrate() { }
					}();
				}
			}());
			reg.defineInstance(IChatTodoListService, new class extends mock<IChatTodoListService>() {
				override readonly onDidUpdateTodos = Event.None;
				override getTodos() { return []; }
				override setTodos() { }
				override migrateTodos() { }
			}());
			reg.defineInstance(IChatWidgetHistoryService, new class extends mock<IChatWidgetHistoryService>() {
				override getHistory() { return []; }
				override readonly onDidChangeHistory = Event.None;
			}());
			reg.defineInstance(IChatEditingService, new class extends mock<IChatEditingService>() {
				override editingSessionsObs = observableValue('editingSessionsObs', []);
				override getEditingSession() { return undefined; }
			}());
			reg.defineInstance(IChatInputNotificationService, new class extends mock<IChatInputNotificationService>() {
				override readonly onDidChange = Event.None;
				override getActiveNotification() { return undefined; }
				override announceRendered() { }
			}());
			reg.defineInstance(IDictationOnboardingService, new class extends mock<IDictationOnboardingService>() {
				override readonly isVisible = false;
				override registerHost() { return Disposable.None; }
			}());
			reg.defineInstance(IVoiceModeOnboardingService, new class extends mock<IVoiceModeOnboardingService>() {
				override readonly isVisible = false;
				override registerHost() { return Disposable.None; }
			}());
			reg.defineInstance(IChatInputNoticeHubService, new class extends mock<IChatInputNoticeHubService>() {
				override registerHost() { return Disposable.None; }
				override toggleNoticeFocus() { return false; }
			}());
			reg.defineInstance(IChatUserImageAttachmentService, new class extends mock<IChatUserImageAttachmentService>() {
				override readonly onDidAttachImages = Event.None;
				override didAttachImages() { }
			}());
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly onDidChangeSlashCommands = Event.None;
				override readonly onDidChangeCustomAgents = Event.None;
			}());
			reg.defineInstance(IChatContextPickService, new class extends mock<IChatContextPickService>() { }());
			reg.defineInstance(IDecorationsService, new class extends mock<IDecorationsService>() { override readonly onDidChangeDecorations = Event.None; }());
			reg.defineInstance(ITextFileService, new class extends mock<ITextFileService>() { override readonly untitled = new class extends mock<ITextFileService['untitled']>() { override readonly onDidChangeLabel = Event.None; }(); }());
			reg.defineInstance(IFileService, new class extends mock<IFileService>() { override readonly onDidFilesChange = Event.None; override readonly onDidRunOperation = Event.None; }());
			reg.defineInstance(IEditorService, new class extends mock<IEditorService>() { override readonly onDidActiveEditorChange = Event.None; }());
			reg.defineInstance(ISharedWebContentExtractorService, new class extends mock<ISharedWebContentExtractorService>() { }());
			reg.defineInstance(IWorkbenchAssignmentService, new class extends mock<IWorkbenchAssignmentService>() { override async getCurrentExperiments() { return []; } override async getTreatment() { return undefined; } override readonly onDidRefetchAssignments = Event.None; }());
			reg.defineInstance(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
				declare readonly _serviceBrand: undefined;
				override get mainContainer() { return container; }
				override get activeContainer() { return container; }
				override get mainContainerDimension() { return { width: 600, height: 400 }; }
				override get activeContainerDimension() { return { width: 600, height: 400 }; }
				override readonly mainContainerOffset = { top: 0, quickPickTop: 0 };
				override readonly onDidLayoutMainContainer = Event.None;
				override readonly onDidLayoutActiveContainer = Event.None;
				override readonly onDidLayoutContainer = Event.None;
				override readonly onDidChangeActiveContainer = Event.None;
				override readonly onDidAddContainer = Event.None;
				override get containers() { return [container]; }
				override getContainer() { return container; }
				override whenContainerStylesLoaded() { return undefined; }
				override readonly onDidChangePartVisibility = Event.None;
				override readonly onDidChangeWindowMaximized = Event.None;
				override isVisible() { return true; }
			}());
			reg.defineInstance(IViewDescriptorService, new class extends mock<IViewDescriptorService>() { override readonly onDidChangeLocation = Event.None; }());
			reg.defineInstance(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() { override readonly onDidChangeWorkspaceFolders = Event.None; override getWorkspace(): IWorkspace { return testIWorkspace({ id: '', folders: [], configuration: undefined }); } }());
			reg.defineInstance(IExtensionService, new class extends mock<IExtensionService>() { override readonly onDidChangeExtensions = Event.None; }());
			reg.defineInstance(IPathService, new TestPathService());
			reg.defineInstance(IListService, new ListService());
			reg.defineInstance(INotebookDocumentService, new class extends mock<INotebookDocumentService>() { }());
			reg.defineInstance(ISCMService, new class extends mock<ISCMService>() {
				override readonly onDidAddRepository = Event.None;
				override readonly onDidRemoveRepository = Event.None;
				override readonly repositories = [];
				override readonly repositoryCount = 0;
			}());
			reg.defineInstance(IActionWidgetService, new class extends mock<IActionWidgetService>() { override show() { } override hide() { } override get isVisible() { return false; } }());
			reg.defineInstance(IFileDialogService, new class extends mock<IFileDialogService>() { }());
			reg.defineInstance(IUpdateService, new class extends mock<IUpdateService>() { override readonly onStateChange = Event.None; override get state() { return { type: StateType.Uninitialized as const }; } }());
			reg.defineInstance(IUriIdentityService, new class extends mock<IUriIdentityService>() { override readonly extUri = extUri; }());
			// The attachments of the chat input follow the moves of the working copy file service.
			reg.defineInstance(IWorkingCopyFileService, new class extends mock<IWorkingCopyFileService>() {
				override readonly onWillRunWorkingCopyFileOperation = Event.None;
				override readonly onDidRunWorkingCopyFileOperation = Event.None;
				override readonly onDidFailWorkingCopyFileOperation = Event.None;
			}());
		},
	});

	// Configure chat editor settings required by ChatEditorOptions
	const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
	configService.setUserConfiguration('chat', { editor: { fontSize: 14, fontFamily: 'default', fontWeight: 'normal', lineHeight: 0, wordWrap: 'on' } });
	configService.setUserConfiguration('editor', { fontFamily: 'monospace', fontLigatures: false, accessibilitySupport: 'off' });

	const textModel = disposableStore.add(createTextModel(
		instantiationService,
		SAMPLE_CODE,
		URI.parse('inmemory://inline-chat-zone.tsx'),
		'typescriptreact'
	));

	const editor = disposableStore.add(instantiationService.createInstance(
		CodeEditorWidget,
		container,
		{
			automaticLayout: true,
			minimap: { enabled: false },
			lineNumbers: 'on',
			scrollBeyondLastLine: false,
			fontSize: 14,
			cursorBlinking: 'solid',
		},
		{ contributions: [] } satisfies ICodeEditorWidgetOptions
	));

	editor.setModel(textModel);
	focus(editor);

	const zoneWidget = disposableStore.add(instantiationService.createInstance(
		InlineChatZoneWidget,
		{ location: ChatAgentLocation.EditorInline },
		{
			enableWorkingSet: 'implicit',
			enableImplicitContext: false,
			renderInputOnTop: false,
			renderInputToolbarBelowInput: true,
			menus: {
				telemetrySource: 'inlineChatWidget',
				executeToolbar: MenuId.ChatEditorInlineExecute,
				inputSideToolbar: MenuId.ChatEditorInlineInputSide,
			},
			defaultMode: ChatMode.Ask,
		},
		{ editor },
		() => Promise.resolve(),
	));

	// Match what InlineChatController does in the real product so that the
	// inline-chat-2 specific styles (toolbar layout, attachment row sizing) apply.
	zoneWidget.domNode.classList.add('inline-chat-2');

	zoneWidget.show(new Position(10, 1));

	const dummyModel = disposableStore.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.EditorInline, canUseTools: false }));
	zoneWidget.widget.chatWidget.setModel(dummyModel);
	zoneWidget.widget.chatWidget.setInputPlaceholder('Ask Copilot...');

	// Force a relayout after the initial show so that the chat widget's
	// contentHeight (which includes the toolbar row rendered below the input)
	// is fully measured and the zone widget adjusts its height accordingly.
	zoneWidget.updatePositionAndHeight(new Position(10, 1));

	if (showTerminationCard) {
		zoneWidget.showTerminationCard(
			'The agent ran into an issue and stopped. You can review the changes made so far.',
			instantiationService,
		);
	}
}

export default defineThemedFixtureGroup({ path: 'editor/' }, {
	InlineChatZoneWidget: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: true },
		render: (context) => renderInlineChatZoneWidget(context, false),
	}),
	InlineChatZoneWidgetTerminated: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: true },
		render: (context) => renderInlineChatZoneWidget(context, true),
	}),
});
