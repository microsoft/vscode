/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { Dimension } from '../../../../../base/browser/dom.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { assert } from '../../../../../base/common/assert.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IReference } from '../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../base/common/map.js';
import { constObservable, derived, IObservable, observableFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { dirname as dirnameUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { CustomizationMarketplaceMediaType, CustomizationMarketplaceQueryProgressCallback, getCustomizationMarketplaceResourceKey, ICustomizationMarketplaceBrowseSection, ICustomizationMarketplaceBrowseSectionsProgress, ICustomizationMarketplacePage, ICustomizationMarketplaceQuery, ICustomizationMarketplaceResource, ICustomizationMarketplaceService, ICustomizationMarketplaceSourceQuery } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceConfiguration, CustomizationMarketplaceSources } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IConfirmation, IConfirmationResult, IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { PluginFormat } from '../../../../../platform/agentPlugins/common/pluginParsers.js';
import { IAgentCustomizationInstallationConfigurationRequest, IAgentExtensionInventory } from '../../../../../platform/agentHost/common/agent.js';
import { CanvasesEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { IListService, ListService, WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IRequestContext } from '../../../../../base/parts/request/common/request.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IWorkspace, IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IExtensionManifestPropertiesService } from '../../../../services/extensions/common/extensionManifestPropertiesService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IChatWidgetService } from '../../../../contrib/chat/browser/chat.js';
import { IChatService } from '../../../../contrib/chat/common/chatService/chatService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IOutputService } from '../../../../services/output/common/output.js';
import { AbstractVariableResolverService } from '../../../../services/configurationResolver/common/variableResolver.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IWebviewService } from '../../../../contrib/webview/browser/webview.js';
import { IAICustomizationWorkspaceService, AICustomizationManagementSection, AICustomizationScope, AICustomizationScopes, AICustomizationSource, AICustomizationSources } from '../../../../contrib/chat/common/aiCustomizationWorkspaceService.js';
import { customizationSearchMatchesAny, matchesCustomizationSearchQuery } from '../../../../contrib/chat/common/aiCustomizationSearch.js';
import { createCustomizationMarketplaceInstallationSnapshot, CustomizationMarketplaceInstallationTarget, CustomizationMarketplaceInstallState, emptyCustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService, RecordedCustomizationMarketplaceInstallState } from '../../../../contrib/chat/common/customizationMarketplaceInstallService.js';
import { CustomizationMarketplaceInstallService } from '../../../../contrib/chat/browser/aiCustomization/customizationMarketplaceInstallService.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../../contrib/chat/browser/aiCustomization/copilotConnectorsService.js';
import { ICopilotExtensionsService } from '../../../../contrib/chat/browser/aiCustomization/copilotExtensionsService.js';
import { EmbeddedConnectorDetail } from '../../../../contrib/chat/browser/aiCustomization/embeddedConnectorDetail.js';
import { ICustomizationHarnessService, ICustomizationItem, ICustomizationItemProvider, ICustomizationMarketplaceManagementProvider, ICustomizationMcpServerCompatibility, ICustomizationMcpServerMigrationProvider, ICustomizationOrganizationControl, ICustomizationSectionNotice, ICustomizationSourceFolder, IHarnessDescriptor, createVSCodeHarnessDescriptor } from '../../../../contrib/chat/common/customizationHarnessService.js';
import { IChatSessionsService, SessionType } from '../../../../contrib/chat/common/chatSessionsService.js';
import { getChatSessionType, LocalChatSessionUri } from '../../../../contrib/chat/common/model/chatUri.js';
import { CustomizationMigrationType, ICustomizationMigrationService, IMcpServerCustomizationMigrationCandidate } from '../../../../contrib/chat/common/promptSyntax/service/customizationMigrationService.js';
import { ICustomizationMigrationTelemetryService } from '../../../../contrib/chat/common/promptSyntax/service/customizationMigrationTelemetryService.js';
import { CustomizationMigrationService } from '../../../../contrib/chat/browser/aiCustomization/customizationMigrationServiceImpl.js';
import { CustomizationMigrationCategoryId, getCustomizationMigrationCategory } from '../../../../contrib/chat/browser/aiCustomization/customizationMigrationCategories.js';
import { AgentHostMcpServerMigrationProvider } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostMcpServerMigrationProvider.js';
import { IMcpCopilotGlobalConfigurationService } from '../../../../contrib/mcp/common/mcpCopilotGlobalConfigurationService.js';
import { IPromptsService, AgentInstructionFileType, PromptsStorage, IAgentSkill, IChatPromptSlashCommand, IAgentInstructionFile } from '../../../../contrib/chat/common/promptSyntax/service/promptsService.js';
import { IResolvedPromptSourceFolder } from '../../../../contrib/chat/common/promptSyntax/config/promptFileLocations.js';
import { ParsedPromptFile, PromptFileParser } from '../../../../contrib/chat/common/promptSyntax/promptFileParser.js';
import { PromptFileSource, PromptsType } from '../../../../contrib/chat/common/promptSyntax/promptTypes.js';
import { IAgentPluginRepositoryService } from '../../../../contrib/chat/common/plugins/agentPluginRepositoryService.js';
import { IAgentPluginService, IAgentPlugin } from '../../../../contrib/chat/common/plugins/agentPluginService.js';
import { IPluginGitService } from '../../../../contrib/chat/common/plugins/pluginGitService.js';
import { ILanguageModelToolsService, IToolData, IToolSet, ToolDataSource } from '../../../../contrib/chat/common/tools/languageModelToolsService.js';
import { IChatAgentData, IChatAgentService } from '../../../../contrib/chat/common/participants/chatAgents.js';
import { IAgentHostToolSetEnablementService, IToolEnablementState } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { IAgentHostActiveClientService } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { CustomizationInstallationConfigurationService, ICustomizationInstallationConfigurationService } from '../../../../contrib/chat/browser/agentSessions/agentHost/customizationInstallationConfigurationService.js';
import { AgentHostMcpServerApplicability, AgentHostMcpServerDelivery, AgentHostMcpServerEnablementState, AgentHostMcpServerSourceKind, IAgentHostMcpServerSupportSnapshot } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostMcpServerSupport.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../../contrib/extensions/common/extensions.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IPluginMarketplaceService, IMarketplacePlugin, MarketplaceType, PluginSourceKind } from '../../../../contrib/chat/common/plugins/pluginMarketplaceService.js';
import { IMarketplaceReference, MarketplaceReferenceKind } from '../../../../contrib/chat/common/plugins/marketplaceReference.js';
import { IPluginInstallService } from '../../../../contrib/chat/common/plugins/pluginInstallService.js';
import { AICustomizationManagementEditor, CopilotConnectorDetailOpenResult } from '../../../../contrib/chat/browser/aiCustomization/aiCustomizationManagementEditor.js';
import { aiCustomizationManagementSectionRegistry } from '../../../../contrib/chat/browser/aiCustomization/aiCustomizationManagementSectionRegistry.js';
import { IAICustomizationItemSource, IAICustomizationListItem } from '../../../../contrib/chat/browser/aiCustomization/aiCustomizationItemSource.js';
import { AICustomizationItemsModel, IAICustomizationItemsModel, ItemsModelSection } from '../../../../contrib/chat/browser/aiCustomization/aiCustomizationItemsModel.js';
import { IPluginUpdatesService, PluginUpdatesService } from '../../../../contrib/chat/browser/aiCustomization/pluginUpdatesService.js';
import { createWorkbenchMcpServerDetailInput, EmbeddedMcpServerDetail, IMcpServerDetailInput } from '../../../../contrib/chat/browser/aiCustomization/embeddedMcpServerDetail.js';
import { EmbeddedAgentPluginDetail } from '../../../../contrib/chat/browser/aiCustomization/embeddedAgentPluginDetail.js';
import { IHarnessMarketplacePluginItem, IHarnessPluginDetailInput, isHarnessPluginDetailInput, PluginDetailInput } from '../../../../contrib/chat/browser/aiCustomization/customizationHarnessPlugins.js';
import { ContributionEnablementState, isContributionEnabled } from '../../../../contrib/chat/common/enablement.js';
import { ICustomizationHarnessOperations } from '../../../../contrib/chat/common/customizationHarness/customizationHarness.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginEntry } from '../../../../contrib/chat/common/customizationHarness/customizationMarketplaceOperations.js';
import { ICustomizationPlugin, ICustomizationPluginContents, ICustomizationPluginOperations } from '../../../../contrib/chat/common/customizationHarness/customizationPluginOperations.js';
import { AICustomizationManagementEditorInput } from '../../../../contrib/chat/browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { mcpAccessConfig, McpAccessValue, mcpAllowedServersConfig } from '../../../../../platform/mcp/common/mcpManagement.js';
import { COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG, COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_CONFIG, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IMcpGalleryManifestService, McpGalleryManifestStatus } from '../../../../../platform/mcp/common/mcpGalleryManifest.js';
import { McpServerType } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { McpResourceFormat } from '../../../../../platform/mcp/common/mcpWorkspaceConfiguration.js';
import { ChatConfiguration } from '../../../../contrib/chat/common/constants.js';
import { PromptsConfig } from '../../../../contrib/chat/common/promptSyntax/config/config.js';
import { IAutomationDialogService } from '../../../../contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner } from '../../../../contrib/chat/common/automations/automationRunner.js';
import { IAutomationService } from '../../../../contrib/chat/common/automations/automationService.js';
import { IEditableMcpServerConfiguration, IMcpWorkbenchService, IWorkbenchMcpServer, IMcpServer, IMcpService, McpConnectionState, McpServerInstallState, MCP_PLUGIN_COLLECTION_ID_PREFIX } from '../../../../contrib/mcp/common/mcpTypes.js';
import { IMcpRegistry } from '../../../../contrib/mcp/common/mcpRegistryTypes.js';
import { IWorkbenchLocalMcpServer, LocalMcpServerScope } from '../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { McpListWidget } from '../../../../contrib/chat/browser/aiCustomization/mcpListWidget.js';
import { PluginListWidget } from '../../../../contrib/chat/browser/aiCustomization/pluginListWidget.js';
import { IIterativePager } from '../../../../../base/common/paging.js';
import { IAgentHostCustomizationService } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { ICanvasContext, ICanvasContextService, ICanvasDefinition, ICanvasService } from '../../../../contrib/canvases/common/canvas.js';
import { CustomizationEnablementKind, McpAuthRequiredReason, McpServerStatus } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IAgentFeedbackService } from '../../../../contrib/sessions/browser/agentFeedback.js';
import { ICodeReviewService } from '../../../../contrib/sessions/browser/codeReviewService.js';
import { createMockCodeReviewService } from './mockCodeReviewService.js';
import { IChatEditingService } from '../../../../contrib/chat/common/editing/chatEditingService.js';
import { IAgentSessionsService } from '../../../../contrib/chat/browser/agentSessions/agentSessionsService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureCondition, waitForFixtureDomCondition } from '../fixtureUtils.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';

// Ensure theme colors & widget CSS are loaded
import '../../../../../platform/theme/common/colors/inputColors.js';
import '../../../../../platform/theme/common/colors/listColors.js';
import '../../../../contrib/chat/browser/aiCustomization/media/aiCustomizationManagement.css';
import '../../../../contrib/chat/browser/aiCustomization/customizationMarketplace.contribution.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import '../../../../contrib/chat/browser/aiCustomization/copilotCanvases.contribution.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { getExtensionSuggestionsSectionBadge, IAgentsWindowExtensionSuggestionsService } from '../../../../contrib/sessions/browser/agentsWindowExtensionSuggestions.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

// ============================================================================
// Mock helpers
// ============================================================================

// The explorer mounts the fixtures of a folder together, and they share the section registry, which returns the first
// contribution of a section. So the Extensions section is registered once, and each fixture supplies its badge with its
// own services.
aiCustomizationManagementSectionRegistry.register({
	id: AICustomizationManagementSection.Extensions,
	label: 'Extensions',
	icon: Codicon.extensions,
	description: 'Choose which installed extensions run in the Agents window.',
	separatorBefore: true,
	supportsHarness: () => true,
	create: () => ({ dispose: () => { } }),
});
aiCustomizationManagementSectionRegistry.registerBadge(AICustomizationManagementSection.Extensions, getExtensionSuggestionsSectionBadge);

const userHome = URI.file('/home/dev');
const BUILTIN_STORAGE = 'builtin';

class FixtureConfigurationResolverService extends AbstractVariableResolverService {
	constructor() {
		super({
			getFolderUri: () => undefined,
			getWorkspaceFolderCount: () => 0,
			getConfigurationValue: () => undefined,
			getAppRoot: () => undefined,
			getExecPath: () => undefined,
			getFilePath: () => undefined,
			getSelectedText: () => undefined,
			getLineNumber: () => undefined,
			getColumnNumber: () => undefined,
			getExtension: async () => undefined,
		});
	}
}

function createMockMcpGalleryManifestService(): IMcpGalleryManifestService {
	return new class extends mock<IMcpGalleryManifestService>() {
		override readonly mcpGalleryManifestStatus = McpGalleryManifestStatus.Unavailable;
		override readonly onDidChangeMcpGalleryManifestStatus = Event.None;
		override readonly onDidChangeMcpGalleryManifest = Event.None;
		override async getMcpGalleryManifest() { return null; }
		override async getDefaultMcpGalleryManifest() { return null; }
	}();
}

interface IFixtureFile {
	readonly uri: URI;
	readonly storage: PromptsStorage;
	readonly type: PromptsType;
	readonly source?: PromptFileSource;
	readonly name?: string;
	readonly description?: string;
	readonly applyTo?: string;
	readonly extensionId?: string;
	readonly extensionDisplayName?: string;
	/** Set when the user's organization manages this customization. */
	readonly organizationControl?: ICustomizationOrganizationControl;
}

function createMockEditorGroup(): IEditorGroup {
	return new class extends mock<IEditorGroup>() {
		override windowId = mainWindow.vscodeWindowId;
	}();
}

function createMockAICustomizationItemsModel(): IAICustomizationItemsModel {
	const itemSource = new class extends mock<IAICustomizationItemSource>() {
		override readonly sessionResource = LocalChatSessionUri.getNewSessionUri();
		override readonly onDidAICustomizationItemsChange = Event.None;
		override async fetchProviderItems() { return []; }
		override async fetchAICustomizationItems(_promptType: PromptsType) { return []; }
		override async fetchSourceFolders(_promptType: PromptsType) { return []; }
		override async fetchSectionNotices(_promptType: PromptsType) { return []; }
	}();

	return new class extends mock<IAICustomizationItemsModel>() {
		override getItems(_section: ItemsModelSection): IObservable<readonly IAICustomizationListItem[]> { return constObservable([]); }
		override getActiveItemSource() { return itemSource; }
		override getCount(_section: ItemsModelSection): IObservable<number> { return constObservable(0); }
		override getPluginCount(): IObservable<number> { return constObservable(0); }
		override getSectionNotices(_section: ItemsModelSection): IObservable<readonly ICustomizationSectionNotice[]> { return constObservable([]); }
		override async whenSectionLoaded(_section: ItemsModelSection): Promise<void> { }
	}();
}

function createMockAgentPluginRepositoryService(): IAgentPluginRepositoryService {
	const pluginHome = URI.file('/home/dev/.vscode/agent-plugins');
	return new class extends mock<IAgentPluginRepositoryService>() {
		override readonly agentPluginsHome = pluginHome;
		override getRepositoryUri(marketplace: IMarketplaceReference) { return URI.file(`/home/dev/.vscode/agent-plugins/${marketplace.cacheSegments.join('/')}`); }
		override getPluginInstallUri(plugin: IMarketplacePlugin) { return URI.file(`/home/dev/.vscode/agent-plugins/${plugin.source}`); }
		override async ensureRepository(marketplace: IMarketplaceReference) { return this.getRepositoryUri(marketplace); }
		override getPluginSourceInstallUri() { return pluginHome; }
		override async ensurePluginSource(plugin: IMarketplacePlugin) { return this.getPluginInstallUri(plugin); }
	}();
}

type FixtureAgentHostMcpServer = ReturnType<IAgentHostCustomizationService['getMcpServers']>[number];

function mcpLifecycleNoop(): Promise<void> {
	return Promise.resolve();
}

function createMockAgentHostCustomizationService(mcpServers: readonly FixtureAgentHostMcpServer[] = []): IAgentHostCustomizationService {
	return new class extends mock<IAgentHostCustomizationService>() {
		override readonly onDidChangeCustomAgents = Event.None;
		override readonly onDidChangeCustomizations = Event.None;
		override getCustomAgents() { return []; }
		override getCustomizations() { return []; }
		override getWorkingDirectory() { return undefined; }
		override getWorkingDirectories() { return ['file:///workspace']; }
		override getClientWorkingDirectoryUris() { return [URI.file('/workspace')]; }
		override getMcpServers() { return mcpServers; }
		override addMcpServer() { }
		override async authenticateMcpServer() { return true; }
	}();
}

// Agent-host harnesses supply their customization items directly through an
// item provider (bypassing the prompts-service discovery used by local
// harnesses). Provide items and writable folders so the fixture exercises
// the same discovery and migration availability as the real provider.
/** A plugin installed on the agent host itself, reported with the scope it applies to. */
interface IFixtureAgentHostPlugin {
	readonly name: string;
	readonly description: string;
	readonly scope: AICustomizationScope;
	readonly status?: ICustomizationItem['status'];
	readonly statusMessage?: string;
	/** Organization that requires the plugin. */
	readonly organization?: string;
	readonly enabled?: boolean;
	readonly organizationControl?: ICustomizationOrganizationControl;
	/** Set when the user's GitHub Team assigns the plugin. */
	readonly teamProvided?: boolean;
	/** Marketplace the runtime installed the plugin from, which locates it where its runtime-installed plugin is. */
	readonly marketplace?: string;
	/** Enablement actions, which a plugin needs to pair with the runtime-installed plugin at the same location. */
	readonly actions?: ICustomizationItem['actions'];
}

function createFixtureAgentHostItemProvider(files: readonly IFixtureFile[], remoteClientSkillName?: string, plugins: readonly IFixtureAgentHostPlugin[] = []): ICustomizationItemProvider {
	return {
		onDidChange: Event.None,
		async provideChatSessionCustomizations(): Promise<ICustomizationItem[]> {
			const pluginItems = plugins.map((plugin): ICustomizationItem => ({
				uri: URI.file(`/home/dev/.copilot/installed-plugins/${plugin.marketplace ? `${plugin.marketplace}/` : ''}${plugin.name}`),
				type: 'plugin',
				name: plugin.name,
				description: plugin.description,
				source: AICustomizationSources.plugin,
				groupKey: 'remote-host',
				scope: plugin.scope,
				origin: plugin.organization ? { kind: 'account', label: plugin.organization } : undefined,
				status: plugin.status,
				statusMessage: plugin.statusMessage,
				enabled: plugin.enabled,
				organizationControl: plugin.organizationControl,
				teamProvided: plugin.teamProvided,
				actions: plugin.actions,
				extensionId: undefined,
				pluginUri: undefined,
			}));
			return [...pluginItems, ...files.filter(file => file.source !== PromptFileSource.UserData).map(file => ({
				uri: file.uri,
				type: file.type,
				name: file.name ?? '',
				description: file.description,
				source: file.storage as AICustomizationSource,
				groupKey: file.storage === PromptsStorage.builtIn
					? undefined
					: file.type === PromptsType.skill && file.name === remoteClientSkillName ? 'remote-client' : 'remote-host',
				extensionId: file.extensionId,
				pluginUri: undefined,
				organizationControl: file.organizationControl,
			}))];
		},
		async provideSourceFolders(_sessionResource, type): Promise<readonly ICustomizationSourceFolder[]> {
			let folderName: string;
			switch (type) {
				case PromptsType.agent:
					folderName = 'agents';
					break;
				case PromptsType.instructions:
					folderName = 'instructions';
					break;
				case PromptsType.skill:
					folderName = 'skills';
					break;
				default:
					return [];
			}
			return [
				{
					uri: URI.file(`/workspace/.github/${folderName}`),
					label: '.github',
					source: PromptsStorage.local,
					destinationGroupId: 'workspace-github',
				},
				{
					uri: URI.file(`/home/dev/.copilot/${folderName}`),
					label: '~/.copilot',
					source: PromptsStorage.user,
					destinationGroupId: 'user-copilot',
				},
			];
		},
	};
}

function toExtensionInfo(file: IFixtureFile): { identifier: ExtensionIdentifier; displayName?: string } | undefined {
	if (!file.extensionId) {
		return undefined;
	}

	return {
		identifier: new ExtensionIdentifier(file.extensionId),
		displayName: file.extensionDisplayName,
	};
}

function createFixtureFileContent(file: IFixtureFile): string {
	if (file.type === PromptsType.hook) {
		return JSON.stringify({
			name: file.name,
			description: file.description,
			command: 'npm test',
		}, null, 2);
	}

	const headerLines = [
		'---',
		`description: ${JSON.stringify(file.description ?? `${file.name ?? 'Customization'} description`)}`,
	];

	if (file.type === PromptsType.instructions && file.applyTo) {
		headerLines.push(`applyTo: ${JSON.stringify(file.applyTo)}`);
	}

	if (file.type === PromptsType.agent) {
		headerLines.push('tools:');
		headerLines.push('  - read_file');
		headerLines.push('  - grep_search');
	}

	if (file.type === PromptsType.skill) {
		headerLines.push(`input: ${JSON.stringify('Code review findings')}`);
	}

	if (file.type === PromptsType.prompt) {
		headerLines.push(`argument-hint: ${JSON.stringify('Paste the failing stack trace')}`);
	}

	headerLines.push('---', '');

	return `${headerLines.join('\n')}## Overview\n\nUse **${file.name ?? 'this customization'}** when you need consistent AI guidance.\n\n- Review the active change\n- Preserve existing conventions\n- Explain the reasoning clearly\n\n\`\`\`ts\nconst ready = true;\n\`\`\`\n`;
}

function createInstructionFileContent(file: IAgentInstructionFile): string {
	return `---\ndescription: ${JSON.stringify('Repository-level instructions')}\napplyTo: ${JSON.stringify('**/*')}\n---\n\n## Overview\n\nThese instructions apply across the workspace.\n`;
}

function createFixtureContentMap(files: IFixtureFile[], instructions: IAgentInstructionFile[]): ResourceMap<string> {
	const contents = new ResourceMap<string>();
	for (const file of files) {
		contents.set(file.uri, createFixtureFileContent(file));
	}
	for (const file of instructions) {
		contents.set(file.uri, createInstructionFileContent(file));
	}
	return contents;
}

function createFixtureFileContentStat(resource: URI, value: string): IFileContent {
	return {
		resource,
		name: '',
		mtime: 0,
		ctime: 0,
		etag: '',
		size: value.length,
		readonly: false,
		locked: false,
		executable: false,
		value: VSBuffer.fromString(value),
	};
}

function createFixtureFileStat(resource: URI, size: number, isDirectory: boolean): IFileStatWithMetadata {
	return {
		resource,
		name: '',
		mtime: 0,
		ctime: 0,
		etag: '',
		size,
		readonly: false,
		locked: false,
		executable: false,
		isFile: !isDirectory,
		isDirectory,
		isSymbolicLink: false,
		children: undefined,
	};
}

function createMockPromptsService(files: IFixtureFile[], agentInstructions: IAgentInstructionFile[], contents: ResourceMap<string>, onDidChangeFiles: Event<void>): IPromptsService {
	const parser = new PromptFileParser();
	const skillSourceFolders: IResolvedPromptSourceFolder[] = [
		{ uri: URI.file('/workspace/.agents/skills'), searchRoot: URI.file('/workspace/.agents/skills'), filePattern: undefined, source: PromptFileSource.AgentsWorkspace, storage: PromptsStorage.local },
		{ uri: URI.file('/workspace/.github/skills'), searchRoot: URI.file('/workspace/.github/skills'), filePattern: undefined, source: PromptFileSource.GitHubWorkspace, storage: PromptsStorage.local },
		{ uri: URI.file('/workspace/.claude/skills'), searchRoot: URI.file('/workspace/.claude/skills'), filePattern: undefined, source: PromptFileSource.ClaudeWorkspace, storage: PromptsStorage.local },
		{ uri: URI.file('/home/dev/.agents/skills'), searchRoot: URI.file('/home/dev/.agents/skills'), filePattern: undefined, source: PromptFileSource.AgentsPersonal, storage: PromptsStorage.user },
		{ uri: URI.file('/home/dev/.copilot/skills'), searchRoot: URI.file('/home/dev/.copilot/skills'), filePattern: undefined, source: PromptFileSource.CopilotPersonal, storage: PromptsStorage.user },
		{ uri: URI.file('/home/dev/.claude/skills'), searchRoot: URI.file('/home/dev/.claude/skills'), filePattern: undefined, source: PromptFileSource.ClaudePersonal, storage: PromptsStorage.user },
	];
	return new class extends mock<IPromptsService>() {
		override readonly onDidChangeCustomAgents = Event.None;
		override readonly onDidChangeSlashCommands = onDidChangeFiles;
		override readonly onDidChangeSkills = onDidChangeFiles;
		override readonly onDidChangeInstructions = Event.None;
		override readonly onDidChangeAgentInstructions = Event.None;
		override readonly onDidChangeHooks = Event.None;
		override getDisabledPromptFiles(): ResourceSet { return new ResourceSet(); }
		override getPromptLocationLabel() { return ''; }
		override async listPromptFiles(type: PromptsType, _token: CancellationToken) {
			return files.filter(f => f.type === type).map(f => ({
				uri: f.uri,
				storage: f.storage as PromptsStorage.local,
				type: f.type,
				name: f.name,
				description: f.description,
				source: f.source,
				extension: toExtensionInfo(f) as never,
			}));
		}
		override async listAgentInstructions() { return agentInstructions; }
		override async listPromptFilesForStorage(type: PromptsType, storage: PromptsStorage, _token: CancellationToken) {
			return files.filter(f => f.type === type && f.storage === storage).map(f => ({
				uri: f.uri,
				storage: f.storage as PromptsStorage.local,
				type: f.type,
				name: f.name,
				description: f.description,
				source: f.source,
				extension: toExtensionInfo(f) as never,
			}));
		}
		override async getCustomAgents() {
			return files.filter(f => f.type === PromptsType.agent).map(a => ({
				uri: a.uri, name: a.name ?? 'agent', description: a.description, storage: a.storage,
				source: {
					storage: a.storage,
					extensionId: a.extensionId ? new ExtensionIdentifier(a.extensionId) : undefined,
				},
				visibility: { userInvocable: true, agentInvocable: true },
			})) as never[];
		}
		override async parseNew(uri: URI, _token: CancellationToken): Promise<ParsedPromptFile> {
			return parser.parse(uri, contents.get(uri) ?? '');
		}
		override getParsedPromptFile(model: { uri: URI; getValue(): string }) {
			return parser.parse(model.uri, model.getValue());
		}
		override async getSourceFolders() { return [] as never[]; }
		override async getResolvedSourceFolders(type: PromptsType) {
			if (type === PromptsType.skill) {
				return skillSourceFolders;
			}

			return [];
		}
		override async getInstructionFiles() {
			return files.filter(f => f.type === PromptsType.instructions).map(f => ({
				uri: f.uri,
				name: f.name ?? '',
				description: f.description,
				storage: f.storage,
				pattern: f.applyTo,
				extension: toExtensionInfo(f) as never,
			}));
		}
		override async findAgentSkills(): Promise<IAgentSkill[]> {
			return files.filter(f => f.type === PromptsType.skill).map(f => ({
				uri: f.uri,
				storage: f.storage,
				name: f.name ?? 'skill',
				description: f.description,
				disableModelInvocation: false,
				userInvocable: true,
				extension: toExtensionInfo(f) as never,
			}));
		}
		override async getPromptSlashCommands(): Promise<readonly IChatPromptSlashCommand[]> {
			const promptFiles = files.filter(f => f.type === PromptsType.prompt);
			const commands = await Promise.all(promptFiles.map(async f => {
				return {
					uri: f.uri,
					userInvocable: true,
					name: f.name ?? 'prompt',
					description: f.description,
					argumentHint: undefined,
					type: f.type,
					storage: f.storage,
					source: undefined,
					extension: toExtensionInfo(f) as never,
				} satisfies IChatPromptSlashCommand;
			}));
			return commands;
		}
	}();
}

/** A plugin installed in a harness, reported the way the Local harness reports `plugin`. */
function toFixtureHarnessPlugin(plugin: IAgentPlugin): ICustomizationPlugin {
	const state = plugin.enablement.get();
	const policy = plugin.policyEnablement?.get();
	const blocked = plugin.policyBlocked?.get() === true;
	const requiredEnabled = blocked ? false : policy;
	const workspace = state === ContributionEnablementState.EnabledWorkspace || state === ContributionEnablementState.DisabledWorkspace;
	const fromMarketplace = plugin.fromMarketplace;
	const description = fromMarketplace?.description;
	const version = plugin.version?.get();
	const teamProvided = plugin.teamProvided?.get();
	return {
		id: plugin.uri.toString(),
		label: plugin.label,
		...(description ? { description } : {}),
		...(version ? { version } : {}),
		scope: AICustomizationScopes.user,
		...(fromMarketplace ? { marketplaceId: fromMarketplace.marketplaceReference.canonicalId, marketplacePlugin: fromMarketplace.name } : {}),
		contentUri: plugin.uri,
		enablement: {
			effective: !blocked && (policy ?? isContributionEnabled(state)),
			global: isContributionEnabled(state),
			workspace: workspace ? isContributionEnabled(state) : null,
			...(requiredEnabled !== undefined ? { lockedReason: 'This plugin is managed by your organization.', organizationRequiredEnabled: requiredEnabled } : {}),
		},
		removable: !!plugin.remove && policy !== true,
		...(teamProvided !== undefined ? { teamProvided } : {}),
		contents: {
			agents: plugin.agents.get(),
			skills: plugin.skills.get(),
			commands: plugin.commands.get(),
			instructions: plugin.instructions.get(),
			hooks: plugin.hooks.get().map(hook => ({ name: hook.originalId, uri: hook.uri, commandCount: hook.hooks.length })),
			mcpServers: plugin.mcpServerDefinitions.get().map(server => ({ name: server.name, uri: server.uri })),
			automations: plugin.automations.get().map(automation => ({ name: automation.blueprint.name, uri: automation.uri })),
		},
	};
}

/** The plugin operations of a harness that has installed `plugins`. */
function createFixturePluginOperations(plugins: readonly ICustomizationPlugin[]): ICustomizationPluginOperations {
	return new class extends mock<ICustomizationPluginOperations>() {
		override readonly plugins = constObservable({ resolved: true, items: plugins });
		override readonly enablementScopes = ['global', 'workspace'] as const;
		override async install() { return undefined; }
		override async update() { return []; }
		override async setEnabled() { }
		override async uninstall() { }
	}();
}

/** The marketplace operations of a harness that has configured `marketplaces`, whose plugins `query` lists. */
function createFixtureMarketplaceOperations(marketplaces: readonly ICustomizationMarketplace[], plugins: readonly ICustomizationMarketplacePluginEntry[] = []): ICustomizationMarketplaceOperations {
	return new class extends mock<ICustomizationMarketplaceOperations>() {
		override readonly marketplaces = constObservable({ resolved: true, items: marketplaces });
		override async add(source: string) { return { id: source, label: source, source, isDefault: false, managed: false, available: true }; }
		override async remove() { return { removed: true }; }
		override async refresh() { return []; }
		override async query(_marketplaceId: string, query: ICustomizationMarketplaceSourceQuery) {
			const items = plugins.filter(plugin => customizationSearchMatchesAny(query.query ?? '', [plugin.displayName, plugin.description]));
			return { items, total: items.length };
		}
	}();
}

/** The marketplace that lists {@link marketplacePlugins} in fixtures. */
const fixtureCopilotMarketplace: ICustomizationMarketplace = { id: 'copilot', label: 'copilot', source: 'example/copilot-plugins', isDefault: false, managed: false, available: true };

/** The plugins of {@link fixtureCopilotMarketplace} that fixtures show as recommended for the workspace. */
const fixtureRecommendedPlugins = new Set(['Figma', 'Stripe']);

/** What the organization's managed settings say about some plugins of {@link fixtureCopilotMarketplace} in fixtures. */
const fixtureOrganizationPlugins = new Map<string, Pick<ICustomizationMarketplacePluginEntry, 'recommendation' | 'organizationRequiredEnabled'>>([
	['Twilio', { recommendation: { source: 'organization', reason: 'Used for customer notifications' } }],
	['Auth0', { organizationRequiredEnabled: false }],
]);

/** The marketplace operations of a harness that has configured the Copilot fixture marketplace. */
function createFixtureCopilotMarketplaceOperations(): ICustomizationMarketplaceOperations {
	return createFixtureMarketplaceOperations([fixtureCopilotMarketplace], marketplacePlugins.map(plugin => ({
		identifier: plugin.name,
		displayName: plugin.name,
		description: plugin.description,
		mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
		tags: [],
		capabilities: [],
		representativeQueries: [],
		version: plugin.version,
		installation: { kind: 'configuredPlugin', name: plugin.name, marketplace: fixtureCopilotMarketplace.label, marketplaceId: fixtureCopilotMarketplace.id },
		...(fixtureRecommendedPlugins.has(plugin.name) ? { recommendation: { source: 'workspace' } } : {}),
		...fixtureOrganizationPlugins.get(plugin.name),
	})));
}

/** The operations of a harness with plugin management that has installed `plugins`, reported the way the Local harness reports them. */
function createFixtureHarnessOperations(sessionResource: URI, plugins: readonly ICustomizationPlugin[], marketplaces?: ICustomizationMarketplaceOperations): ICustomizationHarnessOperations {
	return {
		sessionResource,
		plugins: constObservable(createFixturePluginOperations(plugins)),
		marketplaces: constObservable(marketplaces),
		mcpServers: constObservable(undefined),
		catalog: constObservable(undefined),
	};
}

/**
 * A harness service whose Local harness reports `localPlugins` and the Copilot fixture marketplace, and whose other
 * harnesses report only `agentHostMarketplaces`, when given.
 */
function createMockHarnessService(sessionResource: URI, descriptors: readonly IHarnessDescriptor[], localPlugins: readonly IAgentPlugin[] = [], agentHostMarketplaces?: ICustomizationMarketplaceOperations): ICustomizationHarnessService {
	const activeSessionResource = observableValue<URI>('activeSessionResource', sessionResource);
	const activeHarness = derived(reader => getChatSessionType(activeSessionResource.read(reader)));
	const localMarketplaces = createFixtureCopilotMarketplaceOperations();
	// Only the Local harness reports VS Code's plugins; Agent Host fixtures report their plugins through the item provider.
	const activeOperations = derived(reader => activeHarness.read(reader) === SessionType.Local
		? createFixtureHarnessOperations(activeSessionResource.read(reader), localPlugins.map(toFixtureHarnessPlugin), localMarketplaces)
		: agentHostMarketplaces ? {
			sessionResource: activeSessionResource.read(reader),
			plugins: constObservable(undefined),
			marketplaces: constObservable(agentHostMarketplaces),
			mcpServers: constObservable(undefined),
			catalog: constObservable(undefined),
		} : undefined);
	return new class extends mock<ICustomizationHarnessService>() {
		override readonly onDidChangeCustomAgents = Event.None;
		override readonly activeSessionResource = activeSessionResource;
		override readonly activeHarness = activeHarness;
		override readonly activeOperations = activeOperations;
		override readonly availableHarnesses = constObservable(descriptors);
		override findHarnessById(id: string) {
			return descriptors.find(h => h.id === id);
		}
		override getDescriptorForSession(sessionResource: URI) {
			return descriptors.find(h => h.id === getChatSessionType(sessionResource));
		}
		override getActiveDescriptor() {
			return descriptors.find(h => h.id === activeHarness.get()) ?? descriptors[0];
		}
		override registerExternalHarness() { return { dispose() { } }; }
	}();
}

function makeLocalMcpServer(id: string, label: string, scope: LocalMcpServerScope, description?: string, config?: IWorkbenchMcpServer['config']): IWorkbenchMcpServer {
	return new class extends mock<IWorkbenchMcpServer>() {
		override readonly id = id;
		override readonly name = id;
		override readonly label = label;
		override readonly description = description ?? '';
		override readonly config = config;
		override readonly installState = McpServerInstallState.Installed;
		override readonly local = new class extends mock<IWorkbenchLocalMcpServer>() {
			override readonly id = id;
			override readonly scope = scope;
			override readonly mcpResource = scope === LocalMcpServerScope.Workspace
				? URI.file('/workspace/.vscode/mcp.json')
				: URI.file('/home/dev/.config/Code/User/mcp.json');
		}();
	}();
}

function createMockAgentFeedbackService(): IAgentFeedbackService {
	return new class extends mock<IAgentFeedbackService>() {
		override readonly onDidChangeFeedback = Event.None;
		override readonly onDidChangeFeedbackVisibility = Event.None;
		override readonly onDidChangeNavigation = Event.None;
		override readonly onDidChangeFeedbackScope = Event.None;
		override readonly onDidRevealSessionComment = Event.None;
		override readonly onDidAddFeedback = Event.None;
		override readonly onDidConvertFeedback = Event.None;
		override readonly onDidAddReply = Event.None;
		override readonly onDidSubmitFeedback = Event.None;
		override getVisibleResolvedFeedbackIds(): ReadonlySet<string> { return new Set(); }
		override getFeedback() { return []; }
		override getSessionForFile() { return undefined; }
		override getFeedbackSessionResource() { return undefined; }
		override getMostRecentSessionForResource() { return undefined; }
		override async revealFeedback(): Promise<void> { }
		override getNextFeedback() { return undefined; }
		override getNavigationBearing() { return { activeIdx: -1, totalCount: 0 }; }
		override getNextNavigableItem() { return undefined; }
		override setNavigationAnchor(): void { }
		override clearFeedback(): void { }
		override removeFeedback(): void { }
		override async addFeedbackAndSubmit(): Promise<void> { }
	}();
}

// ============================================================================
// Realistic test data — a project that has Copilot + Claude customizations
// ============================================================================

const allFiles: IFixtureFile[] = [
	// Instructions - extension (built-in + third-party)
	{ uri: URI.file('/extensions/github.copilot-chat/instructions/coding.instructions.md'), storage: PromptsStorage.extension, type: PromptsType.instructions, name: 'Copilot Coding', description: 'Built-in coding guidance', extensionId: 'GitHub.copilot-chat', extensionDisplayName: 'GitHub Copilot Chat' },
	{ uri: URI.file('/extensions/acme.tools/instructions/team.instructions.md'), storage: PromptsStorage.extension, type: PromptsType.instructions, name: 'Team Conventions', description: 'Third-party extension instructions', extensionId: 'acme.tools', extensionDisplayName: 'Acme Tools' },
	// Instructions — workspace
	{ uri: URI.file('/workspace/.github/instructions/coding-standards.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Coding Standards', description: 'Repository-wide coding standards' },
	{ uri: URI.file('/workspace/.github/instructions/testing.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Testing', description: 'Testing best practices', applyTo: '**/*.test.ts' },
	{ uri: URI.file('/workspace/.github/instructions/security.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Security', description: 'Security review checklist', applyTo: 'src/auth/**' },
	{ uri: URI.file('/workspace/.github/instructions/accessibility.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Accessibility', description: 'WCAG compliance guidelines', applyTo: '**/*.tsx' },
	{ uri: URI.file('/workspace/.github/instructions/api-design.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'API Design', description: 'REST API design conventions' },
	{ uri: URI.file('/workspace/.github/instructions/performance.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Performance', description: 'Performance optimization rules', applyTo: 'src/core/**' },
	{ uri: URI.file('/workspace/.github/instructions/error-handling.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Error Handling', description: 'Error handling patterns' },
	{ uri: URI.file('/workspace/.github/instructions/database.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Database', description: 'Database migration and query patterns', applyTo: 'src/db/**' },
	{ uri: URI.file('/workspace/team-rules/architecture.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions, source: PromptFileSource.ConfigWorkspace, name: 'Architecture', description: 'Shared architecture rules' },
	// Instructions — user
	{ uri: URI.file('/user-data/prompts/personal.instructions.md'), storage: PromptsStorage.user, type: PromptsType.instructions, source: PromptFileSource.UserData, name: 'Personal Instructions', description: 'VS Code profile instructions' },
	{ uri: URI.file('/home/dev/.copilot/instructions/my-style.instructions.md'), storage: PromptsStorage.user, type: PromptsType.instructions, name: 'My Style', description: 'Personal coding style' },
	{ uri: URI.file('/home/dev/.copilot/instructions/typescript-rules.instructions.md'), storage: PromptsStorage.user, type: PromptsType.instructions, name: 'TypeScript Rules', description: 'Strict TypeScript conventions' },
	{ uri: URI.file('/home/dev/.copilot/instructions/commit-messages.instructions.md'), storage: PromptsStorage.user, type: PromptsType.instructions, name: 'Commit Messages', description: 'Conventional commit format' },
	// Instructions — Claude rules
	{ uri: URI.file('/workspace/.claude/rules/code-style.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Code Style', description: 'Claude code style rules' },
	{ uri: URI.file('/workspace/.claude/rules/testing.md'), storage: PromptsStorage.local, type: PromptsType.instructions, name: 'Testing', description: 'Claude testing conventions' },
	{ uri: URI.file('/home/dev/.claude/rules/personal.md'), storage: PromptsStorage.user, type: PromptsType.instructions, name: 'Personal', description: 'Personal rules' },
	// Agents — workspace
	{ uri: URI.file('/workspace/.github/agents/reviewer.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'Reviewer', description: 'Code review agent' },
	{ uri: URI.file('/workspace/.github/agents/documenter.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'Documenter', description: 'Documentation agent' },
	{ uri: URI.file('/workspace/.github/agents/tester.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'Tester', description: 'Test generation and validation' },
	{ uri: URI.file('/workspace/.github/agents/refactorer.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'Refactorer', description: 'Code refactoring specialist' },
	{ uri: URI.file('/workspace/.github/agents/security-auditor.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'Security Auditor', description: 'Security vulnerability scanner' },
	{ uri: URI.file('/workspace/.github/agents/api-designer.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'API Designer', description: 'REST and GraphQL API design' },
	{ uri: URI.file('/workspace/.github/agents/performance-tuner.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent, name: 'Performance Tuner', description: 'Performance profiling and optimization' },
	// Agents — user
	{ uri: URI.file('/user-data/prompts/legacy.agent.md'), storage: PromptsStorage.user, type: PromptsType.agent, source: PromptFileSource.UserData, name: 'Legacy Agent', description: 'VS Code profile agent' },
	{ uri: URI.file('/home/dev/.copilot/agents/planner.agent.md'), storage: PromptsStorage.user, type: PromptsType.agent, name: 'Planner', description: 'Project planning agent' },
	{ uri: URI.file('/home/dev/.copilot/agents/debugger.agent.md'), storage: PromptsStorage.user, type: PromptsType.agent, name: 'Debugger', description: 'Interactive debugging assistant' },
	{ uri: URI.file('/home/dev/.copilot/agents/nls-helper.agent.md'), storage: PromptsStorage.user, type: PromptsType.agent, name: 'NLS Helper', description: 'Natural language searching code for clarity' },
	{ uri: URI.file('/home/dev/my-agents/release-manager.agent.md'), storage: PromptsStorage.user, type: PromptsType.agent, source: PromptFileSource.ConfigPersonal, name: 'Release Manager', description: 'Coordinates release preparation' },
	// Agents - extension (built-in + third-party)
	{ uri: URI.file('/extensions/github.copilot-chat/agents/workspace-guide.agent.md'), storage: PromptsStorage.extension, type: PromptsType.agent, name: 'Workspace Guide', description: 'Built-in workspace exploration agent', extensionId: 'GitHub.copilot-chat', extensionDisplayName: 'GitHub Copilot Chat' },
	{ uri: URI.file('/extensions/acme.tools/agents/api-helper.agent.md'), storage: PromptsStorage.extension, type: PromptsType.agent, name: 'API Helper', description: 'Third-party API agent', extensionId: 'acme.tools', extensionDisplayName: 'Acme Tools' },
	// Skills — workspace
	{ uri: URI.file('/workspace/.github/skills/deploy/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'Deploy', description: 'Deployment automation' },
	{ uri: URI.file('/workspace/.github/skills/refactor/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'Refactor', description: 'Code refactoring patterns' },
	{ uri: URI.file('/workspace/.github/skills/unit-tests/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'Unit Tests', description: 'Test generation and runner integration' },
	{ uri: URI.file('/workspace/.github/skills/ci-fix/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'CI Fix', description: 'Diagnose and fix CI failures' },
	{ uri: URI.file('/workspace/.github/skills/migration/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'Migration', description: 'Database migration generation' },
	{ uri: URI.file('/workspace/team-skills/release/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, source: PromptFileSource.ConfigWorkspace, name: 'Release', description: 'Release workflow guidance' },
	{ uri: URI.file('/workspace/.github/skills/accessibility/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'Accessibility', description: 'ARIA labels and keyboard navigation' },
	{ uri: URI.file('/workspace/.github/skills/docker/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'Docker', description: 'Dockerfile and compose generation' },
	{ uri: URI.file('/workspace/.github/skills/api-docs/SKILL.md'), storage: PromptsStorage.local, type: PromptsType.skill, name: 'API Docs', description: 'OpenAPI spec generation' },
	// Skills — user
	{ uri: URI.file('/home/dev/.copilot/skills/git-workflow/SKILL.md'), storage: PromptsStorage.user, type: PromptsType.skill, name: 'Git Workflow', description: 'Branch and PR workflows' },
	{ uri: URI.file('/home/dev/.copilot/skills/code-review/SKILL.md'), storage: PromptsStorage.user, type: PromptsType.skill, name: 'Code Review', description: 'Structured code review checklist' },
	// Skills - extension (built-in + third-party)
	{ uri: URI.file('/extensions/github.copilot-chat/skills/workspace/SKILL.md'), storage: PromptsStorage.extension, type: PromptsType.skill, name: 'Workspace Search', description: 'Built-in workspace search skill', extensionId: 'GitHub.copilot-chat', extensionDisplayName: 'GitHub Copilot Chat' },
	{ uri: URI.file('/extensions/acme.tools/skills/audit/SKILL.md'), storage: PromptsStorage.extension, type: PromptsType.skill, name: 'Audit', description: 'Third-party audit skill', extensionId: 'acme.tools', extensionDisplayName: 'Acme Tools' },
	// Skills - built-in (sessions bundled skills with UI integrations)
	{ uri: URI.file('/app/skills/act-on-feedback/SKILL.md'), storage: BUILTIN_STORAGE as PromptsStorage, type: PromptsType.skill, name: 'act-on-feedback', description: 'Act on user feedback attached to the current session' },
	{ uri: URI.file('/app/skills/generate-run-commands/SKILL.md'), storage: BUILTIN_STORAGE as PromptsStorage, type: PromptsType.skill, name: 'generate-run-commands', description: 'Generate or modify run commands for the current session' },
	{ uri: URI.file('/app/skills/commit/SKILL.md'), storage: BUILTIN_STORAGE as PromptsStorage, type: PromptsType.skill, name: 'commit', description: 'Commit staged or unstaged changes with an AI-generated commit message' },
	{ uri: URI.file('/app/skills/create-pr/SKILL.md'), storage: BUILTIN_STORAGE as PromptsStorage, type: PromptsType.skill, name: 'create-pr', description: 'Create a pull request for the current session' },
	// Prompts — workspace
	{ uri: URI.file('/workspace/.github/prompts/explain.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Explain', description: 'Explain selected code' },
	{ uri: URI.file('/workspace/.github/prompts/review.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Review', description: 'Review changes' },
	{ uri: URI.file('/workspace/.github/prompts/fix-bug.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Fix Bug', description: 'Diagnose and fix a bug from issue' },
	{ uri: URI.file('/workspace/.github/prompts/write-tests.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Write Tests', description: 'Generate unit tests for selection' },
	{ uri: URI.file('/workspace/.github/prompts/add-docs.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Add Docs', description: 'Add JSDoc comments to functions' },
	{ uri: URI.file('/workspace/.github/prompts/optimize.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Optimize', description: 'Optimize code for performance' },
	{ uri: URI.file('/workspace/.github/prompts/convert-to-ts.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Convert to TS', description: 'Convert JavaScript to TypeScript' },
	{ uri: URI.file('/workspace/.github/prompts/summarize-pr.prompt.md'), storage: PromptsStorage.local, type: PromptsType.prompt, name: 'Summarize PR', description: 'Generate PR description from diff' },
	// Prompts — user
	{ uri: URI.file('/user-data/prompts/profile.prompt.md'), storage: PromptsStorage.user, type: PromptsType.prompt, source: PromptFileSource.UserData, name: 'Profile Prompt', description: 'VS Code profile prompt' },
	{ uri: URI.file('/home/dev/.copilot/prompts/translate.prompt.md'), storage: PromptsStorage.user, type: PromptsType.prompt, name: 'Translate', description: 'Translate strings for i18n' },
	{ uri: URI.file('/home/dev/.copilot/prompts/commit-msg.prompt.md'), storage: PromptsStorage.user, type: PromptsType.prompt, name: 'Commit Message', description: 'Generate conventional commit' },
	// Prompts - extension (built-in + third-party)
	{ uri: URI.file('/extensions/github.copilot-chat/prompts/trace.prompt.md'), storage: PromptsStorage.extension, type: PromptsType.prompt, name: 'Trace', description: 'Built-in tracing prompt', extensionId: 'GitHub.copilot-chat', extensionDisplayName: 'GitHub Copilot Chat' },
	{ uri: URI.file('/extensions/acme.tools/prompts/lint.prompt.md'), storage: PromptsStorage.extension, type: PromptsType.prompt, name: 'Lint', description: 'Third-party lint prompt', extensionId: 'acme.tools', extensionDisplayName: 'Acme Tools' },
	// Hooks — workspace
	{ uri: URI.file('/workspace/.github/hooks/pre-commit.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'Pre-Commit Lint', description: 'Run linting before commit' },
	{ uri: URI.file('/workspace/.github/hooks/post-save.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'Post-Save Format', description: 'Auto-format on save' },
	{ uri: URI.file('/workspace/.github/hooks/on-test-fail.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'On Test Failure', description: 'Suggest fix when tests fail' },
	{ uri: URI.file('/workspace/.github/hooks/pre-push.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'Pre-Push Check', description: 'Run type-check before push' },
	{ uri: URI.file('/workspace/.github/hooks/post-create.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'Post-Create', description: 'Initialize boilerplate for new files' },
	{ uri: URI.file('/workspace/.github/hooks/on-error.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'On Error', description: 'Log and report unhandled errors' },
	{ uri: URI.file('/workspace/.github/hooks/post-tool-call.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'Post Tool Call', description: 'Echo confirmation after each tool call' },
	{ uri: URI.file('/workspace/.github/hooks/on-build-fail.json'), storage: PromptsStorage.local, type: PromptsType.hook, name: 'On Build Failure', description: 'Auto-diagnose build errors' },
	// Hooks — user
	{ uri: URI.file('/home/dev/.copilot/hooks/daily-summary.json'), storage: PromptsStorage.user, type: PromptsType.hook, name: 'Daily Summary', description: 'Generate daily work summary' },
	{ uri: URI.file('/home/dev/.copilot/hooks/backup-changes.json'), storage: PromptsStorage.user, type: PromptsType.hook, name: 'Backup Changes', description: 'Auto-stash uncommitted changes' },
];

const agentInstructions: IAgentInstructionFile[] = [
	{ uri: URI.file('/workspace/AGENTS.md'), realPath: undefined, type: AgentInstructionFileType.agentsMd },
	{ uri: URI.file('/workspace/CLAUDE.md'), realPath: undefined, type: AgentInstructionFileType.claudeMd },
	{ uri: URI.file('/workspace/.github/copilot-instructions.md'), realPath: undefined, type: AgentInstructionFileType.copilotInstructionsMd },
];

const mcpWorkspaceServers = [
	makeLocalMcpServer(
		'component-explorer',
		'component-explorer',
		LocalMcpServerScope.Workspace,
		'Component fixtures and screenshot tooling',
		{
			type: McpServerType.LOCAL,
			command: 'npm',
			args: ['exec', '--no', '--', 'component-explorer', 'mcp', '-p', './test/componentFixtures/component-explorer.json', '--use-daemon', '-vv'],
		}
	),
	makeLocalMcpServer('mcp-postgres', 'PostgreSQL', LocalMcpServerScope.Workspace, 'Database access'),
	makeLocalMcpServer('mcp-github', 'GitHub', LocalMcpServerScope.Workspace, 'GitHub API'),
	makeLocalMcpServer('mcp-redis', 'Redis', LocalMcpServerScope.Workspace, 'In-memory data store'),
	makeLocalMcpServer('mcp-docker', 'Docker', LocalMcpServerScope.Workspace, 'Container management'),
	makeLocalMcpServer('mcp-slack', 'Slack', LocalMcpServerScope.Workspace, 'Team messaging'),
	makeLocalMcpServer('mcp-jira', 'Jira', LocalMcpServerScope.Workspace, 'Issue tracking'),
	makeLocalMcpServer('mcp-aws', 'AWS', LocalMcpServerScope.Workspace, 'Amazon Web Services'),
	makeLocalMcpServer('mcp-graphql', 'GraphQL', LocalMcpServerScope.Workspace, 'GraphQL API gateway'),
];
const mcpUserServers = [
	makeLocalMcpServer('mcp-web-search', 'Web Search', LocalMcpServerScope.User, 'Search the web'),
	makeLocalMcpServer('mcp-filesystem', 'Filesystem', LocalMcpServerScope.User, 'Local file operations'),
	makeLocalMcpServer('mcp-puppeteer', 'Puppeteer', LocalMcpServerScope.User, 'Browser automation'),
];
const componentExplorerMigrationCandidate: IMcpServerCustomizationMigrationCandidate = {
	type: CustomizationMigrationType.McpServers,
	storage: PromptsStorage.local,
	id: 'component-explorer',
	name: 'component-explorer',
	sourceUri: URI.file('/workspace/.vscode/mcp.json'),
	targetUri: URI.file('/workspace/.mcp.json'),
	projectedConfiguration: mcpWorkspaceServers[0].config!,
};
const mcpRuntimeServers = [
	{ definition: { id: 'github-copilot-mcp', label: 'GitHub Copilot' }, collection: { id: 'ext.github.copilot/mcp', label: 'ext.github.copilot/mcp' }, enablement: constObservable(ContributionEnablementState.EnabledProfile), connectionState: constObservable({ state: McpConnectionState.Kind.Starting }), readDefinitions: () => constObservable({ server: undefined, collection: undefined }), showOutput() { } },
	{ definition: { id: 'linear-mcp', label: 'Linear MCP' }, collection: { id: `${MCP_PLUGIN_COLLECTION_ID_PREFIX}${URI.file('/workspace/.copilot/plugins/linear').toString()}`, label: 'Linear plugin' }, enablement: constObservable(ContributionEnablementState.EnabledProfile), connectionState: constObservable({ state: McpConnectionState.Kind.Running }), readDefinitions: () => constObservable({ server: { presentation: { origin: { uri: URI.file('/workspace/.copilot/plugins/linear/.mcp.json') } } }, collection: undefined }), showOutput() { } },
	{ definition: { id: 'acme-mcp', label: 'Acme MCP' }, collection: { id: 'acme.agent-tools/mcp', label: 'Acme extension' }, enablement: constObservable(ContributionEnablementState.EnabledProfile), connectionState: constObservable({ state: McpConnectionState.Kind.Running }), readDefinitions: () => constObservable({ server: { presentation: { origin: { uri: URI.file('/home/dev/.vscode/extensions/acme.agent-tools/mcp.json') } } }, collection: undefined }), showOutput() { } },
	{ definition: { id: 'mcp-postgres', label: 'PostgreSQL' }, collection: { id: 'workspace-mcp', label: 'Workspace MCP' }, enablement: constObservable(ContributionEnablementState.EnabledProfile), connectionState: constObservable({ state: McpConnectionState.Kind.Error, message: 'Connection refused at localhost:5432. Check that the database is running.' }), readDefinitions: () => constObservable({ server: undefined, collection: undefined }), showOutput() { } },
	{ definition: { id: 'mcp-web-search', label: 'Web Search' }, collection: { id: 'user-mcp', label: 'User MCP' }, enablement: constObservable(ContributionEnablementState.DisabledProfile), connectionState: constObservable({ state: McpConnectionState.Kind.Stopped }), readDefinitions: () => constObservable({ server: undefined, collection: undefined }), showOutput() { } },
	{ definition: { id: 'mcp-filesystem', label: 'Filesystem' }, collection: { id: 'user-mcp', label: 'User MCP' }, enablement: constObservable(ContributionEnablementState.EnabledProfile), connectionState: constObservable({ state: McpConnectionState.Kind.Stopped }), readDefinitions: () => constObservable({ server: undefined, collection: undefined }), showOutput() { } },
];

const activeSessionMcpServers: FixtureAgentHostMcpServer[] = [
	{ id: 'mcp-top-level:fixture:session:component-explorer', name: 'component-explorer', enabled: true, status: McpServerStatus.Ready, state: { kind: McpServerStatus.Ready }, logOutputChannelId: 'fixture-agent-host', start: mcpLifecycleNoop, stop: mcpLifecycleNoop, async setEnabled() { } },
	{ id: 'mcp-top-level:fixture:session:Remote Browser', name: 'Remote Browser', enabled: true, status: McpServerStatus.AuthRequired, state: { kind: McpServerStatus.AuthRequired, reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.example.com' } }, sourceUri: URI.file('/workspace/.vscode/mcp.json'), logOutputChannelId: 'fixture-agent-host', start: mcpLifecycleNoop, stop: mcpLifecycleNoop, async setEnabled() { } },
	{ id: 'mcp-top-level:fixture:session:Remote Search', name: 'Remote Search', enabled: true, status: McpServerStatus.Error, state: { kind: McpServerStatus.Error, error: { errorType: 'fixture', message: 'Fixture error' } }, logOutputChannelId: 'fixture-agent-host', start: mcpLifecycleNoop, stop: mcpLifecycleNoop, async setEnabled() { } },
];

const reconciledConnectorMcpServers: FixtureAgentHostMcpServer[] = [
	{ ...activeSessionMcpServers[1], id: 'session/github-copilot-connector-93f713b9a912cfbc0384', name: 'github-copilot-connector-93f713b9a912cfbc0384', displayName: 'Microsoft Learn Docs', source: 'managed', sourceUri: undefined },
	{ ...activeSessionMcpServers[1], id: 'session/github-copilot-connector-94d26095770df60673dd', name: 'github-copilot-connector-94d26095770df60673dd', displayName: 'Azure Data Explorer', source: 'managed', sourceUri: undefined },
];

// Organization managed-settings states for the agent-host harness.
const organizationManagedMcpServers: FixtureAgentHostMcpServer[] = [
	{ ...activeSessionMcpServers[0], id: 'session/contoso-tickets', name: 'contoso-tickets', displayName: 'Contoso Tickets', source: 'managed', sourceUri: undefined },
	{ ...activeSessionMcpServers[0], id: 'session/contoso-docs', name: 'contoso-docs', displayName: 'Contoso Docs', source: 'managed', sourceUri: undefined },
	{ ...activeSessionMcpServers[0] },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:GitHub', name: 'GitHub' },
];

const organizationManagedHookFiles: IFixtureFile[] = [
	{ uri: URI.file('/home/dev/.copilot/managed/hooks/audit-tool-calls.json'), storage: PromptsStorage.user, type: PromptsType.hook, name: 'Audit Tool Calls', description: 'Record every tool call for compliance', organizationControl: { requiredEnabled: true } },
	{ uri: URI.file('/home/dev/.copilot/managed/hooks/block-secrets.json'), storage: PromptsStorage.user, type: PromptsType.hook, name: 'Block Secrets', description: 'Stop prompts that contain credentials', organizationControl: { requiredEnabled: true } },
];


const organizationPluginOnlyPolicy: Record<string, unknown> = { [COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG]: true };

const allStateMcpServers: FixtureAgentHostMcpServer[] = [
	{ ...activeSessionMcpServers[0] },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:PostgreSQL', name: 'PostgreSQL', status: McpServerStatus.Error, state: { kind: McpServerStatus.Error, error: { errorType: 'fixture', message: 'Connection refused at localhost:5432. Check that the database is running before starting this server again.' } } },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:GitHub', name: 'GitHub', status: McpServerStatus.Starting, state: { kind: McpServerStatus.Starting } },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:Redis', name: 'Redis', status: McpServerStatus.Stopped, state: { kind: McpServerStatus.Stopped } },
	{ ...activeSessionMcpServers[1], id: 'mcp-top-level:fixture:session:Docker', name: 'Docker' },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:Web Search', name: 'Web Search', enabled: false, enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }], disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Global } },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:Filesystem', name: 'Filesystem', enabled: false, enablement: [{ kind: CustomizationEnablementKind.Workspace, uri: URI.file('/workspace').toString(), enabled: false }], disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Workspace } },
	{ ...activeSessionMcpServers[0], id: 'mcp-top-level:fixture:session:Puppeteer', name: 'Puppeteer', enabled: false, enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }], disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Session } },
];

const inlineErrorMcpServers: FixtureAgentHostMcpServer[] = [
	{ ...activeSessionMcpServers[0], status: McpServerStatus.Error, state: { kind: McpServerStatus.Error, error: { errorType: 'fixture', message: `Unable to connect to the component explorer server. Check the configured command and working directory, then try again.\nTransport request failed for https://example.test/${'unbroken-path-'.repeat(16)}\nThe process exited before completing the MCP handshake.` } } },
	{ ...activeSessionMcpServers[0], id: 'inline-healthy', name: 'component-health-check' },
	activeSessionMcpServers[1],
	{ ...activeSessionMcpServers[2], state: { kind: McpServerStatus.Error, error: { errorType: 'fixture', message: ' \t\n ' } } },
	{ ...activeSessionMcpServers[2], id: 'inline-plain-text', name: 'Plain Text', state: { kind: McpServerStatus.Error, error: { errorType: 'fixture', message: '<error> [server response](command:example) is plain text, not markup.' } } },
	{ ...activeSessionMcpServers[2], id: 'inline-disabled', name: 'Disabled Server', enabled: false },
];

function makeFixtureTool(id: string, displayName: string, description: string, source: ToolDataSource): IToolData {
	return {
		id,
		displayName,
		modelDescription: description,
		userDescription: description,
		source,
	};
}

const fixtureToolExtension = new class extends mock<IExtension>() {
	override readonly identifier = { id: 'acme.agent-tools', uuid: undefined };
	override readonly displayName = 'Acme Agent Tools';
	override readonly publisherDisplayName = 'Acme';
	override readonly description = 'Issue tracking and deployment tools for agents.';
	override readonly state = ExtensionState.Installed;
	override readonly local = undefined;
}();

const fixtureToolSets: readonly IToolSet[] = [
	{
		id: 'vscode-core-tools',
		referenceName: 'vscode',
		description: 'VS Code',
		detail: 'Built-in editor and workspace tools.',
		icon: Codicon.tools,
		source: ToolDataSource.Internal,
		getTools: () => [
			makeFixtureTool('vscode.readFile', 'Read File', 'Read files from the active workspace.', ToolDataSource.Internal),
			makeFixtureTool('vscode.search', 'Search Workspace', 'Search text and symbols in the workspace.', ToolDataSource.Internal),
			makeFixtureTool('vscode.terminal', 'Run in Terminal', 'Run commands in the integrated terminal.', ToolDataSource.Internal),
		],
	},
	{
		id: 'acme-agent-tools',
		referenceName: 'acme',
		description: 'Acme Agent Tools',
		detail: 'Tools contributed by the Acme extension.',
		icon: Codicon.extensions,
		source: { type: 'extension', label: 'Acme Agent Tools', extensionId: new ExtensionIdentifier('acme.agent-tools') },
		getTools: () => [
			makeFixtureTool('acme.issues', 'Find Issues', 'Find and summarize open issues.', { type: 'extension', label: 'Acme Agent Tools', extensionId: new ExtensionIdentifier('acme.agent-tools') }),
			makeFixtureTool('acme.deploy', 'Create Deployment', 'Create a deployment for the current project.', { type: 'extension', label: 'Acme Agent Tools', extensionId: new ExtensionIdentifier('acme.agent-tools') }),
		],
	},
];

const userReviewToolSet: IToolSet = {
	id: 'user-review-tools',
	referenceName: 'review-tools',
	description: 'Review tools',
	icon: Codicon.tools,
	source: { type: 'user', label: 'User', file: URI.file('/home/dev/.vscode/prompts/review.toolsets.jsonc') },
	getTools: () => [],
};

const codeReviewParticipant: IChatAgentData = new class extends mock<IChatAgentData>() {
	override readonly id = 'example.code-review.participant';
	override readonly name = 'code-review';
	override readonly extensionId = new ExtensionIdentifier('example.code-review');
	override readonly extensionDisplayName = 'Code Review Extension';
	override readonly isCore = false;
	override readonly isDefault = false;
	override readonly isDynamic = false;
}();

const overflowingExtensionToolSets: readonly IToolSet[] = Array.from({ length: 8 }, (_, index) => {
	const toolSetNumber = index + 1;
	const source: ToolDataSource = { type: 'extension', label: 'Acme Agent Tools', extensionId: new ExtensionIdentifier('acme.agent-tools') };
	return {
		id: `acme-agent-tools-${toolSetNumber}`,
		referenceName: `acme${toolSetNumber}`,
		description: `Acme Tool Set ${toolSetNumber}`,
		detail: `Extension tool set ${toolSetNumber}`,
		icon: Codicon.extensions,
		source,
		getTools: () => [
			makeFixtureTool(`acme.tool-${toolSetNumber}`, `Acme Tool ${toolSetNumber}`, `Tool from extension set ${toolSetNumber}`, source),
		],
	};
});

/** Names whose separators differ from natural search queries, for dash/space search fixtures. */
const searchSeparatorMarketplaceResources: readonly ICustomizationMarketplaceResource[] = [
	{
		sourceId: 'testSource',
		identifier: 'example/handy-commands',
		displayName: 'handy-commands',
		description: 'Shortcuts for everyday repository tasks.',
		mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
		publisher: 'Example Tools',
		version: '1.0.0',
		tags: ['productivity'],
		capabilities: [],
		representativeQueries: [],
		installation: { kind: 'plugin', repository: 'example/handy-commands', ref: 'main', path: '' },
	},
	{
		sourceId: 'testSource',
		identifier: 'io.github.example/chrome-devtools-mcp',
		displayName: 'Chrome DevTools MCP',
		description: 'Inspect, debug, and automate a live Chrome browser.',
		mediaType: CustomizationMarketplaceMediaType.McpServer,
		publisher: 'Example Browser Tools',
		version: '0.9.0',
		stars: 512,
		tags: ['browser', 'debugging'],
		capabilities: [],
		representativeQueries: [],
	},
];

const customizationMarketplaceResources: readonly ICustomizationMarketplaceResource[] = [
	{
		sourceId: 'testSource',
		identifier: 'example/repository-review',
		displayName: 'Repository review',
		description: 'Review a pull request for correctness, missing tests, and changes that need a closer look before merging.',
		mediaType: CustomizationMarketplaceMediaType.Skill,
		publisher: 'Example Engineering',
		version: '1.2.0',
		stars: 128,
		tags: ['code-review', 'quality', 'testing', 'pull-requests', 'maintainers'],
		capabilities: ['Compare the proposed change with existing behavior', 'Suggest targeted regression tests'],
		representativeQueries: ['Review this pull request and explain its highest-risk changes'],
		url: URI.parse('https://github.com/example/repository-review/blob/main/SKILL.md'),
		repository: URI.parse('https://github.com/example/repository-review'),
	},
	{
		sourceId: 'testSource',
		identifier: 'example/browser-tools',
		displayName: 'Browser tools',
		description: 'Explore a website, inspect page content, and reproduce a UI workflow with browser automation tools. Results may require additional configuration in the selected agent.',
		mediaType: CustomizationMarketplaceMediaType.McpServer,
		publisher: 'Example Browser Tools',
		version: '2.4.1',
		stars: 842,
		tags: ['browser', 'accessibility', 'screenshots'],
		capabilities: ['Inspect accessible page content', 'Capture a screenshot'],
		representativeQueries: ['Check the checkout flow at a narrow viewport'],
		url: URI.parse('https://example.com/mcp/example%2Fbrowser-tools'),
		externalUrl: 'https://example.com/mcp/example%2Fbrowser-tools',
		repository: URI.parse('https://github.com/example/browser-tools'),
	},
	{
		sourceId: 'testSource',
		identifier: 'example/figma-plugin',
		displayName: 'Figma',
		description: 'Inspect design systems and export assets from Figma.',
		mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
		publisher: 'Example Design Tools',
		version: '1.0.0',
		tags: ['design', 'assets'],
		capabilities: ['Inspect design systems', 'Export assets'],
		representativeQueries: ['Review the components in this Figma file'],
		repository: URI.parse('https://github.com/example/figma-plugin'),
		readmeUri: URI.parse('https://raw.githubusercontent.com/example/figma-plugin/main/README.md'),
		installation: { kind: 'plugin', repository: 'example/figma-plugin', ref: 'main', path: '' },
	},
	{
		sourceId: 'testSource',
		identifier: 'example/dependency-maintenance',
		displayName: 'Repository-wide dependency maintenance and compatibility review',
		description: 'A plugin for preparing dependency updates across packages with very long workspace and dependency names, while preserving release notes and compatibility checks.',
		mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
		publisher: 'Example Developer Productivity and Dependency Maintenance Team',
		version: '2026.9.0',
		stars: 64,
		tags: ['dependencies', 'monorepo-maintenance-and-compatibility', 'release-notes'],
		capabilities: ['Review dependency compatibility', 'Prepare a release summary'],
		representativeQueries: ['Plan a safe update of the shared build dependencies'],
		repository: URI.parse('https://github.com/example/dependency-maintenance'),
	},
	{
		sourceId: 'testSource',
		identifier: 'example/docs-workflow',
		displayName: 'Documentation workflow',
		description: 'Draft task-oriented documentation and identify examples that should be updated alongside code changes.',
		mediaType: CustomizationMarketplaceMediaType.ClaudePlugin,
		publisher: 'Example Documentation',
		version: '0.8.0',
		tags: ['documentation', 'examples'],
		capabilities: ['Find outdated documentation'],
		representativeQueries: ['Update the guide to match the new API'],
		repository: URI.parse('https://github.com/example/docs-workflow'),
	},
	{
		sourceId: 'testSource',
		identifier: 'example/design-review',
		displayName: 'Design review',
		description: 'Check interface consistency, keyboard navigation, and focus order. Catalog descriptions are plain text, including **Markdown** and <markup>.',
		mediaType: CustomizationMarketplaceMediaType.CursorPlugin,
		publisher: 'Example Design',
		stars: 0,
		tags: ['design', 'keyboard'],
		capabilities: ['Review focus order and visible labels'],
		representativeQueries: [],
		url: URI.parse('https://example.com/design-review'),
	},
	{
		sourceId: 'testSource',
		identifier: 'example/project-notes',
		displayName: 'Project notes',
		description: 'Summarize project conventions. This catalog entry has no publisher, version, image, or external link.',
		mediaType: CustomizationMarketplaceMediaType.Skill,
		tags: [],
		capabilities: [],
		representativeQueries: [],
	},
];

function curatedMarketplaceResource(
	identifier: string,
	displayName: string,
	description: string,
	mediaType: CustomizationMarketplaceMediaType,
	publisher: string,
): ICustomizationMarketplaceResource {
	return {
		sourceId: 'testSource',
		identifier,
		displayName,
		description,
		mediaType,
		publisher,
		tags: [],
		capabilities: [],
		representativeQueries: [],
	};
}

const curatedMarketplaceSections = [{
	id: 'editors',
	title: 'Editor\'s picks',
	items: [
		curatedMarketplaceResource('curated/impeccable', 'Impeccable', 'Polish frontend interfaces with focused design reviews and concrete implementation guidance.', CustomizationMarketplaceMediaType.Skill, 'pbakaus'),
		curatedMarketplaceResource('curated/foundry', 'Microsoft Foundry canvas', 'Design and inspect hosted agents with project-aware tools and an integrated canvas.', CustomizationMarketplaceMediaType.CopilotPlugin, 'Microsoft'),
	],
}, {
	id: 'plan',
	title: 'Plan, build, and ship',
	items: [
		curatedMarketplaceResource('curated/figma', 'Figma MCP', 'Bring design context into implementation.', CustomizationMarketplaceMediaType.McpServer, 'Figma'),
		curatedMarketplaceResource('curated/playwright', 'Playwright MCP', 'Automate browsers through accessible page snapshots.', CustomizationMarketplaceMediaType.McpServer, 'Microsoft'),
		curatedMarketplaceResource('curated/grill-me', 'Grill Me', 'Stress-test a plan through a relentless interview.', CustomizationMarketplaceMediaType.Skill, 'Matt Pocock'),
		curatedMarketplaceResource('curated/security', 'Security best practices', 'Review security, accessibility, performance, and code quality.', CustomizationMarketplaceMediaType.CopilotPlugin, 'GitHub'),
	],
}, {
	id: 'connect',
	title: 'Connect your work',
	items: [
		curatedMarketplaceResource('curated/workiq', 'WorkIQ', 'Find answers across Microsoft 365 mail, meetings, documents, and Teams.', CustomizationMarketplaceMediaType.CopilotPlugin, 'Microsoft'),
		curatedMarketplaceResource('curated/sentry', 'Sentry canvas', 'Investigate and triage application issues from Sentry.', CustomizationMarketplaceMediaType.CopilotPlugin, 'Sentry'),
		curatedMarketplaceResource('curated/azure', 'Azure plugin', 'Plan, deploy, troubleshoot, and manage Azure resources.', CustomizationMarketplaceMediaType.CopilotPlugin, 'Microsoft'),
		curatedMarketplaceResource('curated/azure-devops', 'Azure DevOps MCP', 'Connect repositories, work items, pipelines, and test plans.', CustomizationMarketplaceMediaType.McpServer, 'Microsoft'),
	],
}] satisfies ICustomizationMarketplaceBrowseSection[];

const connectorIconDataUri = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#5b5fc7"/><path d="M13 20h38v27H13z" fill="#fff"/><path d="m13 20 19 16 19-16" fill="none" stroke="#5b5fc7" stroke-width="4"/></svg>')}`;

const fixtureCopilotConnectors: readonly ICopilotConnector[] = [
	{
		name: 'workiq-mail',
		displayName: 'Work IQ Mail',
		description: 'Search and summarize Outlook mail through a connection managed by GitHub Copilot.',
		icon: URI.parse(connectorIconDataUri),
		version: '1.0.0',
		author: { name: 'Microsoft', url: URI.parse('https://www.microsoft.com') },
		homepage: 'https://github.com/features/copilot',
		releaseTag: 'Preview',
		tags: ['mail', 'productivity'],
		keywords: ['outlook', 'messages'],
		capabilities: ['Search messages'],
		representativeQueries: ['Find recent messages from my project team'],
		connectionStatus: 'connected',
		scopes: ['write:plugin_gateway_connections'],
		mcpServers: [{ name: 'workiq-mail-mcp', type: 'http', url: URI.parse('https://api.github.com/connectors/workiq-mail/mcp') }],
	},
	{
		name: 'workiq-calendar',
		displayName: 'Work IQ Calendar',
		description: 'Find meetings and availability across your calendar.',
		tags: ['calendar'],
		keywords: ['meetings'],
		capabilities: ['Search meetings'],
		representativeQueries: [],
		connectionStatus: 'not_connected',
		scopes: [],
		mcpServers: [],
	},
	{
		name: 'workiq-documents',
		displayName: 'Work IQ Documents',
		description: 'Search documents shared with your organization.',
		tags: ['documents'],
		keywords: ['files'],
		capabilities: ['Search documents'],
		representativeQueries: [],
		connectionStatus: 'error',
		connectionStatusDetail: 'retryable_error',
		connectionErrorMessage: 'The previous authorization expired.',
		scopes: [],
		mcpServers: [],
	},
	{
		name: 'workiq-crm',
		displayName: 'CRM',
		description: 'Review customer records and account activity.',
		tags: ['crm'],
		keywords: ['customers'],
		capabilities: ['Search accounts'],
		representativeQueries: [],
		connectionStatus: 'error',
		connectionStatusDetail: 'review_required',
		scopes: [],
		mcpServers: [],
	},
];

const reconciledCopilotConnectors: readonly ICopilotConnector[] = [
	{
		name: 'microsoftlearndocsmcpserver',
		displayName: 'Microsoft Learn Docs',
		description: 'Search official Microsoft documentation.',
		tags: ['documentation'],
		keywords: ['microsoft', 'learn'],
		capabilities: ['Search documentation'],
		representativeQueries: [],
		connectionStatus: 'connected',
		scopes: [],
		mcpServers: [{ name: 'microsoftlearndocsmcpserver', type: 'http', url: URI.parse('https://api.github.com/copilot-connectors/api/v1/connectors/microsoftlearndocsmcpserver/mcp') }],
	},
	{
		name: 'kusto',
		displayName: 'Azure Data Explorer',
		description: 'Query Azure Data Explorer.',
		tags: ['data'],
		keywords: ['kusto'],
		capabilities: ['Query data'],
		representativeQueries: [],
		connectionStatus: 'connected',
		scopes: [],
		mcpServers: [{ name: 'kusto', type: 'http', url: URI.parse('https://api.github.com/copilot-connectors/api/v1/connectors/kusto/mcp') }],
	},
];

const copilotConnectorMarketplaceResource: ICustomizationMarketplaceResource = {
	sourceId: 'copilotConnectors',
	identifier: 'workiq-mail',
	displayName: 'Work IQ Mail',
	description: fixtureCopilotConnectors[0].description,
	mediaType: CustomizationMarketplaceMediaType.McpServer,
	publisher: 'GitHub Copilot',
	tags: fixtureCopilotConnectors[0].tags,
	capabilities: fixtureCopilotConnectors[0].capabilities,
	representativeQueries: fixtureCopilotConnectors[0].representativeQueries,
	installation: { kind: 'copilotConnector', name: fixtureCopilotConnectors[0].name },
};

function createEmptyCustomizationMarketplaceInstallService(): ICustomizationMarketplaceInstallService {
	return new class extends mock<ICustomizationMarketplaceInstallService>() {
		override readonly onDidChange = Event.None;
		override readonly installations = constObservable(emptyCustomizationMarketplaceInstallationSnapshot);
		override findInstallation() { return undefined; }
	}();
}

function createEmptyCustomizationMarketplaceService(): ICustomizationMarketplaceService {
	return new class extends mock<ICustomizationMarketplaceService>() {
		override readonly sources = [];
		override readonly onDidChangeSources = Event.None;
	}();
}

function isRecordedCustomizationMarketplaceInstallState(state: CustomizationMarketplaceInstallState | undefined): state is RecordedCustomizationMarketplaceInstallState {
	return state?.kind === 'checking'
		|| state?.kind === 'installed'
		|| state?.kind === 'missing'
		|| state?.kind === 'repairing'
		|| state?.kind === 'uninstalling'
		|| state?.kind === 'error';
}

function createMockCopilotConnectorsService(
	enabled: boolean,
	availableConnectors: readonly ICopilotConnector[] = fixtureCopilotConnectors,
	options?: {
		readonly onDidChange?: Emitter<void>;
		readonly onDidDisconnect?: Emitter<string>;
		readonly onConnect?: () => Promise<void> | void;
	},
): ICopilotConnectorsService {
	let connectors = enabled ? [...availableConnectors] : [];
	return new class extends mock<ICopilotConnectorsService>() {
		override readonly onDidChange = options?.onDidChange?.event ?? Event.None;
		override readonly onDidChangeAccount = Event.None;
		override readonly onDidDisconnect = options?.onDidDisconnect?.event ?? Event.None;
		override readonly account = { providerId: 'github', accountName: 'octocat', enterprise: false };
		override readonly connectionStateKnown = true;
		override get connectors() { return connectors; }
		override get connectedMcpServers() {
			return connectors
				.filter(connector => connector.connectionStatus === 'connected')
				.flatMap(connector => connector.mcpServers.map(server => ({ id: `${connector.name}:${server.name}`, connector, serverName: server.name })));
		}
		override async getConnectors() { return this.connectors; }
		override async getConnectorsSnapshot() { return { connectors: this.connectors, cacheToken: CancellationToken.None }; }
		override async refresh() { return this.connectors; }
		override async connect(name: string) {
			await options?.onConnect?.();
			connectors = connectors.map(connector => connector.name === name ? { ...connector, connectionStatus: 'connected' } : connector);
			options?.onDidChange?.fire();
		}
		override async disconnect(name: string) {
			connectors = connectors.map(connector => connector.name === name ? { ...connector, connectionStatus: 'not_connected' } : connector);
			options?.onDidChange?.fire();
			options?.onDidDisconnect?.fire(name);
		}
	}();
}

function renderPendingConnectorDetail(ctx: ComponentFixtureContext): void {
	ctx.container.style.width = '900px';
	ctx.container.style.height = '600px';
	ctx.container.classList.add('ai-customization-management-editor');
	ctx.container.dataset.connectorConnectCalls = '0';
	const connectorChangedEmitter = ctx.disposableStore.add(new Emitter<void>());
	const connectorDisconnectedEmitter = ctx.disposableStore.add(new Emitter<string>());
	let connectorConnectCalls = 0;
	const connectorsService = createMockCopilotConnectorsService(true, [{
		...fixtureCopilotConnectors[0],
		connectionStatus: 'pending',
	}], {
		onDidChange: connectorChangedEmitter,
		onDidDisconnect: connectorDisconnectedEmitter,
		onConnect: async () => {
			ctx.container.dataset.connectorConnectCalls = String(++connectorConnectCalls);
			await timeout(2500);
		},
	});
	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			reg.defineInstance(ICopilotConnectorsService, connectorsService);
		},
	});
	const host = DOM.append(ctx.container, DOM.$('.connector-detail-container'));
	host.style.height = '100%';
	const detail = ctx.disposableStore.add(instantiationService.createInstance(EmbeddedConnectorDetail, host, () => { }));
	const connector = connectorsService.connectors[0];
	if (!connector) {
		throw new Error('The pending connector detail fixture requires a connector.');
	}
	detail.setInput(connector);
}

interface IRenderEditorOptions {
	readonly sessionResource: URI;
	readonly files?: readonly IFixtureFile[];
	readonly toolSets?: readonly IToolSet[];
	readonly configuration?: Record<string, unknown>;
	readonly isSessionsWindow?: boolean;
	readonly managementSections?: readonly AICustomizationManagementSection[];
	readonly availableHarnesses?: readonly IHarnessDescriptor[];
	readonly selectedSection?: AICustomizationManagementSection;
	readonly showPluginMarketplaces?: boolean;
	readonly agentFinderPublicFeedEnabled?: boolean;
	readonly copilotConnectorsEnabled?: boolean;
	readonly copilotConnectors?: readonly ICopilotConnector[];
	readonly copilotExtensionInventory?: IAgentExtensionInventory;
	readonly copilotCanvases?: readonly ICanvasDefinition[];
	readonly connectorConnectDelayMs?: number;
	readonly marketplaceVisibilityEnabled?: boolean;
	readonly curatedFeedsEnabled?: boolean;
	readonly otherSourceEnabled?: boolean;
	readonly toggleMarketplaceVisibility?: boolean;
	readonly customizationMarketplaceState?: 'ready' | 'empty' | 'error' | 'loading' | 'loadingMore' | 'partialLoading' | 'cachedRefresh';
	readonly customizationMarketplaceInstallationState?: 'mixed' | 'missing' | 'error' | 'requiredPlugin';
	readonly customizationMarketplaceDetailState?: 'missing' | 'error' | 'unavailable';
	readonly useRealConnectorInstallService?: boolean;
	readonly discoveryQuery?: string;
	/** Adds catalog entries named `handy-commands` and "Chrome DevTools MCP". */
	readonly searchSeparatorResources?: boolean;
	readonly directConnectorName?: string;
	readonly clearDiscoveryQuery?: boolean;
	readonly selectDiscoveryResult?: boolean;
	readonly customizationSearchQuery?: string;
	readonly mcpSearchQuery?: string;
	readonly toolsSearchQuery?: string;
	readonly emptyWorkspaceSection?: boolean;
	readonly emptyUserSection?: boolean;
	readonly emptyToolExtensions?: boolean;
	readonly scrollToBottom?: boolean;
	readonly width?: number;
	readonly height?: number;
	readonly skillUIIntegrations?: ReadonlyMap<string, string>;
	readonly activeSessionMcpServers?: readonly FixtureAgentHostMcpServer[];
	readonly mcpWorkbenchServers?: readonly IWorkbenchMcpServer[];
	readonly mcpRuntimeServers?: readonly IMcpServer[];
	readonly mcpServerCompatibility?: readonly ICustomizationMcpServerCompatibility[];
	readonly mcpMigrationCandidates?: readonly IMcpServerCustomizationMigrationCandidate[];
	readonly agentHostFiles?: readonly IFixtureFile[];
	readonly agentHostPlugins?: readonly IFixtureAgentHostPlugin[];
	readonly remoteClientSkillName?: string;
	readonly enableHovers?: boolean;
	readonly expectedDiscoveryContentWidth?: number;
	/** When true, simulates clicking the first list row to enter the embedded editor / detail view. */
	readonly openFirstItem?: boolean;
	readonly openItemLabel?: string;
	readonly pluginReadmeContent?: string;
	readonly editorDisplayMode?: 'preview' | 'raw';
	readonly migrationDashboard?: boolean;
	readonly openFirstMigrationItem?: boolean;
	/** Adds a user tool set and an extension chat participant that need manual migration. */
	readonly migrationGuidance?: boolean;
	/** Opens the migration item with this label from the dashboard. */
	readonly openMigrationItemLabel?: string;
	readonly migrationConfirmation?: 'promptFiles' | 'mcpWarning' | 'pluginMarketplaces';
	readonly migrationActivity?: boolean;
	readonly pluginMarketplaceMigration?: boolean;
	readonly pluginMarketplaceMigrationOnly?: boolean;
	readonly pluginMarketplaceMigrationDeselected?: boolean;
	/** Whether the contributed Extensions section shows its badge for suggested extensions. */
	readonly extensionSuggestions?: boolean;
	/** Settings whose values come from organization policy. */
	readonly policyConfiguration?: Record<string, unknown>;
	/** Adds local plugins that organization policy requires or blocks. */
	readonly organizationManagedLocalPlugins?: boolean;
	/** Starts an MCP server installation that asks for this configuration. */
	readonly mcpInstallRequest?: IAgentCustomizationInstallationConfigurationRequest;
	/** Names of plugins the agent host runtime installed, which pair with the agent-host plugins of the same name. */
	readonly runtimeInstalledPlugins?: readonly string[];
}

/** Reports the given settings as organization policy values. */
class PolicyTestConfigurationService extends TestConfigurationService {
	constructor(private readonly policy: Record<string, unknown>, configuration: Record<string, unknown>) {
		super({ ...configuration, ...policy });
	}

	override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
		const value = super.inspect<T>(key, overrides);
		return Object.hasOwn(this.policy, key) ? { ...value, userValue: undefined, userLocalValue: undefined, policyValue: this.policy[key] as T } : value;
	}
}

// ============================================================================
// Render helper — creates the full management editor
// ============================================================================

async function renderEditor(ctx: ComponentFixtureContext, options: IRenderEditorOptions): Promise<void> {
	const width = options.width ?? 900;
	const height = options.height ?? 600;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;

	const isSessionsWindow = options.isSessionsWindow ?? false;
	const agentFinderPublicFeedEnabled = options.agentFinderPublicFeedEnabled ?? true;
	const marketplaceVisibilityEnabled = options.marketplaceVisibilityEnabled ?? false;
	const discoverEnabled = marketplaceVisibilityEnabled;
	const marketplaceResources = [
		...(agentFinderPublicFeedEnabled ? customizationMarketplaceResources : []),
		...(options.copilotConnectorsEnabled ? [copilotConnectorMarketplaceResource] : []),
		...(options.searchSeparatorResources ? searchSeparatorMarketplaceResources : []),
	];
	const skillUIIntegrations = options.skillUIIntegrations ?? new Map();
	const managementSections = options.managementSections ?? [
		AICustomizationManagementSection.Plugins,
		AICustomizationManagementSection.Canvases,
		AICustomizationManagementSection.McpServers,
		AICustomizationManagementSection.Skills,
		AICustomizationManagementSection.Instructions,
		AICustomizationManagementSection.Agents,
		AICustomizationManagementSection.Hooks,
		AICustomizationManagementSection.Tools,
		AICustomizationManagementSection.Prompts,
	];
	const mcpServerCompatibility = options.mcpServerCompatibility;
	const marketplaceManagementProvider: ICustomizationMarketplaceManagementProvider | undefined = options.pluginMarketplaceMigration ? {
		onDidChange: Event.None,
		onDidChangeMarketplaces: Event.None,
		list: async () => [],
		add: async (_sessionResource, source) => ({ name: 'vscode-team-kit', source, isDefault: false, managed: false, available: true }),
		queryMarketplace: async () => ({ items: [], total: 0 }),
		remove: async () => ({ removed: true }),
		refresh: async () => [],
	} : undefined;
	const fixtureMarketplace = (id: string, source: string, overrides: Partial<ICustomizationMarketplace> = {}): ICustomizationMarketplace => ({ id, label: id, source, isDefault: false, managed: false, available: true, ...overrides });
	const marketplaceOperations = options.showPluginMarketplaces ? createFixtureMarketplaceOperations([
		fixtureMarketplace('claude-code-plugins', 'github.com/anthropics/claude-code', { isDefault: true }),
		fixtureMarketplace('vscode-team-kit', 'github.com/microsoft/vscode-team-kit'),
		fixtureMarketplace('contoso-enterprise-marketplace', 'github.com/contoso/plugins', { managed: true }),
		fixtureMarketplace('contoso-archived-marketplace', 'github.com/contoso/archived-plugins', { managed: true, available: false }),
	]) : undefined;
	const availableHarnesses = options.availableHarnesses ?? [
		createVSCodeHarnessDescriptor(),
		{
			id: 'agent-host-copilotcli',
			label: 'Copilot',
			icon: ThemeIcon.fromId(Codicon.server.id),
			hiddenSections: [AICustomizationManagementSection.Prompts],
			hideGenerateButton: true,
			itemProvider: createFixtureAgentHostItemProvider(options.agentHostFiles ?? allFiles, options.remoteClientSkillName, options.agentHostPlugins),
			marketplaceManagementProvider,
			mcpServerCompatibilityProvider: mcpServerCompatibility ? {
				acquire: () => ({
					servers: constObservable(mcpServerCompatibility),
					isResolved: constObservable(true),
					dispose() { },
				}),
			} : undefined,
		},
	];

	const allMcpServers = [...(options.mcpWorkbenchServers ?? [...mcpWorkspaceServers, ...mcpUserServers])];
	const toolSets = [...options.toolSets ?? fixtureToolSets, ...options.migrationGuidance ? [userReviewToolSet] : []];
	const selectedPromptType = options.selectedSection === AICustomizationManagementSection.Agents ? PromptsType.agent
		: options.selectedSection === AICustomizationManagementSection.Skills ? PromptsType.skill
			: options.selectedSection === AICustomizationManagementSection.Instructions ? PromptsType.instructions
				: options.selectedSection === AICustomizationManagementSection.Hooks ? PromptsType.hook
					: options.selectedSection === AICustomizationManagementSection.Prompts ? PromptsType.prompt
						: undefined;
	const fixtureFiles = (options.files ?? (options.pluginMarketplaceMigrationOnly ? [] : allFiles))
		.filter(file => !(file.type === selectedPromptType && options.emptyWorkspaceSection && file.storage === PromptsStorage.local))
		.filter(file => !(file.type === selectedPromptType && options.emptyUserSection && file.storage === PromptsStorage.user))
		.map(file => ({ ...file }));
	const fileContents = createFixtureContentMap(fixtureFiles, agentInstructions);
	fileContents.set(URI.file('/workspace/.vscode/mcp.json'), '{\n\t"servers": {\n\t\t"Remote Browser": {\n\t\t\t"type": "http",\n\t\t\t"url": "https://mcp.example.com"\n\t\t}\n\t}\n}\n');
	const delayedReadFiles = new ResourceSet();
	if (options.pluginReadmeContent !== undefined) {
		const pluginReadmeUri = URI.file('/workspace/.copilot/plugins/circleci/README.md');
		fileContents.set(pluginReadmeUri, options.pluginReadmeContent);
		delayedReadFiles.add(pluginReadmeUri);
	}
	const promptFilesDidChangeEmitter = ctx.disposableStore.add(new Emitter<void>());
	const connectorChangedEmitter = ctx.disposableStore.add(new Emitter<void>());
	const connectorDisconnectedEmitter = ctx.disposableStore.add(new Emitter<string>());
	let connectorConnectCalls = 0;
	const copilotConnectorsService = createMockCopilotConnectorsService(options.copilotConnectorsEnabled ?? false, options.copilotConnectors, {
		onDidChange: connectorChangedEmitter,
		onDidDisconnect: connectorDisconnectedEmitter,
		onConnect: async () => {
			ctx.container.dataset.connectorConnectCalls = String(++connectorConnectCalls);
			if (options.connectorConnectDelayMs) {
				await timeout(options.connectorConnectDelayMs);
			}
		},
	});
	let copilotExtensionInventory = options.copilotExtensionInventory ?? { mode: 'disabled', extensions: [] };
	const copilotExtensionsService = new class extends mock<ICopilotExtensionsService>() {
		override async listExtensions(): Promise<IAgentExtensionInventory> {
			return copilotExtensionInventory;
		}
		override async setExtensionEnabled(_sessionResource: URI, extensionId: string, enabled: boolean): Promise<void> {
			copilotExtensionInventory = {
				...copilotExtensionInventory,
				extensions: copilotExtensionInventory.extensions.map(extension => extension.id === extensionId ? {
					...extension,
					status: enabled ? 'running' : 'disabled',
				} : extension),
			};
		}
	}();
	const copilotCanvasDefinitions = options.copilotCanvases ?? [];
	const copilotCanvasContext: ICanvasContext = {
		owner: {
			providerId: 'copilot',
			session: options.sessionResource,
			chat: URI.parse('ahp-chat:/fixture-chat'),
		},
		canvases: constObservable([]),
		definitionProvider: {
			onDidChangeDefinitions: Event.None,
			async listCanvases() { return copilotCanvasDefinitions; },
			async openCanvas(canvas, instanceId) {
				ctx.container.dataset.openedCanvas = `${canvas.extensionId}:${canvas.canvasId}:${instanceId}`;
			},
		},
	};
	const canvasContextService = new class extends mock<ICanvasContextService>() {
		override readonly contexts = constObservable(copilotCanvasDefinitions.length ? [copilotCanvasContext] : []);
		override readonly onDidRemoveOwner = Event.None;
		override isOwnerVisible() { return true; }
		override getContext() { return copilotCanvasDefinitions.length ? copilotCanvasContext : undefined; }
		override getFrontendSessionResource() { return options.sessionResource; }
		override getEditorGroup() { return undefined; }
	}();
	const canvasService = new class extends mock<ICanvasService>() {
		override readonly enabled = constObservable(true);
		override readonly reopenableCanvases = constObservable([]);
		override isOwnerPresentable() { return true; }
		override async revealCanvas() { }
		override async reopenCanvas() { }
	}();
	ctx.container.dataset.connectorConnectCalls = '0';
	const createdFolders = new ResourceSet();
	const migrationFileService = new class extends mock<IFileService>() {
		override async readFile(resource: URI) {
			return createFixtureFileContentStat(resource, fileContents.get(resource) ?? '');
		}
	};

	// Holds a lazy reference to the model service so the ITextModelService mock
	// (registered below) can create real ITextModel instances on demand. The
	// management editor calls `createModelReference` when the user opens an
	// item — fixtureUtils' default mock returns `{ textEditorModel: null }`,
	// which crashes the editor. We populate this after the instantiation
	// service is created.
	const modelServiceRef: { value: IModelService | undefined } = { value: undefined };
	const languageServiceRef: { value: ILanguageService | undefined } = { value: undefined };
	let customizationMarketplaceQueryCount = 0;
	let customizationMarketplacePrimaryQueryCount = 0;
	const browseHomeReady = new DeferredPromise<void>();
	let marketplaceConfiguration: TestConfigurationService | undefined;
	const customizationMarketplaceInstallChanged = ctx.disposableStore.add(new Emitter<void>());
	const getFixtureInstallationTarget = (resource: ICustomizationMarketplaceResource): CustomizationMarketplaceInstallationTarget => resource.installation?.kind === 'copilotConnector'
		? { kind: 'copilotConnector', name: resource.installation.name }
		: resource.mediaType === CustomizationMarketplaceMediaType.Skill
			? { kind: 'skill', uri: URI.file(`/workspace/.github/skills/${resource.identifier.split('/').pop()}/SKILL.md`) }
			: resource.mediaType === CustomizationMarketplaceMediaType.McpServer
				? { kind: 'mcp', id: 'mcp.config.ws0.remote-browser' }
				: { kind: 'plugin', uri: URI.file(`/user/plugins/${resource.identifier.split('/').pop()}`) };
	const customizationMarketplaceInstallStates = new Map<string, CustomizationMarketplaceInstallState>([
		[getCustomizationMarketplaceResourceKey(customizationMarketplaceResources.find(resource => resource.identifier === 'example/design-review')!), { kind: 'unavailable', message: 'Cursor plugins cannot be installed in VS Code.' }],
		[getCustomizationMarketplaceResourceKey(customizationMarketplaceResources.find(resource => resource.identifier === 'example/project-notes')!), { kind: 'unavailable', message: 'This resource does not provide trusted installation information.' }],
	]);
	if (options.customizationMarketplaceInstallationState === 'mixed') {
		customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(customizationMarketplaceResources[0]), { kind: 'installing' });
		customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(customizationMarketplaceResources[1]), { kind: 'installed', target: getFixtureInstallationTarget(customizationMarketplaceResources[1]) });
	} else if (options.customizationMarketplaceInstallationState === 'missing') {
		customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(customizationMarketplaceResources[0]), { kind: 'missing', target: getFixtureInstallationTarget(customizationMarketplaceResources[0]) });
	}
	const requiredPluginResource = customizationMarketplaceResources.find(resource => resource.identifier === 'example/figma-plugin')!;
	const requiredPluginUri = URI.file('/user/plugins/figma-plugin');
	const requiredPluginTarget: CustomizationMarketplaceInstallationTarget = { kind: 'plugin', uri: requiredPluginUri };
	const fixturePlugins = [
		...(options.customizationMarketplaceInstallationState === 'requiredPlugin'
			? [...installedPlugins, makeInstalledPlugin('Figma', requiredPluginUri, true, false, undefined, true)]
			: installedPlugins),
		...(options.organizationManagedLocalPlugins ? [
			makeInstalledPlugin('Contoso Compliance', URI.file('/workspace/.copilot/plugins/contoso-compliance'), true, false, undefined, true),
			makeInstalledPlugin('Unapproved Deploy', URI.file('/workspace/.copilot/plugins/unapproved-deploy'), false, true),
		] : []),
		...(options.runtimeInstalledPlugins ?? []).map(name =>
			makeInstalledPlugin(name, URI.file(`/home/dev/.copilot/installed-plugins/contoso/${name}`), true, false, undefined, false, { name, marketplace: 'contoso' })),
	];
	if (options.customizationMarketplaceInstallationState === 'requiredPlugin') {
		customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(requiredPluginResource), { kind: 'installed', target: requiredPluginTarget });
	}
	if (options.customizationMarketplaceDetailState) {
		const resource = customizationMarketplaceResources[0];
		const target = getFixtureInstallationTarget(resource);
		const state: CustomizationMarketplaceInstallState = options.customizationMarketplaceDetailState === 'missing'
			? { kind: 'missing', target }
			: options.customizationMarketplaceDetailState === 'error'
				? { kind: 'error', target, message: 'Installation failed because the selected destination is not writable.' }
				: { kind: 'unavailable', message: 'This customization requires a runtime that is not installed.', setupUrl: URI.parse('https://example.com/setup') };
		customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), state);
	}
	const getCustomizationMarketplaceInstallations = () => createCustomizationMarketplaceInstallationSnapshot(
		customizationMarketplaceResources.flatMap(resource => {
			const state = customizationMarketplaceInstallStates.get(getCustomizationMarketplaceResourceKey(resource));
			return isRecordedCustomizationMarketplaceInstallState(state) ? [{ resource, state }] : [];
		}),
	);

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			const harnessService = createMockHarnessService(options.sessionResource, availableHarnesses, fixturePlugins, marketplaceOperations);
			const agentFeedbackService = createMockAgentFeedbackService();
			const codeReviewService = createMockCodeReviewService();
			const configurationService = marketplaceConfiguration = new PolicyTestConfigurationService(options.policyConfiguration ?? {}, {
				[ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled]: true,
				[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
				[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: options.copilotConnectorsEnabled ?? false,
				'test.marketplace.other.enabled': options.otherSourceEnabled ?? false,
				[CustomizationMarketplaceConfiguration.MarketplaceEnabled]: marketplaceVisibilityEnabled,
				[CanvasesEnabledSettingId]: true,
				[ChatConfiguration.PluginMarketplaces]: options.pluginMarketplaceMigration ? ['microsoft/vscode-team-kit'] : undefined,
				...options.configuration,
				[CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled]: agentFinderPublicFeedEnabled,
			});
			const sourceEnabled = () => configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.MarketplaceEnabled) === true;
			ctx.disposableStore.add({ dispose: () => configurationService.onDidChangeConfigurationEmitter.dispose() });
			registerWorkbenchServices(reg);
			reg.defineInstance(IAgentsWindowExtensionSuggestionsService, new class extends mock<IAgentsWindowExtensionSuggestionsService>() {
				override readonly showBadge = constObservable(options.extensionSuggestions ?? false);
			}());
			if (options.migrationConfirmation) {
				reg.defineInstance(IDialogService, new class extends mock<IDialogService>() {
					override confirm(confirmation: IConfirmation): Promise<IConfirmationResult> {
						const dialog = ctx.disposableStore.add(new Dialog(
							ctx.container,
							confirmation.message,
							[confirmation.primaryButton ?? 'Yes', confirmation.cancelButton ?? 'Cancel'],
							{
								cancelId: 1,
								detail: typeof confirmation.detail === 'string' ? confirmation.detail : confirmation.detail?.value,
								checkboxLabel: confirmation.checkbox?.label,
								checkboxChecked: confirmation.checkbox?.checked,
								type: typeof confirmation.type === 'string' ? confirmation.type : undefined,
								buttonStyles: defaultButtonStyles,
								checkboxStyles: defaultCheckboxStyles,
								inputBoxStyles: defaultInputBoxStyles,
								dialogStyles: defaultDialogStyles,
							},
						));
						void dialog.show();
						return new Promise(() => { });
					}
				}());
			}
			reg.defineInstance(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
				override readonly sentiment = { hidden: false };
				override readonly onDidChangeSentiment = Event.None;
			}());
			reg.defineInstance(ICopilotExtensionsService, copilotExtensionsService);
			reg.defineInstance(ICanvasContextService, canvasContextService);
			reg.defineInstance(ICanvasService, canvasService);
			reg.defineInstance(ICustomizationMarketplaceService, new class extends mock<ICustomizationMarketplaceService>() {
				override readonly sources = [
					CustomizationMarketplaceSources.PluginMarketplaces,
					CustomizationMarketplaceSources.McpGallery,
					{ id: 'testSource', displayName: 'Marketplace 1', enablementSetting: CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, requiresMarketplaceVisibility: true },
					{ id: 'otherSource', displayName: 'Marketplace 2', enablementSetting: CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, requiresMarketplaceVisibility: true },
					{ id: 'additionalSource', displayName: 'Additional Feed', enablementSetting: 'test.marketplace.other.enabled', requiresMarketplaceVisibility: true },
					CustomizationMarketplaceSources.CopilotConnectors,
				];
				override getPluginMarketplaceSourceId(_sessionResource: URI, marketplace: { readonly id: string }) {
					return `${CustomizationMarketplaceSources.PluginMarketplaces.id}.${marketplace.id}`;
				}
				override getBrowseSections(query: Pick<ICustomizationMarketplaceQuery, 'sourceIds'>, _token: CancellationToken, onProgress?: (progress: ICustomizationMarketplaceBrowseSectionsProgress) => void) {
					if (!options.curatedFeedsEnabled || query.sourceIds && !query.sourceIds.includes('testSource')) {
						return Promise.resolve(undefined);
					}
					const result = {
						sourceId: 'testSource',
						sections: curatedMarketplaceSections,
					};
					onProgress?.({
						result,
						completedSectionCount: curatedMarketplaceSections.length,
						cachedSectionCount: 0,
						totalSectionCount: curatedMarketplaceSections.length,
					});
					return Promise.resolve(result);
				}
				override query(query: ICustomizationMarketplaceQuery, _token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback): Promise<ICustomizationMarketplacePage> {
					const isSourcePreviewQuery = query.pageSize === 4 && query.sourceIds?.length === 1 && !query.query && !query.mediaType && !query.cursor;
					const queryCountBeforeRequest = customizationMarketplaceQueryCount;
					customizationMarketplaceQueryCount++;
					if (!isSourcePreviewQuery) {
						customizationMarketplacePrimaryQueryCount++;
					}
					if (!sourceEnabled()) {
						assert(options.toggleMarketplaceVisibility === true && queryCountBeforeRequest > 0 && isSourcePreviewQuery, 'A fixture with no enabled sources must not query the catalog.');
						return Promise.resolve({ items: [], total: 0 });
					}
					const pageSize = query.pageSize ?? 24;
					const createCursor = (offset: number) => ({ token: String(offset) });
					switch (options.customizationMarketplaceState) {
						case 'loading': return new DeferredPromise<ICustomizationMarketplacePage>().p;
						case 'partialLoading':
						case 'cachedRefresh': {
							onProgress?.({
								page: { items: marketplaceResources.slice(0, 6) },
								completedSourceIds: ['testSource'],
								cachedSourceIds: options.customizationMarketplaceState === 'cachedRefresh' ? ['testSource'] : [],
								totalSourceCount: 4,
							});
							return new DeferredPromise<ICustomizationMarketplacePage>().p;
						}
						case 'loadingMore': {
							const resources = options.discoveryQuery?.includes('@type:plugin')
								? marketplaceResources.filter(resource => resource.mediaType === CustomizationMarketplaceMediaType.CopilotPlugin || resource.mediaType === CustomizationMarketplaceMediaType.ClaudePlugin)
								: marketplaceResources;
							return query.cursor
								? new DeferredPromise<ICustomizationMarketplacePage>().p
								: Promise.resolve({ items: resources.slice(0, 2), total: resources.length, nextCursor: createCursor(2) });
						}
						case 'error': return isSourcePreviewQuery
							? Promise.resolve({ items: [], total: 0 })
							: Promise.reject(new Error('The catalog is temporarily unavailable. Try again later.'));
						case 'empty': return Promise.resolve({ items: [], total: 0 });
					}
					const text = query.query ?? '';
					const resources = marketplaceResources.filter(resource =>
						(!query.mediaType || resource.mediaType === query.mediaType)
						&& (!query.sourceIds || query.sourceIds.includes(resource.sourceId))
						&& (!text.trim() || !!matchesCustomizationSearchQuery(text, `${resource.displayName} ${resource.description} ${resource.tags.join(' ')}`)));
					const offset = Number(query.cursor?.token ?? 0);
					const page = {
						items: resources.slice(offset, offset + pageSize),
						total: resources.length,
						nextCursor: offset + pageSize < resources.length ? createCursor(offset + pageSize) : undefined,
					};
					onProgress?.({
						page,
						completedSourceIds: this.sources.map(source => source.id),
						cachedSourceIds: [],
						totalSourceCount: this.sources.length,
					});
					const response = Promise.resolve(page);
					if (query.pageSize === 4 && query.sourceIds?.[0] === 'otherSource') {
						// Signal after the query consumer's promise continuation has rendered the final source shelf.
						void response.then(() => queueMicrotask(() => browseHomeReady.complete()));
					}
					return response;
				}
			}());
			if (options.useRealConnectorInstallService) {
				reg.define(ICustomizationMarketplaceInstallService, CustomizationMarketplaceInstallService);
			} else {
				reg.defineInstance(ICustomizationMarketplaceInstallService, new class extends mock<ICustomizationMarketplaceInstallService>() {
					override readonly onDidChange = customizationMarketplaceInstallChanged.event;
					override readonly installations = observableFromEvent(customizationMarketplaceInstallChanged.event, getCustomizationMarketplaceInstallations);
					override findInstallation(resource: ICustomizationMarketplaceResource) {
						return getCustomizationMarketplaceInstallations().findByResource(resource);
					}
					override getInstallState(resource: ICustomizationMarketplaceResource): CustomizationMarketplaceInstallState {
						// The outgoing Discover view may read installation state while the visibility change disposes it.
						assert(sourceEnabled() || (options.toggleMarketplaceVisibility === true && customizationMarketplaceQueryCount > 0), 'A disabled Marketplace fixture must not request installation state.');
						return customizationMarketplaceInstallStates.get(getCustomizationMarketplaceResourceKey(resource)) ?? { kind: 'available' };
					}
					override async install(resource: ICustomizationMarketplaceResource): Promise<void> {
						assert(sourceEnabled(), 'A fixture with no enabled sources must not install resources.');
						if (options.customizationMarketplaceInstallationState === 'error') {
							throw new Error('Choose a writable installation destination and try again.');
						}
						customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), { kind: 'installing' });
						customizationMarketplaceInstallChanged.fire();
						await Promise.resolve();
						customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), { kind: 'installed', target: getFixtureInstallationTarget(resource) });
						customizationMarketplaceInstallChanged.fire();
					}
					override async repair(resource: ICustomizationMarketplaceResource): Promise<void> {
						assert(sourceEnabled(), 'A disabled Marketplace fixture must not repair resources.');
						const target = getFixtureInstallationTarget(resource);
						customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), { kind: 'repairing', target });
						customizationMarketplaceInstallChanged.fire();
						await Promise.resolve();
						customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), { kind: 'installed', target });
						customizationMarketplaceInstallChanged.fire();
					}
					override async uninstall(resource: ICustomizationMarketplaceResource): Promise<void> {
						assert(sourceEnabled(), 'A disabled Marketplace fixture must not uninstall resources.');
						customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), { kind: 'uninstalling', target: getFixtureInstallationTarget(resource) });
						customizationMarketplaceInstallChanged.fire();
						await Promise.resolve();
						customizationMarketplaceInstallStates.set(getCustomizationMarketplaceResourceKey(resource), { kind: 'available' });
						customizationMarketplaceInstallChanged.fire();
					}
				}());
			}
			if (options.migrationActivity) {
				const storageService = ctx.disposableStore.add(new InMemoryStorageService());
				storageService.store('chat.customizationMigration.activity.profile.agent-host-copilotcli', {
					skipped: false,
					started: true,
					activity: Array.from({ length: 4 }, (_, activityIndex) => ({
						id: `activity-${activityIndex}`,
						categoryLabel: 'Prompt to Skills',
						scopeLabel: 'Your profile',
						storage: PromptsStorage.user,
						items: Array.from({ length: 4 }, (_, itemIndex) => ({
							label: `migrated-prompt-${activityIndex}-${itemIndex}`,
							sourceLabel: `/user-data/prompts/migrated-prompt-${activityIndex}-${itemIndex}.prompt.md`,
							targetLabel: `~/.copilot/skills/migrated-prompt-${activityIndex}-${itemIndex}/SKILL.md`,
							operation: 'converted',
						})),
					})),
				}, StorageScope.PROFILE, StorageTarget.MACHINE);
				reg.defineInstance(IStorageService, storageService);
			}
			if (options.enableHovers) {
				reg.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
					override getContainer() { return ctx.container; }
				}());
				reg.define(IHoverService, class extends HoverService {
					override setupManagedHover(...[, targetElement, content, hoverOptions]: Parameters<IHoverService['setupManagedHover']>) {
						return super.setupManagedHover({
							delay: 0,
							placement: 'element',
							showHover: options => this.showInstantHover({ ...options, container: ctx.container }),
						}, targetElement, content, hoverOptions);
					}
				});
			}
			// Enable the structured customization preview setting so the
			// editor exercises the preview-first behavior in fixtures.
			// Also enable customization migration so migration affordances render in
			// screenshot fixtures that depend on agent-host harnesses.
			reg.defineInstance(IConfigurationService, configurationService);
			reg.defineInstance(IFileDialogService, new class extends mock<IFileDialogService>() { }());
			reg.define(IListService, ListService);
			reg.defineInstance(IMcpGalleryManifestService, createMockMcpGalleryManifestService());
			reg.defineInstance(ITextModelService, new class extends mock<ITextModelService>() {
				declare readonly _serviceBrand: undefined;
				override async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {
					const modelService = modelServiceRef.value!;
					const languageService = languageServiceRef.value!;
					let model = modelService.getModel(resource);
					if (!model) {
						const languageId = languageService.guessLanguageIdByFilepathOrFirstLine(resource) ?? 'plaintext';
						const languageSelection = languageService.createById(languageId);
						model = modelService.createModel('', languageSelection, resource);
					}
					const onWillDispose = new Emitter<void>();
					const textEditorModel: IResolvedTextEditorModel = {
						textEditorModel: model,
						onWillDispose: onWillDispose.event,
						isReadonly: () => false,
						isResolved: () => true,
						isDisposed: () => false,
						getLanguageId: () => model.getLanguageId(),
						createSnapshot: () => model.createSnapshot(),
						resolve: async () => { },
						dispose: () => onWillDispose.dispose(),
					};
					return { object: textEditorModel, dispose: () => { } };
				}
				override canHandleResource() { return true; }
				override registerTextModelContentProvider() { return { dispose: () => { } }; }
			}());
			reg.defineInstance(IAgentFeedbackService, agentFeedbackService);
			reg.defineInstance(ICodeReviewService, codeReviewService);
			reg.defineInstance(IChatEditingService, new class extends mock<IChatEditingService>() {
				override readonly editingSessionsObs = constObservable([]);
				override getEditingSession() { return undefined; }
			}());
			reg.defineInstance(IAgentSessionsService, new class extends mock<IAgentSessionsService>() {
				override readonly model = new class extends mock<IAgentSessionsService['model']>() {
					override readonly sessions = [];
				}();
				override getSession() { return undefined; }
			}());
			const promptsService = createMockPromptsService(fixtureFiles, agentInstructions, fileContents, promptFilesDidChangeEmitter.event);
			reg.defineInstance(IPromptsService, promptsService);
			reg.defineInstance(ICustomizationMigrationTelemetryService, new class extends mock<ICustomizationMigrationTelemetryService>() {
				override hintComputed() { }
				override hintShown() { }
				override hintClicked() { }
				override pageShown() { }
				override actionClicked() { }
				override migrationClicked() { }
				override migrationCompleted() { }
			}());
			const agentHostCustomizationService = createMockAgentHostCustomizationService(options.activeSessionMcpServers);
			const activeClientService = new class extends mock<IAgentHostActiveClientService>() {
				override acquireMcpServerSupportScope() {
					if (!options.migrationDashboard) {
						return undefined;
					}
					const support: IAgentHostMcpServerSupportSnapshot = {
						servers: options.pluginMarketplaceMigrationOnly ? [] : [{
							id: 'mcp.config.ws0.remote-browser',
							name: 'Remote Browser',
							collectionId: 'mcp.config.ws0',
							source: {
								group: undefined,
								kind: AgentHostMcpServerSourceKind.VscodeWorkspaceFolder,
								label: 'Workspace',
								collectionUri: URI.file('/workspace/.vscode/mcp.json'),
								definitionLocation: undefined,
								remoteAuthority: null,
								extensionId: undefined,
								pluginUri: undefined,
							},
							enablement: { enabled: true, state: AgentHostMcpServerEnablementState.EnabledWorkspace },
							applicability: AgentHostMcpServerApplicability.Applicable,
							delivery: AgentHostMcpServerDelivery.ClientForwarded,
							compatibility: { kind: 'supported' },
							projectedConfiguration: { type: McpServerType.REMOTE, url: 'https://mcp.example.com' },
						}],
						discoveryComplete: true,
						coverage: { restrictedByMcpAccess: false, restrictedByCustomizationPolicy: false },
					};
					return {
						support: constObservable(support),
						isResolved: constObservable(true),
						whenResolved: () => Promise.resolve(),
						dispose: () => { },
					};
				}
			}();
			reg.defineInstance(IAgentHostActiveClientService, activeClientService);
			const mcpService = new class extends mock<IMcpService>() {
				override readonly servers = constObservable([]);
				override readonly enablementModel = {
					readEnabled: () => ContributionEnablementState.EnabledProfile,
					readProfileEnabled: () => true,
					setEnabled: () => { },
					remove: () => { },
				};
			}();
			const secretStorageService = ctx.disposableStore.add(new TestSecretStorageService());
			reg.defineInstance(ISecretStorageService, secretStorageService);
			reg.define(ICustomizationInstallationConfigurationService, CustomizationInstallationConfigurationService);
			const mcpServerMigrationProvider = ctx.disposableStore.add(new AgentHostMcpServerMigrationProvider(
				harnessService,
				activeClientService,
				agentHostCustomizationService,
				migrationFileService,
				new NullLogService(),
				configurationService,
				new FixtureConfigurationResolverService(),
				mcpService,
				new class extends mock<IMcpCopilotGlobalConfigurationService>() {
					override async getConfigurationResource() { return undefined; }
				}(),
				new class extends mock<IWorkspaceContextService>() {
					override getWorkspace(): IWorkspace { return testIWorkspace({ id: 'test', folders: [] }); }
				}(),
				secretStorageService,
			));
			const activeMcpServerMigrationProvider: ICustomizationMcpServerMigrationProvider = options.mcpMigrationCandidates ? {
				computeMigration: async () => ({
					type: CustomizationMigrationType.McpServers,
					servers: [],
					candidates: options.mcpMigrationCandidates ?? [],
					exclusions: [],
					discoveryComplete: true,
					coverage: { restrictedByMcpAccess: false, restrictedByCustomizationPolicy: false },
				}),
				migrate: async () => ({ migratedCount: 0, failures: [] }),
			} : mcpServerMigrationProvider;
			const activeDescriptor = harnessService.findHarnessById(getChatSessionType(options.sessionResource));
			if (activeDescriptor) {
				Object.assign(activeDescriptor, { mcpServerMigrationProvider: activeMcpServerMigrationProvider });
			}
			reg.define(ICustomizationMigrationService, CustomizationMigrationService);
			reg.defineInstance(IChatAgentService, new class extends mock<IChatAgentService>() {
				override readonly onDidChangeAgents = Event.None;
				override getAgents() { return options.migrationGuidance ? [codeReviewParticipant] : []; }
			}());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = isSessionsWindow;
				override readonly welcomePageFeatures = {
					showGettingStartedBanner: true,
				};
				override readonly activeProjectRoot = observableValue('root', URI.file('/workspace'));
				override readonly activeProjectLabel = observableValue('label', options.migrationDashboard ? 'vscode' : 'workspace');
				override readonly hasOverrideProjectRoot = observableValue('hasOverride', false);
				override getActiveProjectRoot() { return URI.file('/workspace'); }
				override clearOverrideProjectRoot() { }
				override setOverrideProjectRoot() { }
				override readonly managementSections = managementSections;
				override async generateCustomization() { }
				override getSkillUIIntegrations() { return skillUIIntegrations; }
			}());
			reg.defineInstance(ICustomizationHarnessService, harnessService);
			reg.defineInstance(IAgentHostCustomizationService, agentHostCustomizationService);
			// AICustomizationItemsModel is the single source of truth for items
			// in the editor. Register the real implementation — it will resolve
			// items via the mock prompts service / harness service above.
			reg.define(IAICustomizationItemsModel, AICustomizationItemsModel);
			reg.define(IPluginUpdatesService, PluginUpdatesService);
			reg.defineInstance(IChatSessionsService, new class extends mock<IChatSessionsService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override async getCustomizations() { return undefined; }
				override getRegisteredChatSessionItemProviders() { return []; }
				override hasCustomizationsProvider() { return false; }
			}());
			reg.defineInstance(IAutomationService, new class extends mock<IAutomationService>() {
				override readonly automations = constObservable([]);
				override readonly runs = constObservable([]);
				override runsFor() { return constObservable([]); }
			}());
			reg.defineInstance(IAutomationRunner, new class extends mock<IAutomationRunner>() { }());
			reg.defineInstance(IAutomationDialogService, new class extends mock<IAutomationDialogService>() {
				override async showAutomationDialog() { return undefined; }
			}());
			reg.defineInstance(IEditorService, new class extends mock<IEditorService>() { }());
			reg.defineInstance(IEditorGroupsService, new class extends mock<IEditorGroupsService>() { }());
			reg.defineInstance(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
				override readonly onDidChangeWorkspaceFolders = Event.None;
				override getWorkspace(): IWorkspace { return testIWorkspace({ id: 'test', folders: [] }); }
				override getWorkbenchState(): WorkbenchState { return WorkbenchState.WORKSPACE; }
			}());
			reg.defineInstance(IFileService, new class extends mock<IFileService>() {
				override readonly onDidFilesChange = Event.None;
				override readonly onDidRunOperation = Event.None;
				override async exists(resource: URI) {
					if (fileContents.has(resource) || createdFolders.has(resource)) {
						return true;
					}
					const prefix = resource.path.endsWith('/') ? resource.path : `${resource.path}/`;
					for (const [fileResource] of fileContents) {
						if (fileResource.scheme === resource.scheme && fileResource.authority === resource.authority && fileResource.path.startsWith(prefix)) {
							return true;
						}
					}
					return false;
				}
				override async resolve(resource: URI) {
					const value = fileContents.get(resource);
					if (value !== undefined) {
						return createFixtureFileStat(resource, value.length, false);
					}

					const children = new Map<string, IFileStatWithMetadata>();
					const prefix = resource.path.endsWith('/') ? resource.path : `${resource.path}/`;
					for (const [fileResource, content] of fileContents) {
						if (fileResource.scheme !== resource.scheme || fileResource.authority !== resource.authority || !fileResource.path.startsWith(prefix)) {
							continue;
						}
						const [name, remaining] = fileResource.path.slice(prefix.length).split('/', 2);
						if (!name) {
							continue;
						}
						const childResource = URI.joinPath(resource, name);
						children.set(name, { ...createFixtureFileStat(childResource, remaining ? 0 : content.length, !!remaining), name });
					}
					if (children.size === 0 && !createdFolders.has(resource)) {
						throw new Error(`Fixture file not found: ${resource.toString()}`);
					}
					return { ...createFixtureFileStat(resource, 0, true), children: [...children.values()] };
				}
				override async readFile(resource: URI) {
					if (delayedReadFiles.has(resource)) {
						await timeout(50);
					}
					const value = fileContents.get(resource) ?? '';
					return createFixtureFileContentStat(resource, value);
				}
				override async createFolder(resource: URI) {
					createdFolders.add(resource);
					return createFixtureFileStat(resource, 0, true);
				}
				override async writeFile(resource: URI, buffer: VSBuffer) {
					fileContents.set(resource, buffer.toString());
					createdFolders.add(dirnameUri(resource));
					if (resource.path.endsWith('/SKILL.md') && !fixtureFiles.some(file => file.uri.toString() === resource.toString())) {
						const skillName = resource.path.split('/').at(-2) ?? 'migrated-skill';
						fixtureFiles.push({
							uri: resource,
							storage: resource.path.startsWith('/workspace/') ? PromptsStorage.local : PromptsStorage.user,
							type: PromptsType.skill,
							name: skillName,
							description: `Migrated from prompt ${skillName}`,
						});
					}
					promptFilesDidChangeEmitter.fire();
					return createFixtureFileStat(resource, buffer.byteLength, false);
				}
				override async createFile(resource: URI, buffer: VSBuffer) {
					return this.writeFile(resource, buffer);
				}
				override async del(resource: URI) {
					fileContents.delete(resource);
					const fileIndex = fixtureFiles.findIndex(file => file.uri.toString() === resource.toString());
					if (fileIndex >= 0) {
						fixtureFiles.splice(fileIndex, 1);
					}
					promptFilesDidChangeEmitter.fire();
				}
			}());
			reg.defineInstance(IPathService, new class extends mock<IPathService>() {
				override readonly defaultUriScheme = 'file';
				override userHome(): URI;
				override userHome(): Promise<URI>;
				override userHome(): URI | Promise<URI> { return userHome; }
			}());
			reg.defineInstance(ITextModelService, new class extends mock<ITextModelService>() {
				declare readonly _serviceBrand: undefined;
				override async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {
					const modelService = modelServiceRef.value!;
					const languageService = languageServiceRef.value!;
					let model = modelService.getModel(resource);
					if (!model) {
						const languageId = languageService.guessLanguageIdByFilepathOrFirstLine(resource) ?? 'plaintext';
						const languageSelection = languageService.createById(languageId);
						model = modelService.createModel(fileContents.get(resource) ?? '', languageSelection, resource);
					}
					const onWillDispose = new Emitter<void>();
					const textEditorModel: IResolvedTextEditorModel = {
						textEditorModel: model,
						onWillDispose: onWillDispose.event,
						isReadonly: () => false,
						isResolved: () => true,
						isDisposed: () => false,
						getLanguageId: () => model.getLanguageId(),
						createSnapshot: () => model.createSnapshot(),
						resolve: async () => { },
						dispose: () => onWillDispose.dispose(),
					};
					return { object: textEditorModel, dispose: () => { } };
				}
				override canHandleResource() { return true; }
				override registerTextModelContentProvider() { return { dispose: () => { } }; }
			}());
			reg.defineInstance(IWorkingCopyService, new class extends mock<IWorkingCopyService>() {
				override readonly onDidChangeDirty = Event.None;
				override readonly onDidSave = Event.None;
				override isDirty(_resource: URI) { return false; }
			}());
			reg.defineInstance(IExtensionService, new class extends mock<IExtensionService>() { }());
			reg.defineInstance(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() {
				override readonly toolSets = constObservable(options.emptyToolExtensions
					? toolSets.filter(toolSet => toolSet.source.type !== 'extension')
					: toolSets);
			}());
			const fixtureToolState: IToolEnablementState = { toolSets: new Map(), tools: new Map() };
			reg.defineInstance(IAgentHostToolSetEnablementService, new class extends mock<IAgentHostToolSetEnablementService>() {
				override observe() { return constObservable(fixtureToolState); }
				override getState() { return fixtureToolState; }
				override setToolSetEnabled() { }
				override setToolEnabled() { }
			}());
			reg.defineInstance(IExtensionsWorkbenchService, new class extends mock<IExtensionsWorkbenchService>() {
				override readonly local = options.emptyToolExtensions ? [] : [fixtureToolExtension];
				override readonly onChange = Event.None;
			}());
			if (options.selectedSection === AICustomizationManagementSection.McpServers) {
				reg.defineInstance(ILabelService, new class extends mock<ILabelService>() {
					override readonly onDidChangeFormatters = Event.None;
					override getUriLabel(resource: URI, labelOptions?: Parameters<ILabelService['getUriLabel']>[1]): string {
						if (labelOptions?.relative && resource.path.startsWith('/workspace/')) {
							return resource.path.slice('/workspace/'.length);
						}
						if (!labelOptions?.noPrefix && resource.path.startsWith('/home/dev/')) {
							return `~/${resource.path.slice('/home/dev/'.length)}`;
						}
						return resource.path;
					}
					override getUriBasenameLabel(resource: URI): string { return resource.path.split('/').pop() ?? ''; }
					override getWorkspaceLabel(): string { return ''; }
					override getHostLabel(): string { return ''; }
					override getHostTooltip(): string { return ''; }
					override getSeparator(): '/' { return '/'; }
					override getUriHome(resource: URI): URI | undefined { return resource.path.startsWith('/home/dev/') ? URI.file('/home/dev') : undefined; }
					override registerFormatter() { return { dispose() { } }; }
					override registerCachedFormatter() { return { dispose() { } }; }
				}());
			}
			reg.defineInstance(IExtensionManifestPropertiesService, new class extends mock<IExtensionManifestPropertiesService>() {
				override canExecuteOnSessionsWindow() { return true; }
			}());
			reg.defineInstance(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() {
				override readonly isSessionsWindow = isSessionsWindow;
			}());
			reg.defineInstance(IEnvironmentService, new class extends mock<IEnvironmentService>() {
				override readonly isBuilt = true;
				override readonly isExtensionDevelopment = false;
				override readonly workspaceStorageHome = URI.file('/workspaceStorage');
			}());
			reg.defineInstance(IQuickInputService, new class extends mock<IQuickInputService>() { }());
			reg.defineInstance(IProgressService, new class extends mock<IProgressService>() { }());
			reg.defineInstance(IViewsService, new class extends mock<IViewsService>() {
				override async openView<T extends {}>(_id: string, _focus?: boolean) { return null as T | null; }
			}());
			reg.defineInstance(IOutputService, new class extends mock<IOutputService>() {
				override async showChannel() { }
			}());
			reg.defineInstance(IChatWidgetService, new class extends mock<IChatWidgetService>() {
				override get lastFocusedWidget() { return undefined; }
				override async reveal() { return false; }
			}());
			reg.defineInstance(IChatService, new class extends mock<IChatService>() {
				override getSession() { return undefined; }
			}());
			reg.defineInstance(IRequestService, new class extends mock<IRequestService>() {
				override async request(): Promise<IRequestContext> {
					const readme = '# Figma Plugin\n\nInspect design systems, review components, and export implementation-ready assets.\n\n## Workflows\n\n- Review component consistency\n- Inspect design tokens\n- Export assets\n\n## Usage\n\nAsk the agent to review the components in your Figma file.\n\n## Design review checklist\n\n' + Array.from({ length: 18 }, (_, index) => `${index + 1}. Validate the component against the shared design system and accessibility guidance.`).join('\n');
					return { res: { statusCode: 200, headers: {} }, stream: bufferToStream(VSBuffer.fromString(readme)) };
				}
			}());
			reg.define(IMarkdownRendererService, MarkdownRendererService);
			reg.defineInstance(IWebviewService, new class extends mock<IWebviewService>() { }());
			reg.defineInstance(ICopilotConnectorsService, copilotConnectorsService);
			reg.defineInstance(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
				override readonly onChange = Event.None;
				override readonly onReset = Event.None;
				override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
				override readonly local = allMcpServers;
				override async queryLocal() { return allMcpServers; }
				override async queryGallery(options?: { text?: string }): Promise<IIterativePager<IWorkbenchMcpServer>> {
					const query = options?.text?.toLowerCase().trim();
					const items = query
						? galleryServers.filter(server => server.label.toLowerCase().includes(query) || server.description.toLowerCase().includes(query))
						: galleryServers;
					return {
						firstPage: { items, hasMore: false },
						async getNextPage() { return { items: [], hasMore: false }; },
					};
				}
				override canInstall() { return true as const; }
				override async install(server: IWorkbenchMcpServer) { return server; }
			}());
			reg.defineInstance(IMcpService, new class extends mock<IMcpService>() {
				override readonly servers = constObservable((options.mcpRuntimeServers ?? mcpRuntimeServers) as never[]);
				override readonly enablementModel = {
					readEnabled: (serverId: string) => {
						if (serverId.includes('mcp-web-search')) {
							return ContributionEnablementState.DisabledProfile;
						}
						if (serverId.includes('mcp-filesystem') || serverId.includes('mcp-puppeteer')) {
							return ContributionEnablementState.DisabledWorkspace;
						}
						return ContributionEnablementState.EnabledProfile;
					},
					readProfileEnabled: () => true,
					setEnabled: () => { },
					remove: () => { },
				};
			}());
			reg.defineInstance(IMcpRegistry, new class extends mock<IMcpRegistry>() {
				override readonly collections = constObservable([
					{ id: `${MCP_PLUGIN_COLLECTION_ID_PREFIX}${URI.file('/workspace/.copilot/plugins/linear').toString()}`, source: undefined },
					{ id: 'acme.agent-tools/mcp', source: new ExtensionIdentifier('acme.agent-tools') },
				] as never[]);
				override readonly delegates = constObservable([]);
				override readonly onDidChangeInputs = Event.None;
			}());
			reg.defineInstance(IAgentPluginRepositoryService, createMockAgentPluginRepositoryService());
			reg.defineInstance(IPluginGitService, new class extends mock<IPluginGitService>() { }());
			reg.defineInstance(IAgentPluginService, new class extends mock<IAgentPluginService>() {
				override readonly plugins = constObservable(fixturePlugins);
				override readonly enablementModel = undefined as never;
			}());
			reg.defineInstance(IPluginMarketplaceService, new class extends mock<IPluginMarketplaceService>() {
				override readonly installedPlugins = constObservable([]);
				override readonly lastFetchedPlugins = constObservable(marketplacePlugins);
				override readonly recommendedPlugins = constObservable(new Set(['Figma@copilot', 'Stripe@copilot']));
				override readonly onDidChangeMarketplaces = Event.None;
				override async fetchMarketplacePlugins() { return marketplacePlugins; }
			}());
			reg.defineInstance(IPluginInstallService, new class extends mock<IPluginInstallService>() {
				override getPluginInstallUri(plugin: IMarketplacePlugin) {
					return URI.file(`/home/dev/.vscode/agent-plugins/${plugin.source}`);
				}
			}());
			reg.defineInstance(IProductService, new class extends mock<IProductService>() {
				override readonly defaultChatAgent = new class extends mock<NonNullable<IProductService['defaultChatAgent']>>() {
					override readonly chatExtensionId = 'GitHub.copilot-chat';
				}();
			}());
		},
	});

	modelServiceRef.value = instantiationService.get(IModelService);
	languageServiceRef.value = instantiationService.get(ILanguageService);
	if (options.useRealConnectorInstallService) {
		const installService = instantiationService.get(ICustomizationMarketplaceInstallService);
		if (!(installService instanceof CustomizationMarketplaceInstallService)) {
			throw new Error('The connector fixture must use the real Marketplace install service.');
		}
		ctx.disposableStore.add(installService);
	}
	if (options.pluginReadmeContent !== undefined) {
		instantiationService.get(IMarkdownRendererService).setDefaultCodeBlockRenderer({
			async renderCodeBlock(_languageAlias, value) {
				await timeout(50);
				const code = DOM.$('code');
				code.textContent = value;
				return code;
			},
		});
	}
	for (const [uri, content] of fileContents) {
		if (!modelServiceRef.value.getModel(uri)) {
			const model = modelServiceRef.value.createModel(content, null, uri, false);
			ctx.disposableStore.add({ dispose: () => model.dispose() });
		}
	}

	const editor = ctx.disposableStore.add(
		instantiationService.createInstance(AICustomizationManagementEditor, createMockEditorGroup())
	);
	editor.create(ctx.container);
	editor.layout(new Dimension(width, height));

	const editorInput = ctx.disposableStore.add(AICustomizationManagementEditorInput.getOrCreate());
	await editor.setInput(editorInput, undefined, {}, CancellationToken.None);

	if (options.selectedSection) {
		editor.selectSectionById(options.selectedSection);
	}
	editor.setVisible(true);
	if (options.showPluginMarketplaces) {
		editor.showPluginMarketplaces();
		assert(ctx.container.querySelector<HTMLElement>('.plugin-marketplaces-widget')?.checkVisibility() === true, 'The marketplace management subpage must be visible.');
		await waitForFixtureCondition(() => ctx.container.querySelectorAll('.marketplace-list-item-name').length === 4, 'The marketplace rows must finish rendering.');
	}
	if (options.mcpInstallRequest) {
		void instantiationService.get(ICustomizationInstallationConfigurationService).collect(options.mcpInstallRequest, CancellationToken.None);
		assert(ctx.container.querySelector('.mcp-install-container .mcp-install-form') !== null, 'The install form must open as a page of the editor.');
	}
	if (options.curatedFeedsEnabled || options.clearDiscoveryQuery) {
		await browseHomeReady.p;
	}
	const expectedCopilotRows = options.selectedSection === AICustomizationManagementSection.Canvases
		? options.copilotCanvases?.length ?? 0
		: 0;
	if (expectedCopilotRows > 0) {
		await waitForFixtureCondition(
			() => ctx.container.querySelector('.copilot-customizations-widget .copilot-customization-tree-item') !== null,
			'Copilot customization rows did not finish rendering.',
		);
	}
	if (options.selectedSection === AICustomizationManagementSection.Canvases) {
		const create = ctx.container.querySelector<HTMLElement>('[aria-label="Create a Canvas"]');
		const browse = ctx.container.querySelector<HTMLElement>('[aria-label="Browse Canvas Extensions"]');
		assert(create !== null && create.style.display !== 'none', 'Canvases must render its Create a Canvas action.');
		assert(browse !== null, 'Canvases must render its Browse action.');
		assert(
			browse.style.display === (marketplaceVisibilityEnabled ? '' : 'none'),
			`Canvases Browse visibility must follow Marketplace availability; received "${browse.style.display}".`,
		);
	}
	assert(!ctx.container.querySelector<HTMLButtonElement>('.sidebar-home-button')?.title, 'Home button must not duplicate its managed hover with a native tooltip.');
	if (options.selectedSection === AICustomizationManagementSection.McpServers && options.marketplaceVisibilityEnabled === false) {
		editor.revealLastItem();
		await timeout(50);
		assert(ctx.container.querySelector('.mcp-list-widget')?.textContent?.includes('Available') === true, 'Legacy MCP Available must remain when Marketplace visibility is off.');
	}
	if (!discoverEnabled && !options.selectedSection) {
		await Promise.resolve();
		const overview = ctx.container.querySelector<HTMLElement>('.welcome-page-host');
		assert(overview !== null, 'Disabled Marketplace must retain Overview.');
		if (!options.selectedSection) {
			assert(overview.style.display !== 'none', 'Disabled Marketplace must show Overview on the home page.');
		}
		assert(overview.querySelector('.welcome-prompts-content-container') !== null, 'Disabled Marketplace must render the original Overview cards.');
		assert(overview.querySelector('.customization-discovery') === null, 'Disabled Marketplace must not construct Discover.');
		assert(ctx.container.querySelector('.sidebar-home-button')?.textContent?.includes('Overview') === true, 'Disabled Marketplace must label the home page Overview.');
		assert(customizationMarketplacePrimaryQueryCount === 0, 'Disabled Marketplace must not query the catalog.');
	} else if (!options.selectedSection) {
		await Promise.resolve();
		assert(customizationMarketplacePrimaryQueryCount === 1, 'Visible Discover must issue one primary catalog query for browse mode.');
		assert(ctx.container.querySelector('.welcome-prompts-content-container') === null, 'Enabled Marketplace must hide the original Overview.');
		assert(ctx.container.querySelector('.customization-discovery') !== null, 'The customization overview must render Discover.');
		assert(ctx.container.querySelector<HTMLElement>('.customization-discovery-search')?.offsetHeight === 24, 'Discover must use the standard compact search control height.');
		assert(ctx.container.querySelector('.customization-discovery-search-actions .codicon-filter') !== null, 'Discover must expose Marketplace-style search filters.');
		assert(ctx.container.querySelector('.customization-discovery-filters') === null, 'Discover must keep filters in the search toolbar instead of rendering quick-filter pills.');
		assert(ctx.container.querySelector<HTMLElement>('.customization-discovery-source')?.textContent?.includes('All Marketplaces') === true, 'Discover must default to all marketplaces.');
		const description = ctx.container.querySelector<HTMLElement>('.customization-discovery-description');
		assert(
			description?.textContent === 'Tailor your agent to your tools, your team, and your workflow. Learn more'
			&& [...description.querySelectorAll('a')].map(link => link.textContent).join('\n') === 'Learn more',
			'Discover must describe customization benefits with a single Learn more link.',
		);
		const featured = ctx.container.querySelector<HTMLElement>('.customization-discovery-section.featured');
		const featuredCard = featured?.querySelector<HTMLElement>('.customization-discovery-card');
		const featuredName = featuredCard?.querySelector<HTMLElement>('.customization-discovery-card-name');
		const featuredMetadata = featuredCard?.querySelector<HTMLElement>('.customization-discovery-card-metadata');
		const featuredDescription = featuredCard?.querySelector<HTMLElement>('.customization-discovery-card-description');
		assert(
			!featuredCard || !featuredName || !featuredMetadata || !featuredDescription
			|| featuredName.parentElement === featuredMetadata.parentElement
			&& featuredDescription.getBoundingClientRect().top > featuredName.getBoundingClientRect().top,
			'Featured cards must place source metadata beside the name and the description on the next line.',
		);
		const browsePrimaryAction = featuredCard?.querySelector<HTMLElement>(':scope > .customization-discovery-card-primary');
		assert(
			!featuredCard || !browsePrimaryAction
			|| Math.abs(featuredCard.getBoundingClientRect().width - browsePrimaryAction.getBoundingClientRect().width) <= 1
			&& Math.abs(featuredCard.getBoundingClientRect().height - browsePrimaryAction.getBoundingClientRect().height) <= 1,
			'The Discover card primary action must cover the entire card behind its independent action.',
		);
		const cardActions = featuredCard?.querySelector<HTMLElement>('.customization-discovery-card-actions');
		const lastCardAction = cardActions?.lastElementChild;
		const cardPaddingRight = featuredCard ? parseFloat(DOM.getWindow(featuredCard).getComputedStyle(featuredCard).paddingRight) : 0;
		assert(
			!featuredCard || !cardActions || !(lastCardAction instanceof HTMLElement)
			|| Math.abs(featuredCard.getBoundingClientRect().right - cardPaddingRight - lastCardAction.getBoundingClientRect().right) <= 1,
			'Discover card actions must remain right-aligned.',
		);
		const cardIcon = featuredCard?.querySelector<HTMLElement>('.customization-discovery-card-icon');
		assert(!cardIcon || cardIcon.offsetWidth === 40 && cardIcon.offsetHeight === 40, 'Discover cards must retain the existing compact marketplace icon size.');
		if (options.curatedFeedsEnabled) {
			const renderedSections = [...ctx.container.querySelectorAll<HTMLElement>('.customization-discovery-section')];
			const connectorSectionCount = options.copilotConnectorsEnabled ? 1 : 0;
			const curatedRenderedSections = renderedSections.slice(connectorSectionCount, connectorSectionCount + curatedMarketplaceSections.length);
			const actualOrder = curatedRenderedSections.flatMap(section => [
				section.querySelector('.customization-discovery-section-title')?.textContent ?? '',
				...[...section.querySelectorAll<HTMLElement>('.customization-discovery-card-name')].map(element => element.textContent ?? ''),
			]);
			const expectedOrder = curatedMarketplaceSections.flatMap(section => [section.title, ...section.items.map(item => item.displayName)]);
			assert(actualOrder.join('\n') === expectedOrder.join('\n'), 'Discover must preserve the saved feed section and item order.');
			assert(renderedSections[0]?.classList.contains('featured') && renderedSections.slice(1).every(section => !section.classList.contains('featured')), 'Only the first Browse section must be featured.');
			if (options.copilotConnectorsEnabled) {
				const connectorSection = renderedSections[0];
				assert(
					connectorSection?.querySelector('.customization-discovery-section-title')?.textContent === 'Copilot Connectors'
					&& connectorSection.querySelector('.customization-discovery-card-name')?.textContent === 'Work IQ Mail'
					&& connectorSection.querySelectorAll('.customization-discovery-card').length <= 4
					&& connectorSection.querySelector<HTMLButtonElement>('.customization-discovery-show-all')?.ariaLabel === 'View all customizations from Copilot Connectors',
					'Curated Browse must lead with the Copilot Connectors source shelf with up to four items and its View All action.',
				);
			}
		}
		const header = ctx.container.querySelector<HTMLElement>('.customization-discovery-header');
		const searchRow = ctx.container.querySelector<HTMLElement>('.customization-discovery-search-row');
		const browse = ctx.container.querySelector<HTMLElement>('.customization-discovery-browse');
		const browseStatus = browse?.querySelector<HTMLElement>('.customization-discovery-state');
		const browseScrollHost = ctx.container.querySelector<HTMLElement>('.customization-discovery-browse-scrollable');
		assert(
			!header || !searchRow || !browse || !browseStatus
			|| Math.abs(header.getBoundingClientRect().left - searchRow.getBoundingClientRect().left) <= 1
			&& Math.abs(header.getBoundingClientRect().right - searchRow.getBoundingClientRect().right) <= 1
			&& Math.abs(header.getBoundingClientRect().left - browse.getBoundingClientRect().left) <= 1
			&& Math.abs(header.getBoundingClientRect().right - browse.getBoundingClientRect().right) <= 1
			&& Math.abs(header.getBoundingClientRect().left - browseStatus.getBoundingClientRect().left) <= 1
			&& Math.abs(header.getBoundingClientRect().right - browseStatus.getBoundingClientRect().right) <= 1,
			'Discover browse content and state must align with the header and search control.',
		);
		assert(
			options.expectedDiscoveryContentWidth === undefined || !header || !searchRow || !browse
			|| Math.abs(header.getBoundingClientRect().width - options.expectedDiscoveryContentWidth) <= 1
			&& Math.abs(searchRow.getBoundingClientRect().width - options.expectedDiscoveryContentWidth) <= 1
			&& Math.abs(browse.getBoundingClientRect().width - options.expectedDiscoveryContentWidth) <= 1,
			'Discover browse content must use the expected responsive width.',
		);
		assert(!browseScrollHost || browseScrollHost.scrollWidth <= browseScrollHost.clientWidth, 'Discover browse must not overflow horizontally.');
	}

	if (options.directConnectorName) {
		assert(await editor.showCopilotConnectorDetail(options.directConnectorName) === CopilotConnectorDetailOpenResult.Opened, `Connector ${options.directConnectorName} must open directly.`);
	}

	if (options.toggleMarketplaceVisibility) {
		const configuration = marketplaceConfiguration!;
		const setting = CustomizationMarketplaceConfiguration.MarketplaceEnabled;
		const queryCountBeforeToggle = customizationMarketplacePrimaryQueryCount;
		await configuration.setUserConfiguration(setting, !marketplaceVisibilityEnabled);
		await Promise.resolve();
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string): boolean { return section === setting; }
		}());
		const home = ctx.container.querySelector<HTMLElement>('.welcome-page-host');
		const discover = home?.querySelector('.customization-discovery');
		const discoverEnabledAfterToggle = !marketplaceVisibilityEnabled;
		assert(Boolean(discover) === discoverEnabledAfterToggle, 'Switching Marketplace visibility must replace the home surface.');
		assert(Boolean(home?.querySelector('.welcome-prompts-content-container')) === !discoverEnabledAfterToggle, 'Overview must be visible only when Marketplace is hidden.');
		assert(ctx.container.querySelector('.sidebar-home-button')?.textContent?.includes(discoverEnabledAfterToggle ? 'Browse' : 'Overview') === true, 'Home navigation must match the selected surface.');
		assert(!ctx.container.querySelector<HTMLButtonElement>('.sidebar-home-button')?.title, 'Home button must not add a native tooltip when Marketplace visibility changes.');
		const expectedQueryCount = queryCountBeforeToggle + (discoverEnabledAfterToggle ? 1 : 0);
		assert(customizationMarketplacePrimaryQueryCount === expectedQueryCount, `Toggling Marketplace visibility must issue a primary query only when enabling Discover. Expected ${expectedQueryCount} queries, got ${customizationMarketplacePrimaryQueryCount}.`);
		assert(!home?.textContent?.includes('Could not load available customizations.'), 'Changing Marketplace visibility must not show a catalog error.');
	}

	if (options.discoveryQuery) {
		editor.getWelcomePage()?.setSearchQuery(options.discoveryQuery);
		await new Promise(resolve => setTimeout(resolve, 350));
		const resultList = ctx.container.querySelector<HTMLElement>('.customization-discovery-results');
		const resultRow = ctx.container.querySelector<HTMLElement>('.customization-discovery-result-row');
		const resultIdentity = ctx.container.querySelector<HTMLElement>('.customization-discovery-result-identity');
		const resultName = resultRow?.querySelector<HTMLElement>('.customization-discovery-result-name');
		const resultDetail = resultRow?.querySelector<HTMLElement>('.customization-discovery-result-detail');
		const resultDescription = resultRow?.querySelector<HTMLElement>('.customization-discovery-result-description');
		const header = ctx.container.querySelector<HTMLElement>('.customization-discovery-header');
		const searchRow = ctx.container.querySelector<HTMLElement>('.customization-discovery-search-row');
		const resultStatus = resultList?.querySelector<HTMLElement>('.customization-discovery-state');
		const resultScrollHost = resultList?.querySelector<HTMLElement>('.monaco-scrollable-element');
		assert(resultList !== null && !resultList.hidden, 'A Discover query must show the virtualized results list.');
		assert(resultRow === null || resultIdentity === null || resultIdentity.offsetHeight <= resultRow.offsetHeight, 'Discover result text must fit within its virtualized row.');
		assert(
			!resultName || !resultDetail || !resultDescription
			|| resultName.parentElement === resultDetail.parentElement
			&& resultDescription.getBoundingClientRect().top > resultName.getBoundingClientRect().top,
			'Discover results must place source metadata beside the name and the description on the next line.',
		);
		assert(
			header === null || searchRow === null || resultRow === null || !resultStatus
			|| Math.abs(header.getBoundingClientRect().left - searchRow.getBoundingClientRect().left) <= 1
			&& Math.abs(header.getBoundingClientRect().right - searchRow.getBoundingClientRect().right) <= 1
			&& Math.abs(header.getBoundingClientRect().left - resultRow.getBoundingClientRect().left) <= 1
			&& Math.abs(header.getBoundingClientRect().right - resultRow.getBoundingClientRect().right) <= 1
			&& Math.abs(header.getBoundingClientRect().left - resultStatus.getBoundingClientRect().left) <= 1
			&& Math.abs(header.getBoundingClientRect().right - resultStatus.getBoundingClientRect().right) <= 1,
			'Discover results, selection bounds, and state must align with the page header and search control.',
		);
		assert(
			options.expectedDiscoveryContentWidth === undefined || header === null || searchRow === null || resultList === null
			|| Math.abs(header.getBoundingClientRect().width - options.expectedDiscoveryContentWidth) <= 1
			&& Math.abs(searchRow.getBoundingClientRect().width - options.expectedDiscoveryContentWidth) <= 1
			&& Math.abs(resultList.getBoundingClientRect().width - options.expectedDiscoveryContentWidth) <= 1,
			'Discover search content must use the expected responsive width.',
		);
		assert(!resultScrollHost || resultScrollHost.scrollWidth <= resultScrollHost.clientWidth, 'Discover search results must not overflow horizontally.');
		assert(ctx.container.querySelector('.customization-discovery-group-label') === null, 'Discover results must render as one flat list.');
		assert(ctx.container.querySelector('.customization-discovery-footer') === null, 'Discover must page through list scrolling instead of rendering a Load More footer.');
		const availableRows = [...resultList.querySelectorAll<HTMLElement>('.customization-discovery-result-content')]
			.filter(row => row.querySelector('.customization-discovery-result-actions .monaco-button')?.textContent === 'Install');
		assert(availableRows.every(row => {
			const detail = row.querySelector('.customization-discovery-result-detail')?.textContent;
			return detail?.includes('Marketplace 1') || detail?.includes('Marketplace 2') || detail?.includes('Copilot Connectors');
		}), 'Marketplace results must show their source name.');
		const availablePrimaryAction = availableRows[0]?.querySelector<HTMLButtonElement>(':scope > .customization-discovery-result-primary');
		if (availableRows[0] && availablePrimaryAction) {
			availablePrimaryAction.focus();
			const targetWindow = DOM.getWindow(availableRows[0]);
			const rowBounds = availableRows[0].getBoundingClientRect();
			const primaryActionBounds = availablePrimaryAction.getBoundingClientRect();
			assert(targetWindow.getComputedStyle(availablePrimaryAction).outlineStyle === 'solid', 'Focused Discover results must outline the entire item.');
			assert(targetWindow.getComputedStyle(availablePrimaryAction).borderRadius !== '0px', 'Focused Discover results must retain rounded corners for both pointer and keyboard focus.');
			assert(
				Math.abs(primaryActionBounds.left - rowBounds.left) <= 1
				&& Math.abs(primaryActionBounds.top - rowBounds.top) <= 1
				&& Math.abs(primaryActionBounds.right - rowBounds.right) <= 1
				&& Math.abs(primaryActionBounds.bottom - rowBounds.bottom) <= 1,
				'The Discover result primary action must cover the entire item behind its independent actions.',
			);
			const resultAction = availableRows[0].querySelector<HTMLElement>('.customization-discovery-result-actions .monaco-button');
			if (resultAction) {
				const pointerTransparentContent = [
					availableRows[0].querySelector<HTMLElement>('.customization-discovery-result-icon'),
					availableRows[0].querySelector<HTMLElement>('.customization-discovery-result-identity'),
					availableRows[0].querySelector<HTMLElement>('.customization-discovery-result-aside'),
				];
				assert(
					pointerTransparentContent.every(element => !element || targetWindow.getComputedStyle(element).pointerEvents === 'none')
					&& targetWindow.getComputedStyle(resultAction).pointerEvents === 'auto',
					'The Discover result must keep the primary action clickable around an independently clickable item action.',
				);
			}
			availablePrimaryAction.blur();
		}
		const resultIcon = availableRows[0]?.querySelector<HTMLElement>('.customization-discovery-result-icon');
		assert(!resultIcon || resultIcon.offsetWidth === 40 && resultIcon.offsetHeight === 40, 'Discover results must use the compact marketplace icon size.');
		if (options.selectDiscoveryResult) {
			const resultRows = ctx.container.querySelectorAll<HTMLElement>('.customization-discovery-result-row');
			const selectedRow = resultRows[resultRows.length - 1];
			(selectedRow?.querySelector<HTMLElement>('.customization-discovery-result-aside')
				?? selectedRow?.querySelector<HTMLButtonElement>('.customization-discovery-result-primary'))?.click();
			const detailContainer = ctx.container.querySelector<HTMLElement>('.marketplace-detail-container');
			const scrollHost = detailContainer?.querySelector<HTMLElement>('.marketplace-detail-scrollable') ?? null;
			assert(detailContainer !== null && scrollHost !== null, 'Marketplace detail must render inside its page scroll host.');
			// A plugin's README loads asynchronously, and the scrollbar it needs is revealed on a timer after the rescan.
			const isReadmeReady = () => !!detailContainer.querySelector('.plugin-detail-readme-content h1')
				&& scrollHost.querySelector('.scrollbar.vertical')?.classList.contains('invisible') === false;
			await waitForFixtureDomCondition(detailContainer, () => detailContainer.style.display !== 'none' && (options.discoveryQuery !== 'figma' || isReadmeReady()), ctx.disposableStore);
			if (options.customizationMarketplaceDetailState) {
				const diagnostic = detailContainer.querySelector<HTMLElement>('.mcp-detail-diagnostic-card');
				assert(Boolean(diagnostic?.textContent?.trim()), 'Marketplace failure detail must render its diagnostic banner.');
				const detailSection = detailContainer.querySelector<HTMLElement>('.marketplace-detail-query-list');
				assert(
					!diagnostic || !detailSection
					|| Math.abs(diagnostic.getBoundingClientRect().left - detailSection.getBoundingClientRect().left) <= 1
					&& Math.abs(diagnostic.getBoundingClientRect().right - detailSection.getBoundingClientRect().right) <= 1,
					'Marketplace failure detail must align with the page content.',
				);
				assert(options.customizationMarketplaceDetailState !== 'missing' || !diagnostic || diagnostic.offsetHeight < 72, 'A summary-only marketplace diagnostic must size to its content.');
			}
			assert(
				scrollHost.getBoundingClientRect().bottom <= detailContainer.getBoundingClientRect().bottom + 1,
				'Marketplace detail scroll host must remain inside the detail page bounds.',
			);
			const marketplaceDetail = detailContainer.querySelector<HTMLElement>('.embedded-marketplace-detail');
			assert(
				marketplaceDetail !== null && DOM.getWindow(marketplaceDetail).getComputedStyle(marketplaceDetail).userSelect === 'text',
				'Marketplace detail text must be selectable.',
			);
			if (options.discoveryQuery === 'figma') {
				// The editor rescans the scroll host when its ResizeObserver reports the shown detail, and again on the next animation frame.
				await new Promise<void>(resolve => {
					const observer = ctx.disposableStore.add(new DOM.DisposableResizeObserver('AICustomizationManagementEditorFixture.marketplaceDetail', () => resolve(), DOM.getWindow(scrollHost)));
					ctx.disposableStore.add(observer.observe(scrollHost));
				});
				await new Promise<void>(resolve => DOM.getWindow(scrollHost).requestAnimationFrame(() => resolve()));
				const scrollContent = scrollHost.querySelector<HTMLElement>('.marketplace-detail-editor-container');
				if (!scrollContent) {
					throw new Error('Marketplace detail scroll content did not render');
				}
				assert(scrollContent.scrollHeight > scrollContent.clientHeight, 'Loaded plugin README content must extend the marketplace detail scroll range.');
				const verticalScrollbar = scrollHost.querySelector<HTMLElement>('.scrollbar.vertical');
				const scrollbarSlider = verticalScrollbar?.querySelector<HTMLElement>('.slider');
				if (!verticalScrollbar || !scrollbarSlider) {
					throw new Error('Marketplace detail scrollbar did not render');
				}
				assert(!verticalScrollbar.classList.contains('invisible'), 'Loaded plugin README content must show the marketplace detail scrollbar.');
				assert(
					scrollbarSlider.getBoundingClientRect().height < verticalScrollbar.getBoundingClientRect().height,
					'Marketplace detail scrollbar thumb must represent the visible portion of the loaded plugin README.',
				);
				scrollContent.scrollTop = scrollContent.scrollHeight;
				await timeout(50);
				assert(scrollContent.scrollTop > 0, 'Marketplace detail scroll content must accept a scroll position after plugin preview content loads.');
				scrollContent.scrollTop = 0;
			}
		}
		if (options.discoveryQuery.includes('@installed')) {
			assert(customizationMarketplacePrimaryQueryCount === 1, 'The Installed filter must not issue another primary catalog query.');
			const resultActions = [...resultList.querySelectorAll<HTMLElement>('.customization-discovery-result-actions .monaco-button')];
			assert(resultActions.every(action => action.textContent !== 'Install'), 'The Installed filter must hide available catalog actions.');
		}
		if (options.customizationMarketplaceState === 'loadingMore') {
			const listElement = resultList.querySelector<HTMLElement>('.monaco-list');
			assert(listElement !== null, 'Discover results must provide a scrollable list.');
			listElement.focus();
			listElement.dispatchEvent(new (DOM.getWindow(listElement).FocusEvent)('focus'));
			const list = instantiationService.get(IListService).lastFocusedList;
			assert(list instanceof WorkbenchList, 'Discover results must register their list for keyboard navigation.');
			list.scrollTop = list.scrollHeight;
			await new Promise(resolve => setTimeout(resolve, 0));
			assert(customizationMarketplacePrimaryQueryCount >= 3, 'Scrolling near the end of Discover results must request the next catalog page.');
			list.scrollTop = list.scrollHeight;
			assert(resultList.querySelector('.customization-discovery-result-content.loading') !== null, 'Continuation must render a trailing Marketplace loading placeholder.');
			assert(ctx.container.querySelector('.monaco-progress-container.active') === null, 'Continuation must not show the initial-loading progress bar.');
		}
		if (options.clearDiscoveryQuery) {
			editor.getWelcomePage()?.setSearchQuery('');
			await Promise.resolve();
			assert(resultList.hidden, 'Clearing Discover search must hide the results list.');
			assert(ctx.container.querySelector('.customization-discovery-section') !== null, 'Clearing Discover search must restore Browse sections immediately.');
		}
	}

	if (options.customizationMarketplaceState === 'loading' || options.customizationMarketplaceState === 'loadingMore') {
		const progress = ctx.container.querySelector<HTMLElement>('.customization-discovery-progress');
		assert(progress !== null && progress.offsetHeight > 0, 'Discover must always reserve space for its progress bar.');
		assert([...ctx.container.querySelectorAll('.customization-discovery-state')].every(state => state.closest('[hidden]') || state.textContent === ''), 'Loading must not insert status text above visible Discover content.');
		if (options.customizationMarketplaceState === 'loading') {
			assert(progress.querySelector('.monaco-progress-container.active') !== null, 'Initial loading must show the shared progress bar.');
			const track = progress.querySelector<HTMLElement>('.monaco-progress-container');
			const searchRow = ctx.container.querySelector<HTMLElement>('.customization-discovery-search-row');
			assert(track !== null && searchRow !== null && Math.abs(track.getBoundingClientRect().width - searchRow.getBoundingClientRect().width) <= 1, 'The loading indicator travel area must span the entire search row.');
			assert(ctx.container.querySelector('.customization-discovery-result-content.loading') === null, 'Initial loading must not show row placeholders.');
		}
	}

	if (options.customizationSearchQuery) {
		const input = ctx.container.querySelector('.prompts-content-container input') as HTMLInputElement | null;
		if (input) {
			input.value = options.customizationSearchQuery;
			input.dispatchEvent(new InputEvent('input', { bubbles: true, data: options.customizationSearchQuery, inputType: 'insertText' }));
			input.blur();
			await new Promise(resolve => setTimeout(resolve, 300));
		}
	}

	if (options.mcpSearchQuery) {
		const input = ctx.container.querySelector('.mcp-content-container input') as HTMLInputElement | null;
		if (input) {
			await new Promise(resolve => setTimeout(resolve, 100));
			input.value = options.mcpSearchQuery;
			input.dispatchEvent(new InputEvent('input', { bubbles: true, data: options.mcpSearchQuery, inputType: 'insertText' }));
			await new Promise(resolve => setTimeout(resolve, 600));
			input.blur();
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	} else if (options.selectedSection === AICustomizationManagementSection.McpServers) {
		await new Promise(resolve => setTimeout(resolve, 100));
	}

	if (options.toolsSearchQuery) {
		const input = ctx.container.querySelector('.tools-content-container input') as HTMLInputElement | null;
		if (input) {
			input.value = options.toolsSearchQuery;
			input.dispatchEvent(new InputEvent('input', { bubbles: true, data: options.toolsSearchQuery, inputType: 'insertText' }));
			input.blur();
			await new Promise(resolve => setTimeout(resolve, 300));
		}
	}

	if (options.scrollToBottom) {
		editor.revealLastItem();
		await new Promise<void>(resolve => DOM.getWindow(ctx.container).requestAnimationFrame(() => resolve()));
	}

	if (options.migrationDashboard) {
		editor.showCustomizationMigrationDashboard();
	}

	if (options.pluginMarketplaceMigrationDeselected) {
		await waitForFixtureCondition(
			() => ctx.container.querySelector<HTMLElement>('[role="checkbox"][aria-label="Select microsoft/vscode-team-kit for migration"]') !== null,
			'The plugin marketplace migration checkbox did not render.',
		);
		ctx.container.querySelector<HTMLElement>('[role="checkbox"][aria-label="Select microsoft/vscode-team-kit for migration"]')!.click();
	}

	if (options.openFirstMigrationItem) {
		await waitForFixtureCondition(
			() => ctx.container.querySelector('.migration-tree-item') !== null,
			'Migration item did not appear',
		);
		const firstMigrationItem = ctx.container.querySelector<HTMLElement>('.migration-tree-item');
		if (!firstMigrationItem) {
			throw new Error('Migration item not found');
		}
		firstMigrationItem.click();
		await waitForFixtureCondition(
			() => {
				const warning = ctx.container.querySelector<HTMLElement>('.migration-detail-warning');
				return !!warning && warning.style.display !== 'none';
			},
			'Prompt migration detail warning did not appear',
		);
	}

	if (options.openMigrationItemLabel) {
		const label = options.openMigrationItemLabel;
		const findRow = () => [...ctx.container.querySelectorAll<HTMLElement>('.migration-tree-item')]
			.find(row => row.querySelector('.migration-tree-item-label')?.textContent === label);
		await waitForFixtureCondition(() => findRow() !== undefined, `Migration item ${label} did not appear`);
		// Clicking the Review button avoids a virtualized row selection being canceled during teardown.
		const row = findRow()!;
		const review = row.querySelector<HTMLElement>('.migration-tree-item-review');
		(review && review.style.display !== 'none' ? review : row).click();
		await waitForFixtureCondition(
			() => ctx.container.querySelector('.migration-guidance-detail') !== null,
			`Migration detail did not open for ${label}`,
		);
		await DOM.getWindow(ctx.container).document.fonts.ready;
	}

	if (options.migrationConfirmation === 'promptFiles') {
		await waitForFixtureCondition(
			() => [...ctx.container.querySelectorAll<HTMLElement>('.migration-tree-group-actions .migration-secondary-button')]
				.some(button => button.textContent?.trim().startsWith('Migrate')),
			'The workspace prompt migration action did not render.',
		);
		const migrateButton = [...ctx.container.querySelectorAll<HTMLElement>('.migration-tree-group-actions .migration-secondary-button')]
			.find(button => button.textContent?.trim().startsWith('Migrate'))!;
		migrateButton.click();
	} else if (options.migrationConfirmation === 'pluginMarketplaces') {
		await waitForFixtureCondition(
			() => [...ctx.container.querySelectorAll<HTMLElement>('.migration-tree-group-actions .migration-secondary-button')]
				.some(button => button.getAttribute('aria-label') === 'Migrate...: Plugin Marketplaces (User)'),
			'The plugin marketplace migration action did not render.',
		);
		const migrateButton = [...ctx.container.querySelectorAll<HTMLElement>('.migration-tree-group-actions .migration-secondary-button')]
			.find(button => button.getAttribute('aria-label') === 'Migrate...: Plugin Marketplaces (User)')!;
		migrateButton.click();
	} else if (options.migrationConfirmation === 'mcpWarning') {
		const server: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers,
			storage: PromptsStorage.local,
			id: 'fixture-server',
			name: 'Repository tools',
			sourceUri: URI.file('/workspace/.vscode/mcp.json'),
			targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
			removedProperties: { gallery: true },
		};
		const confirmation = getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers)
			.getConfirmation([server], 'Copilot');
		void instantiationService.get(IDialogService).confirm({
			...confirmation,
			type: 'warning',
		});
	}
	if (options.migrationConfirmation) {
		await waitForFixtureCondition(
			() => ctx.container.querySelector('.monaco-dialog-box') !== null,
			'The migration confirmation dialog did not render.',
		);
	}

	if (options.openFirstItem) {
		if (options.pluginReadmeContent !== undefined) {
			const plugin = installedPlugins.find(plugin => plugin.label === 'CircleCI');
			if (!plugin) {
				throw new Error('CircleCI fixture plugin not found');
			}
			await editor.showPluginDetail(plugin.uri, plugin.label);
		} else {
			const visibleContent = [...ctx.container.querySelectorAll('.prompts-content-container, .mcp-content-container, .plugin-content-container')]
				.find(node => node instanceof HTMLElement && node.style.display !== 'none') as HTMLElement | undefined;
			const openItemLabel = options.openItemLabel;
			const rowToOpen = openItemLabel
				? [...(visibleContent?.querySelectorAll('.monaco-list-row') ?? [])].find((row): row is HTMLElement => row instanceof HTMLElement && row.textContent?.includes(openItemLabel))
				: visibleContent?.querySelector('.monaco-list-row.ai-customization-list-item, .monaco-list-row.mcp-server-item, .monaco-list-row.plugin-list-item') as HTMLElement | undefined;
			if (rowToOpen) {
				rowToOpen.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
				rowToOpen.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
				rowToOpen.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
				rowToOpen.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));

				if (options.editorDisplayMode === 'raw') {
					const modeButton = ctx.container.querySelector('.editor-mode-button') as HTMLButtonElement | undefined;
					modeButton?.click();
				}
			}
		}

		if (options.pluginReadmeContent !== undefined) {
			const pluginDetailView = ctx.container.querySelector<HTMLElement>('.plugin-detail-container');
			const pluginDetailScrollHost = pluginDetailView?.querySelector<HTMLElement>('.plugin-detail-editor-scrollable');
			const pluginDetailScrollContent = pluginDetailView?.querySelector<HTMLElement>('.plugin-detail-editor-container');
			if (!pluginDetailView || !pluginDetailScrollHost || !pluginDetailScrollContent) {
				throw new Error('Plugin detail did not render');
			}
			// The README and its code blocks render asynchronously, and the scrollbar is revealed on a timer after the rescan.
			await waitForFixtureDomCondition(pluginDetailView, () => {
				const codeBlock = pluginDetailScrollContent.querySelector<HTMLElement>('div[data-code]');
				return pluginDetailView.style.display !== 'none'
					&& pluginDetailScrollContent.scrollHeight > pluginDetailScrollContent.clientHeight
					&& !!codeBlock && codeBlock.scrollWidth > codeBlock.clientWidth
					&& pluginDetailScrollHost.querySelector('.scrollbar.vertical')?.classList.contains('invisible') === false;
			}, ctx.disposableStore);
			const verticalScrollbar = pluginDetailScrollHost.querySelector<HTMLElement>('.scrollbar.vertical');
			const scrollbarSlider = verticalScrollbar?.querySelector<HTMLElement>('.slider');
			if (!verticalScrollbar || !scrollbarSlider) {
				throw new Error('Installed plugin detail scrollbar did not render');
			}
			assert(!verticalScrollbar.classList.contains('invisible'), 'Overflowing installed plugin detail must show its vertical scrollbar.');
			assert(
				scrollbarSlider.getBoundingClientRect().height < verticalScrollbar.getBoundingClientRect().height,
				'Installed plugin detail scrollbar thumb must represent the visible portion of its README.',
			);
			pluginDetailScrollContent.scrollTop = pluginDetailScrollContent.scrollHeight;
			await timeout(50);
			assert(pluginDetailScrollContent.scrollTop > 0, 'Installed plugin detail scroll content must accept a scroll position.');
		}
	}

	const welcomePanel = ctx.container.querySelector<HTMLElement>('.welcome-page-host');
	const welcomeScrollHost = welcomePanel?.querySelector<HTMLElement>('.welcome-prompts-scrollable');
	if (welcomePanel && welcomeScrollHost && welcomeScrollHost.getBoundingClientRect().height !== 0) {
		const panelBounds = welcomePanel.getBoundingClientRect();
		const scrollBounds = welcomeScrollHost.getBoundingClientRect();
		assert(
			Math.abs(scrollBounds.left - panelBounds.left - welcomePanel.clientLeft) < 1
			&& Math.abs(scrollBounds.width - welcomePanel.clientWidth) < 1,
			'The welcome page must keep its page scroll host flush with both panel edges.',
		);
	}
}

// ============================================================================
// MCP Browse Mode — standalone widget with gallery results
// ============================================================================

function makeGalleryServer(id: string, label: string, description: string, publisher: string): IWorkbenchMcpServer {
	const galleryStub = new class extends mock<NonNullable<IWorkbenchMcpServer['gallery']>>() { }();
	return new class extends mock<IWorkbenchMcpServer>() {
		override readonly id = id;
		override readonly name = id;
		override readonly label = label;
		override readonly description = description;
		override readonly publisherDisplayName = publisher;
		override readonly installState = McpServerInstallState.Uninstalled;
		override readonly gallery = galleryStub;
		override readonly local = undefined;
	}();
}

const galleryServers = [
	makeGalleryServer('gallery-postgres', 'PostgreSQL', 'Access PostgreSQL databases with schema inspection and query tools', 'Microsoft'),
	makeGalleryServer('gallery-github', 'GitHub', 'Repository management, issues, pull requests, and code search', 'GitHub'),
	makeGalleryServer('gallery-slack', 'Slack', 'Send messages, manage channels, and search workspace history', 'Slack Technologies'),
	makeGalleryServer('gallery-docker', 'Docker', 'Container lifecycle management and image operations', 'Docker Inc'),
	makeGalleryServer('gallery-filesystem', 'Filesystem', 'Read, write, and navigate local files and directories', 'Microsoft'),
	makeGalleryServer('gallery-brave', 'Brave Search', 'Web and local search powered by the Brave Search API', 'Brave Software'),
	makeGalleryServer('gallery-puppeteer', 'Puppeteer', 'Browser automation with screenshots, navigation, and form filling', 'Google'),
	makeGalleryServer('gallery-memory', 'Memory', 'Knowledge graph for persistent memory across conversations', 'Microsoft'),
	makeGalleryServer('gallery-fetch', 'Fetch', 'Retrieve and convert web content to markdown for analysis', 'Microsoft'),
	makeGalleryServer('gallery-sentry', 'Sentry', 'Error monitoring, issue tracking, and performance tracing', 'Sentry'),
	makeGalleryServer('gallery-sqlite', 'SQLite', 'Query and manage SQLite databases with schema exploration', 'Community'),
	makeGalleryServer('gallery-redis', 'Redis', 'In-memory data store operations and key management', 'Redis Ltd'),
];

async function renderMcpErrorActions(ctx: ComponentFixtureContext): Promise<void> {
	await renderEditor(ctx, {
		sessionResource: localSessionResource,
		isSessionsWindow: true,
		selectedSection: AICustomizationManagementSection.McpServers,
		activeSessionMcpServers: inlineErrorMcpServers,
		mcpSearchQuery: 'component',
	});
	await timeout(50);
	const row = [...ctx.container.querySelectorAll('.mcp-server-item')]
		.find(row => row.querySelector('.mcp-server-state-icon.error')) as HTMLElement | undefined;
	assert(!!row, 'The fixture must render an installed error row.');
	assert(!!row.querySelector('.mcp-server-source-path')?.textContent, 'Error rows retain their configuration path.');
	assert(!row.querySelector('.mcp-server-description')?.textContent, 'Error rows hide their ordinary description when a configuration path is available.');
	assert(!row.querySelector('.mcp-server-issue')?.textContent, 'Error rows must not show an inline error snippet.');
	assert(row.querySelector('.mcp-server-start')?.textContent === 'Start', 'Error rows must offer a Start action.');
	assert(!row.querySelector('.mcp-server-error-toggle'), 'Error rows must not expose an inline expansion control.');
}

async function renderMcpErrorStartPending(ctx: ComponentFixtureContext): Promise<void> {
	await renderEditor(ctx, {
		sessionResource: localSessionResource,
		isSessionsWindow: true,
		selectedSection: AICustomizationManagementSection.McpServers,
		activeSessionMcpServers: inlineErrorMcpServers.map(server => ({
			...server,
			start: () => new Promise<void>(() => { }),
		})),
		mcpSearchQuery: 'component',
	});
	const startButton = ctx.container.querySelector<HTMLElement>('.mcp-server-start');
	assert(!!startButton, 'The fixture must render Start for an errored server.');
	startButton.click();
	await timeout(50);
	assert(startButton.getAttribute('aria-disabled') === 'true', 'Start must be disabled while the retry is pending.');
}

async function renderMcpBrowseMode(ctx: ComponentFixtureContext): Promise<void> {
	const width = 650;
	const height = 500;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.define(IListService, ListService);
			reg.defineInstance(IProductService, new class extends mock<IProductService>() { }());
			reg.defineInstance(IMcpGalleryManifestService, createMockMcpGalleryManifestService());
			reg.defineInstance(ICustomizationMarketplaceInstallService, createEmptyCustomizationMarketplaceInstallService());
			reg.defineInstance(ICustomizationMarketplaceService, createEmptyCustomizationMarketplaceService());
			reg.defineInstance(ICopilotConnectorsService, createMockCopilotConnectorsService(false));
			reg.defineInstance(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
				override readonly onChange = Event.None;
				override readonly onReset = Event.None;
				override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
				override readonly local: IWorkbenchMcpServer[] = [];
				override async queryLocal() { return []; }
				override canInstall() { return true as const; }
				override async queryGallery(): Promise<IIterativePager<IWorkbenchMcpServer>> {
					return {
						firstPage: { items: galleryServers, hasMore: false },
						async getNextPage() { return { items: [], hasMore: false }; },
					};
				}
			}());
			reg.defineInstance(IMcpService, new class extends mock<IMcpService>() {
				override readonly servers = constObservable([] as never[]);
			}());
			reg.defineInstance(IMcpRegistry, new class extends mock<IMcpRegistry>() {
				override readonly collections = constObservable([]);
				override readonly delegates = constObservable([]);
				override readonly onDidChangeInputs = Event.None;
			}());
			reg.defineInstance(IAgentPluginService, new class extends mock<IAgentPluginService>() {
				override readonly plugins = constObservable([]);
			}());
			reg.defineInstance(IExtensionsWorkbenchService, new class extends mock<IExtensionsWorkbenchService>() {
				override readonly local = [];
				override readonly onChange = Event.None;
			}());
			reg.defineInstance(IDialogService, new class extends mock<IDialogService>() { }());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly welcomePageFeatures = {
					showGettingStartedBanner: true,
				};
				override readonly activeProjectRoot = observableValue('root', URI.file('/workspace'));
				override readonly activeProjectLabel = observableValue('label', 'workspace');
				override readonly hasOverrideProjectRoot = observableValue('hasOverride', false);
				override getActiveProjectRoot() { return URI.file('/workspace'); }
			}());
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly activeSessionResource = observableValue<URI>('activeSessionResource', LocalChatSessionUri.getNewSessionUri());
				override readonly activeHarness = derived(reader => getChatSessionType(this.activeSessionResource.read(reader)));
				override readonly availableHarnesses = constObservable([createVSCodeHarnessDescriptor()]);
				override getDescriptorForSession() { return createVSCodeHarnessDescriptor(); }
				override getActiveDescriptor() { return createVSCodeHarnessDescriptor(); }
				override registerExternalHarness() { return { dispose() { } }; }
			}());
			reg.defineInstance(IAgentHostCustomizationService, createMockAgentHostCustomizationService());
			reg.defineInstance(IOutputService, new class extends mock<IOutputService>() {
				override async showChannel() { }
			}());
		},
	});

	const widget = ctx.disposableStore.add(
		instantiationService.createInstance(McpListWidget)
	);
	ctx.container.appendChild(widget.element);
	widget.layout(height, width);

	widget.showBrowseMarketplace();

	// Wait for the gallery query to resolve
	await new Promise(resolve => setTimeout(resolve, 50));
}

// ============================================================================
// Plugin Browse Mode — standalone widget with marketplace results
// ============================================================================

function makeInstalledPlugin(name: string, uri: URI, enablement: boolean | ContributionEnablementState, policyBlocked = false, fromMarketplace?: IMarketplacePlugin, policyRequired = false, copilotCliInstallation?: IAgentPlugin['copilotCliInstallation']): IAgentPlugin {
	const contributionName = name.toLowerCase().replace(/\s+/g, '-');
	const enablementState = typeof enablement === 'boolean'
		? (enablement ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile)
		: enablement;
	return new class extends mock<IAgentPlugin>() {
		override readonly uri = uri;
		override readonly format = PluginFormat.Copilot;
		override readonly label = name;
		override readonly fromMarketplace = fromMarketplace;
		override readonly version = constObservable('1.0.0');
		override readonly enablement = constObservable(enablementState);
		override readonly policyBlocked = constObservable(policyBlocked);
		override readonly policyEnablement = constObservable(policyRequired ? true : undefined);
		override readonly copilotCliInstallation = copilotCliInstallation;
		override readonly hooks = constObservable([]);
		override readonly commands = constObservable([
			{ uri: URI.joinPath(uri, 'commands', `${contributionName}-lookup.md`), name: `${name} lookup`, description: `Search ${name} from chat.` },
			{ uri: URI.joinPath(uri, 'commands', `${contributionName}-summarize.md`), name: `${name} summary`, description: `Summarize recent ${name} activity.` },
		]);
		override readonly skills = constObservable([
			{ uri: URI.joinPath(uri, 'skills', `${contributionName}-triage.md`), name: `${name} triage`, description: `Help triage ${name} workflows.` },
		]);
		override readonly agents = constObservable([
			{ uri: URI.joinPath(uri, 'agents', `${contributionName}.agent.md`), name: `${name} assistant`, description: `An agent specialized for ${name}.` },
		]);
		override readonly automations = constObservable([]);
		override readonly instructions = constObservable([
			{ uri: URI.joinPath(uri, 'instructions', `${contributionName}.instructions.md`), name: `${name} instructions`, description: `Context rules for ${name}.` },
		]);
		override readonly mcpServerDefinitions = constObservable([]);
		override async remove() { return true; }
	}();
}

const installedPlugins: IAgentPlugin[] = [
	makeInstalledPlugin('Linear', URI.file('/workspace/.copilot/plugins/linear'), true, false, makeMarketplacePlugin('Linear', 'Issue tracking and project management integration', 'linear-plugin')),
	makeInstalledPlugin('Sentry', URI.file('/home/dev/.vscode/agent-plugins/github.com/example/sentry-plugin'), true, false, makeMarketplacePlugin('Sentry', 'Error monitoring and performance tracing', 'sentry-plugin')),
	makeInstalledPlugin('Datadog', URI.file('/workspace/.copilot/plugins/datadog'), true),
	makeInstalledPlugin('Notion', URI.file('/workspace/.copilot/plugins/notion'), true),
	makeInstalledPlugin('Confluence', URI.file('/workspace/.copilot/plugins/confluence'), true),
	makeInstalledPlugin('PagerDuty', URI.file('/workspace/.copilot/plugins/pagerduty'), false),
	makeInstalledPlugin('LaunchDarkly', URI.file('/workspace/.copilot/plugins/launchdarkly'), true),
	makeInstalledPlugin('CircleCI', URI.file('/workspace/.copilot/plugins/circleci'), true),
	makeInstalledPlugin('Vercel', URI.file('/workspace/.copilot/plugins/vercel'), false),
	makeInstalledPlugin('Supabase', URI.file('/workspace/.copilot/plugins/supabase'), true),
];

function makeMarketplacePlugin(name: string, description: string, repo: string): IMarketplacePlugin {
	return {
		name,
		description,
		version: '1.0.0',
		source: repo,
		sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: `example/${repo}`, ref: 'main' },
		marketplace: 'copilot',
		marketplaceReference: { rawValue: `example/${repo}#main`, displayLabel: repo, cloneUrl: `https://github.com/example/${repo}.git`, canonicalId: `github:example/${repo}#main`, cacheSegments: ['example', repo], kind: MarketplaceReferenceKind.GitHubShorthand, githubRepo: `example/${repo}`, ref: 'main' },
		marketplaceType: MarketplaceType.Copilot,
	};
}

const marketplacePlugins: IMarketplacePlugin[] = [
	makeMarketplacePlugin('Linear', 'Issue tracking and project management integration', 'linear-plugin'),
	makeMarketplacePlugin('Sentry', 'Error monitoring and performance tracing', 'sentry-plugin'),
	makeMarketplacePlugin('Datadog', 'Observability and monitoring dashboards', 'datadog-plugin'),
	makeMarketplacePlugin('Notion', 'Knowledge base and documentation management', 'notion-plugin'),
	makeMarketplacePlugin('Figma', 'Design system inspection and asset export', 'figma-plugin'),
	makeMarketplacePlugin('Stripe', 'Payment processing and billing management', 'stripe-plugin'),
	makeMarketplacePlugin('Twilio', 'Communication APIs for SMS and voice', 'twilio-plugin'),
	makeMarketplacePlugin('Auth0', 'Identity and access management', 'auth0-plugin'),
	makeMarketplacePlugin('Algolia', 'Search and discovery API integration', 'algolia-plugin'),
	makeMarketplacePlugin('LaunchDarkly', 'Feature flag management and experimentation', 'launchdarkly-plugin'),
	makeMarketplacePlugin('PlanetScale', 'Serverless MySQL database management', 'planetscale-plugin'),
	makeMarketplacePlugin('Vercel', 'Deployment and preview environments', 'vercel-plugin'),
];

const overflowingPluginReadme = [
	'# CircleCI plugin',
	'Use this plugin to manage issues and projects from your agent session.',
	...Array.from({ length: 12 }, (_, index) => `## Workflow ${index + 1}\n\nConfigure and run workflow ${index + 1} with the settings described below.`),
	'```text',
	'circleci configure --workspace example-corporation --project visual-studio-code --include-archived-projects false --sync-assignees true --output-format json --include-workflow-metadata true --include-job-metadata true',
	'```',
].join('\n\n');

async function renderPluginCatalog(ctx: ComponentFixtureContext, browse: boolean, searchQuery?: string, width = browse ? 650 : 840, noInstalledPlugins = false): Promise<void> {
	const height = browse ? 600 : 800;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;

	// Some marketplace plugins are installed from the marketplace, so the renderer
	// shows them as "Installed" (exercises the installed-state check from #7379).
	const browseInstalledPlugins = noInstalledPlugins ? [] : [
		makeInstalledPlugin('Linear', URI.file('/home/dev/.vscode/agent-plugins/example/linear-plugin'), true),
		makeInstalledPlugin('Sentry', URI.file('/home/dev/.vscode/agent-plugins/example/sentry-plugin'), true),
		makeInstalledPlugin('Datadog', URI.file('/home/dev/.vscode/agent-plugins/example/datadog-plugin'), false, true),
	];
	const harnessPlugins = browseInstalledPlugins.map(plugin => ({ ...toFixtureHarnessPlugin(plugin), marketplaceId: fixtureCopilotMarketplace.id, marketplacePlugin: plugin.label }));
	const marketplaceOperations = createFixtureCopilotMarketplaceOperations();

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.define(IListService, ListService);
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly activeSessionResource = observableValue<URI>('activeSessionResource', LocalChatSessionUri.getNewSessionUri());
				override readonly activeHarness = derived(reader => getChatSessionType(this.activeSessionResource.read(reader)));
				override readonly activeOperations = constObservable(createFixtureHarnessOperations(this.activeSessionResource.get(), harnessPlugins, marketplaceOperations));
				override readonly availableHarnesses = constObservable([createVSCodeHarnessDescriptor()]);
				override getDescriptorForSession() { return createVSCodeHarnessDescriptor(); }
				override getActiveDescriptor() { return createVSCodeHarnessDescriptor(); }
				override registerExternalHarness() { return { dispose() { } }; }
			}());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly activeProjectRoot = constObservable(URI.file('/workspace'));
				override getActiveProjectRoot() { return URI.file('/workspace'); }
			}());
			reg.defineInstance(IAgentPluginService, new class extends mock<IAgentPluginService>() {
				override readonly plugins = constObservable(browseInstalledPlugins as readonly IAgentPlugin[]);
				override readonly enablementModel = undefined!;
			}());
			reg.defineInstance(ICustomizationMarketplaceInstallService, createEmptyCustomizationMarketplaceInstallService());
			reg.defineInstance(ICustomizationMarketplaceService, createEmptyCustomizationMarketplaceService());
			reg.defineInstance(IAICustomizationItemsModel, createMockAICustomizationItemsModel());
			reg.define(IPluginUpdatesService, PluginUpdatesService);
		},
	});

	const widget = ctx.disposableStore.add(
		instantiationService.createInstance(PluginListWidget, true)
	);
	ctx.container.appendChild(widget.element);
	widget.layout(height, width);

	widget.setVisible(true);
	if (browse) {
		widget.showBrowseMarketplace();
	}
	if (searchQuery) {
		const input = widget.element.querySelector('input') as HTMLInputElement;
		input.value = searchQuery;
		input.dispatchEvent(new InputEvent('input', { bubbles: true, data: searchQuery, inputType: 'insertText' }));
	}

	// Wait for the marketplace query to resolve
	await new Promise(resolve => setTimeout(resolve, searchQuery ? 600 : 100));
	// Blur the search input to prevent cursor blink instability in screenshots
	(widget.element.querySelector('input') as HTMLElement)?.blur();
}

function renderPluginHomeMode(ctx: ComponentFixtureContext): Promise<void> {
	return renderPluginCatalog(ctx, false);
}

function renderPluginBrowseMode(ctx: ComponentFixtureContext): Promise<void> {
	return renderPluginCatalog(ctx, true);
}

function renderPluginSearchMode(ctx: ComponentFixtureContext): Promise<void> {
	return renderPluginCatalog(ctx, false, 'a');
}

function renderPluginHomeNarrowMode(ctx: ComponentFixtureContext): Promise<void> {
	return renderPluginCatalog(ctx, false, undefined, 420);
}

function renderPluginHomeEmptyInstalledMode(ctx: ComponentFixtureContext): Promise<void> {
	return renderPluginCatalog(ctx, false, undefined, 840, true);
}

// ============================================================================
// MCP / Plugin Disabled (access blocked) splash
// ============================================================================

function createDisabledConfigService(key: string, disabledValue: unknown, byPolicy: boolean): IConfigurationService {
	return new class extends mock<IConfigurationService>() {
		override readonly onDidChangeConfiguration = Event.None;
		override getValue<T>(arg1?: string | object, _arg2?: object): T {
			const k = typeof arg1 === 'string' ? arg1 : undefined;
			return (k === key ? disabledValue : undefined) as T;
		}
		override inspect<T>(k: string): IConfigurationValue<T> {
			if (k !== key) {
				return { value: undefined, defaultValue: undefined };
			}
			return {
				value: disabledValue as T,
				defaultValue: disabledValue as T,
				policyValue: byPolicy ? (disabledValue as T) : undefined,
			};
		}
	}();
}

function renderMcpDisabled(ctx: ComponentFixtureContext, byPolicy: boolean): void {
	const width = 650;
	const height = 500;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.define(IListService, ListService);
			reg.defineInstance(IProductService, new class extends mock<IProductService>() { }());
			reg.defineInstance(IMcpGalleryManifestService, createMockMcpGalleryManifestService());
			reg.defineInstance(ICustomizationMarketplaceInstallService, createEmptyCustomizationMarketplaceInstallService());
			reg.defineInstance(ICustomizationMarketplaceService, createEmptyCustomizationMarketplaceService());
			reg.defineInstance(IConfigurationService, createDisabledConfigService(mcpAccessConfig, McpAccessValue.None, byPolicy));
			reg.defineInstance(ICopilotConnectorsService, createMockCopilotConnectorsService(false));
			reg.defineInstance(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
				override readonly onChange = Event.None;
				override readonly onReset = Event.None;
				override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
				override readonly local: IWorkbenchMcpServer[] = [];
			}());
			reg.defineInstance(IMcpService, new class extends mock<IMcpService>() {
				override readonly servers = constObservable([] as never[]);
			}());
			reg.defineInstance(IMcpRegistry, new class extends mock<IMcpRegistry>() {
				override readonly collections = constObservable([]);
				override readonly delegates = constObservable([]);
				override readonly onDidChangeInputs = Event.None;
			}());
			reg.defineInstance(IAgentPluginService, new class extends mock<IAgentPluginService>() {
				override readonly plugins = constObservable([]);
			}());
			reg.defineInstance(IExtensionsWorkbenchService, new class extends mock<IExtensionsWorkbenchService>() {
				override readonly local = [];
				override readonly onChange = Event.None;
			}());
			reg.defineInstance(IDialogService, new class extends mock<IDialogService>() { }());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly welcomePageFeatures = { showGettingStartedBanner: true };
				override readonly activeProjectRoot = observableValue('root', URI.file('/workspace'));
				override readonly hasOverrideProjectRoot = observableValue('hasOverride', false);
				override getActiveProjectRoot() { return URI.file('/workspace'); }
			}());
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly activeSessionResource = observableValue<URI>('activeSessionResource', LocalChatSessionUri.getNewSessionUri());
				override readonly activeHarness = derived(reader => getChatSessionType(this.activeSessionResource.read(reader)));
				override readonly availableHarnesses = constObservable([createVSCodeHarnessDescriptor()]);
				override getDescriptorForSession() { return createVSCodeHarnessDescriptor(); }
				override getActiveDescriptor() { return createVSCodeHarnessDescriptor(); }
				override registerExternalHarness() { return { dispose() { } }; }
			}());
			reg.defineInstance(IAgentHostCustomizationService, createMockAgentHostCustomizationService());
			reg.defineInstance(IOutputService, new class extends mock<IOutputService>() {
				override async showChannel() { }
			}());
		},
	});

	const widget = ctx.disposableStore.add(instantiationService.createInstance(McpListWidget));
	ctx.container.appendChild(widget.element);
	widget.layout(height, width);
}

function renderPluginDisabled(ctx: ComponentFixtureContext, byPolicy: boolean): void {
	const width = 650;
	const height = 500;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.define(IListService, ListService);
			reg.defineInstance(IConfigurationService, createDisabledConfigService(ChatConfiguration.PluginsEnabled, false, byPolicy));
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly activeSessionResource = observableValue<URI>('activeSessionResource', LocalChatSessionUri.getNewSessionUri());
				override readonly activeHarness = derived(reader => getChatSessionType(this.activeSessionResource.read(reader)));
				override readonly activeOperations = constObservable(createFixtureHarnessOperations(this.activeSessionResource.get(), []));
				override readonly availableHarnesses = constObservable([createVSCodeHarnessDescriptor()]);
				override getDescriptorForSession() { return createVSCodeHarnessDescriptor(); }
				override getActiveDescriptor() { return createVSCodeHarnessDescriptor(); }
				override registerExternalHarness() { return { dispose() { } }; }
			}());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly activeProjectRoot = constObservable(URI.file('/workspace'));
				override getActiveProjectRoot() { return URI.file('/workspace'); }
			}());
			reg.defineInstance(IAgentPluginService, new class extends mock<IAgentPluginService>() {
				override readonly plugins = constObservable([]);
				override readonly enablementModel = undefined!;
			}());
			reg.defineInstance(ICustomizationMarketplaceInstallService, createEmptyCustomizationMarketplaceInstallService());
			reg.defineInstance(ICustomizationMarketplaceService, createEmptyCustomizationMarketplaceService());
			reg.defineInstance(IAICustomizationItemsModel, createMockAICustomizationItemsModel());
			reg.define(IPluginUpdatesService, PluginUpdatesService);
		},
	});

	const widget = ctx.disposableStore.add(instantiationService.createInstance(PluginListWidget, undefined));
	ctx.container.appendChild(widget.element);
	widget.layout(height, width);
}

// ============================================================================
// Embedded compact detail widgets — standalone (no host editor)
// ============================================================================

function renderEmbeddedMcpDetail(
	ctx: ComponentFixtureContext,
	server: IWorkbenchMcpServer | undefined,
	options: {
		readonly width?: number;
		readonly height?: number;
		readonly harnessLabel?: string;
		readonly compatibility?: ICustomizationMcpServerCompatibility;
		readonly compatibilityResolved?: boolean;
		readonly error?: string;
		readonly migratable?: boolean;
		readonly manualReviewReason?: string;
		/** Enables the migration setting, which the detail requires before it shows compatibility. */
		readonly migrationEnabled?: boolean;
		readonly source?: IMcpServerDetailInput['source'];
		/** Replaces the server's configuration file with a non-file provenance. */
		readonly provenance?: IMcpServerDetailInput['provenance'];
		readonly definitionUnavailable?: IMcpServerDetailInput['definitionUnavailable'];
		/** Serves the server from a file such as the Copilot CLI's `mcp-config.json` rather than as an installed server. */
		readonly editableConfiguration?: IEditableMcpServerConfiguration;
	} = {},
): void {
	const width = options.width ?? 480;
	const height = options.height ?? 320;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;
	const localDescriptor = createVSCodeHarnessDescriptor();
	const harnessId = options.harnessLabel ? 'fixture-harness' : localDescriptor.id;
	const compatibility = options.compatibility;
	const harnessDescriptor: IHarnessDescriptor = {
		...localDescriptor,
		id: harnessId,
		label: options.harnessLabel ?? 'Local',
		mcpServerCompatibilityProvider: compatibility ? {
			acquire: () => ({
				servers: constObservable([compatibility]),
				isResolved: constObservable(options.compatibilityResolved ?? true),
				dispose() { },
			}),
		} : undefined,
	};

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.defineInstance(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
				override readonly onChange = Event.None;
				override readonly onReset = Event.None;
				override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
				override readonly local: IWorkbenchMcpServer[] = server && !options.editableConfiguration ? [server] : [];
				override async open() { /* no-op in fixture */ }
				override async resolveEditableMcpServerConfiguration() { return options.editableConfiguration; }
			}());
			reg.defineInstance(IFileService, new class extends mock<IFileService>() { }());
			reg.defineInstance(IEditorService, new class extends mock<IEditorService>() {
				override async openEditor() { return undefined; }
			}());
			reg.defineInstance(ICustomizationHarnessService, createMockHarnessService(URI.from({ scheme: harnessId, path: '/fixture-session' }), [harnessDescriptor]));
			if (options.migrationEnabled) {
				const configurationService = new TestConfigurationService({ [ChatConfiguration.ChatCustomizationsMigrationEnabled]: true });
				ctx.disposableStore.add({ dispose: () => configurationService.onDidChangeConfigurationEmitter.dispose() });
				reg.defineInstance(IConfigurationService, configurationService);
			}
		},
	});

	// Mirror the host editor's class so the scoped CSS selectors apply.
	const host = DOM.append(ctx.container, DOM.$('.ai-customization-management-editor'));
	host.style.height = '100%';
	host.style.width = '100%';
	host.style.overflow = 'auto';

	const detail = ctx.disposableStore.add(instantiationService.createInstance(EmbeddedMcpServerDetail, host, {
		openMigrationPage: () => { },
	}));
	if (server) {
		const input = createWorkbenchMcpServerDetailInput(server);
		detail.setInput({
			...input,
			error: options.error ? constObservable(options.error) : undefined,
			migratable: options.migratable,
			manualReviewReason: options.manualReviewReason,
			source: options.provenance ? undefined : options.source ?? input.source,
			provenance: options.provenance,
			definitionUnavailable: options.definitionUnavailable,
		});
	}
}

function renderEmbeddedPluginDetail(
	ctx: ComponentFixtureContext,
	item: PluginDetailInput | undefined,
	options?: {
		readonly width?: number;
		readonly height?: number;
	},
): void {
	const width = options?.width ?? 480;
	const height = options?.height ?? 320;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;

	const harnessOperations: ICustomizationHarnessOperations | undefined = item && isHarnessPluginDetailInput(item) ? {
		sessionResource: LocalChatSessionUri.getNewSessionUri(),
		plugins: constObservable(item.operations),
		marketplaces: constObservable(createFixtureMarketplaceOperations([fixtureCopilotMarketplace])),
		mcpServers: constObservable(undefined),
		catalog: constObservable(undefined),
	} : item?.harnessOperations;
	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly activeHarness = constObservable('local');
				// The plugin belongs to the active session's harness.
				override readonly activeOperations = constObservable(harnessOperations);
				override getDescriptorForSession() { return createVSCodeHarnessDescriptor(); }
				override getActiveDescriptor() { return createVSCodeHarnessDescriptor(); }
			}());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly activeProjectRoot = constObservable(URI.file('/workspace'));
				override getActiveProjectRoot() { return URI.file('/workspace'); }
			}());
			reg.defineInstance(IFileService, new class extends mock<IFileService>() {
				override async readFile(): Promise<IFileContent> { throw new Error('Fixture README not found'); }
			}());
			reg.defineInstance(IRequestService, new class extends mock<IRequestService>() {
				override async request(): Promise<IRequestContext> { throw new Error('Fixture request unavailable'); }
			}());
			reg.define(IMarkdownRendererService, MarkdownRendererService);
		},
	});

	const host = DOM.append(ctx.container, DOM.$('.ai-customization-management-editor'));
	host.style.height = '100%';
	host.style.width = '100%';
	host.style.overflow = 'auto';

	const detail = ctx.disposableStore.add(instantiationService.createInstance(EmbeddedAgentPluginDetail, host));
	if (item) {
		detail.setInput(item);
	}
}

function makeInstalledPluginItem(name: string, description: string, enablement = ContributionEnablementState.EnabledProfile, policyBlocked = false, policyRequired = false, provenance?: Pick<ICustomizationPlugin, 'marketplaceId' | 'marketplacePlugin' | 'repositoryUri'>): IHarnessPluginDetailInput {
	const plugin = { ...toFixtureHarnessPlugin(makeInstalledPlugin(name, URI.file(`/workspace/.copilot/plugins/${name.toLowerCase()}`), enablement, policyBlocked, undefined, policyRequired)), description, ...provenance };
	return { plugin, operations: createFixturePluginOperations([plugin]) };
}

function makeMarketplacePluginItem(name: string, description: string, organization?: Pick<ICustomizationMarketplacePluginEntry, 'recommendation' | 'organizationRequiredEnabled'>): IHarnessMarketplacePluginItem {
	const repository = `acme/${name.toLowerCase()}`;
	const marketplace: ICustomizationMarketplace = { id: `github:${repository}`, label: 'GitHub', source: repository, isDefault: false, managed: false, available: true };
	const entry: ICustomizationMarketplacePluginEntry = {
		identifier: name,
		displayName: name,
		description,
		mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
		tags: [],
		capabilities: [],
		representativeQueries: [],
		version: '2.0.0',
		repository: URI.parse(`https://github.com/${repository}`),
		installation: { kind: 'configuredPlugin', name, marketplace: marketplace.label, marketplaceId: marketplace.id },
		...organization,
	};
	return {
		marketplace,
		entry,
		pluginName: name,
		// Like the Local harness, reads what the plugin contains before it is installed.
		harnessOperations: createFixtureHarnessOperations(LocalChatSessionUri.getNewSessionUri(), [], Object.assign(createFixtureMarketplaceOperations([marketplace], [entry]), {
			resolvePluginContents: async (): Promise<ICustomizationPluginContents> => ({
				agents: [{ name: 'Triage', description: 'Triages new issues by their stack traces' }],
				skills: [{ name: 'Investigate Error', description: 'Finds the cause of an error' }],
				commands: [],
				instructions: [],
				hooks: [],
				mcpServers: [{ name: 'sentry' }],
				automations: [],
			}),
		})),
	};
}

// ============================================================================
// Fixtures
// ============================================================================

const localSessionResource = LocalChatSessionUri.getNewSessionUri();
const agentHostCopilotSessionResource = URI.from({ scheme: 'agent-host-copilotcli', path: '/fixture-session' });
const fixtureCopilotExtensionInventory: IAgentExtensionInventory = {
	mode: 'load_and_augment',
	extensions: [
		{
			id: 'user:token-tracker',
			name: 'token-tracker',
			resource: URI.file('/home/dev/.copilot/extensions/token-tracker/extension.mjs'),
			source: 'user',
			status: 'running',
		},
		{
			id: 'user:scratchpad',
			name: 'scratchpad',
			resource: URI.file('/home/dev/.copilot/extensions/scratchpad/extension.mjs'),
			source: 'user',
			status: 'running',
		},
		{
			id: 'user:old-notes',
			name: 'old-notes',
			resource: URI.file('/home/dev/.copilot/extensions/old-notes/extension.mjs'),
			source: 'user',
			status: 'disabled',
		},
		{
			id: 'project:pr-tools',
			name: 'pr-tools',
			source: 'project',
			status: 'running',
		},
		{
			id: 'plugin:circleci:artifact-explorer',
			name: 'artifact-explorer',
			resource: URI.file('/workspace/.copilot/plugins/circleci/extensions/artifact-explorer/extension.mjs'),
			source: 'plugin',
			status: 'running',
			pluginName: 'CircleCI',
		},
		{
			id: 'plugin:azure-tools:resource-map',
			name: 'resource-map',
			resource: URI.file('/workspace/.copilot/plugins/azure-tools/extensions/resource-map/extension.mjs'),
			source: 'plugin',
			status: 'disabled',
			pluginName: 'azure-tools',
		},
		{
			id: 'plugin:microsoft-foundry:microsoft-foundry',
			name: 'microsoft-foundry',
			resource: URI.file('/workspace/.copilot/plugins/microsoft-foundry/extensions/microsoft-foundry/extension.mjs'),
			source: 'plugin',
			status: 'running',
			pluginName: 'microsoft-foundry',
		},
	],
};
const fixtureCopilotCanvases: readonly ICanvasDefinition[] = [
	{
		canvasId: 'token-usage',
		extensionId: 'user:token-tracker',
		extensionSource: 'user',
		extensionName: 'token-tracker',
		displayName: 'Token Usage',
		description: 'Track model token usage across the turns in this chat.',
		requiresInput: false,
	},
	{
		canvasId: 'scratchpad',
		extensionId: 'user:scratchpad',
		extensionSource: 'user',
		extensionName: 'scratchpad',
		displayName: 'Scratchpad',
		description: 'A shared notes surface that you and Copilot can both edit.',
		requiresInput: false,
	},
	{
		canvasId: 'diagram',
		extensionId: 'user:scratchpad',
		extensionSource: 'user',
		extensionName: 'scratchpad',
		displayName: 'Diagram Sketch',
		description: 'Sketch architecture diagrams that Copilot can read and update.',
		requiresInput: false,
	},
	{
		canvasId: 'notes',
		extensionId: 'user:old-notes',
		extensionSource: 'user',
		extensionName: 'old-notes',
		displayName: 'old-notes',
		description: 'Legacy notes canvas.',
		requiresInput: false,
	},
	{
		canvasId: 'review',
		extensionId: 'project:pr-tools',
		extensionSource: 'project',
		extensionName: 'pr-tools',
		displayName: 'PR Review Board',
		description: 'Review open pull requests side by side with their checks.',
		requiresInput: false,
	},
	{
		canvasId: 'release-notes',
		extensionId: 'project:pr-tools',
		extensionSource: 'project',
		extensionName: 'pr-tools',
		displayName: 'Release Notes Draft',
		description: 'Draft release notes from pull requests merged since the last tag.',
		requiresInput: false,
	},
	{
		canvasId: 'artifact-explorer',
		extensionId: 'plugin:circleci:artifact-explorer',
		extensionSource: 'plugin',
		extensionName: 'Artifact Explorer',
		displayName: 'Artifact Explorer',
		description: 'Browse workflow artifacts and preview static sites.',
		requiresInput: false,
	},
	{
		canvasId: 'resource-map',
		extensionId: 'plugin:azure-tools:resource-map',
		extensionSource: 'plugin',
		extensionName: 'Resource Map',
		displayName: 'Resource Map',
		description: 'Visualize Azure resources.',
		requiresInput: false,
	},
];

async function renderCodexSkillMissingDescriptionHover(ctx: ComponentFixtureContext, isSessionsWindow: boolean): Promise<void> {
	const skill: IFixtureFile = {
		uri: URI.file('/workspace/.codex/skills/dreaming/SKILL.md'),
		storage: PromptsStorage.local,
		type: PromptsType.skill,
		name: 'dreaming',
	};
	await renderEditor(ctx, {
		sessionResource: URI.from({ scheme: 'agent-host-codex', path: '/fixture-session' }),
		isSessionsWindow,
		selectedSection: AICustomizationManagementSection.Skills,
		files: [skill],
		enableHovers: true,
		availableHarnesses: [
			createVSCodeHarnessDescriptor(),
			{
				id: 'agent-host-codex',
				label: 'Codex',
				icon: Codicon.openai,
				hiddenSections: [AICustomizationManagementSection.Prompts],
				hideGenerateButton: true,
				itemProvider: {
					onDidChange: Event.None,
					async provideChatSessionCustomizations() {
						return [{
							uri: skill.uri,
							type: PromptsType.skill,
							name: 'dreaming',
							source: PromptsStorage.local,
							extensionId: undefined,
							pluginUri: undefined,
							enabled: false,
							status: 'error',
							statusMessage: 'missing field `description`',
						}];
					},
				},
			},
		],
	});
	await timeout(50);

	const row = ctx.container.querySelector<HTMLElement>('.ai-customization-list-item');
	assert(row?.querySelector('.item-name')?.textContent === 'dreaming' && row.classList.contains('disabled'), 'The invalid Codex skill must remain visible and disabled.');
	assert(row.closest('.monaco-list-row')?.getAttribute('aria-label')?.includes('Error. missing field `description`') === true, 'The skill row must expose its validation diagnostic to screen readers.');
	const statusIcon = row.querySelector<HTMLElement>('.item-status-icon');
	assert(statusIcon !== null && statusIcon.classList.contains('codicon-error'), 'The invalid Codex skill must show an error status icon.');
	statusIcon.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
	await timeout(50);

	const hover = ctx.container.querySelector<HTMLElement>('.monaco-hover');
	assert(hover !== null && hover.textContent?.includes('missing field `description`') === true && hover.getBoundingClientRect().height > 0, 'Hovering the error icon must show the missing-description diagnostic.');
}

export default defineThemedFixtureGroup({ path: 'chat/aiCustomizations/' }, {



	// Welcome page — default state with no section selected
	WelcomePage: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Wide Discover uses the same centered content measure as the management pages. Its title, compact Marketplace-style search and filter control, browse sections, and state messages share horizontal edges; two-column cards keep actions right-aligned and featured cards retain their recessed surface and two-line text hierarchy.'],
		render: ctx => renderEditor(ctx, { sessionResource: localSessionResource, marketplaceVisibilityEnabled: true, width: 1200, expectedDiscoveryContentWidth: 840 }),
	}),

	WelcomePageNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Narrow Discover uses one browse-card column with right-aligned actions, the same horizontal inset as Plugins, a toolbar filter, and no horizontal overflow. Featured cards retain their subtle recessed surface and two-line text hierarchy.'],
		render: ctx => renderEditor(ctx, { sessionResource: localSessionResource, marketplaceVisibilityEnabled: true, width: 550, height: 500, expectedDiscoveryContentWidth: 310 }),
	}),

	CanvasesTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Canvases reuses the shared Tools content container, including its recessed panel background, border, padding, title/search alignment, and scope-group styling. Workspace appears before User. Each scope lists Canvas extension and plugin parent rows with their Canvases nested beneath; plugin parents follow the user\'s own extensions under User and link "Plugin: name", while other parents show "Extension: name". Enablement switches and source actions appear only on parent rows, including the microsoft-foundry plugin, which reports no Canvases. Canvas child rows show only their names, and Workspace-provided Canvas extensions remain read-only.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Canvases,
			marketplaceVisibilityEnabled: true,
			copilotExtensionInventory: fixtureCopilotExtensionInventory,
			copilotCanvases: fixtureCopilotCanvases,
			height: 1000,
		}),
	}),

	CanvasesTabWithoutBrowse: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Canvases keeps the Create a Canvas action plus the same title, documentation, search, and source-group tree layout when customization marketplace discovery is unavailable, without showing the Browse action.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Canvases,
			marketplaceVisibilityEnabled: false,
			copilotExtensionInventory: fixtureCopilotExtensionInventory,
			copilotCanvases: fixtureCopilotCanvases,
		}),
	}),

	// Full editor with Local (VS Code) harness — all sections visible, harness dropdown,
	// Generate buttons, AGENTS.md shortcut, all storage groups
	LocalHarness: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, { sessionResource: localSessionResource, selectedSection: AICustomizationManagementSection.Agents }),
	}),

	// Agent-host welcome page variant that highlights local prompt files which
	// need to be migrated because the active harness only consumes skills.
	AgentHostPromptMigration: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The yellow migration warning card spans the Overview and keeps Review Migrations emphasized with the warning foreground instead of the generic blue link color.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
		}),
	}),

	AgentHostPromptMigrationNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['In a narrow Overview, the migration warning copy wraps without clipping and Review Migrations remains emphasized with the warning foreground.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			width: 550,
			height: 650,
		}),
	}),

	// Sessions-window variant of the full editor with workspace override UX
	// and sessions section ordering.
	Sessions: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.Agents,
			availableHarnesses: [
				createVSCodeHarnessDescriptor(),
			],
			managementSections: [
				AICustomizationManagementSection.Plugins,
				AICustomizationManagementSection.McpServers,
				AICustomizationManagementSection.Skills,
				AICustomizationManagementSection.Instructions,
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Hooks,
				AICustomizationManagementSection.Tools,
				AICustomizationManagementSection.Prompts,
			],
		}),
	}),

	// Sessions variant whose contributed section shows a badge in the navigation list.
	SessionsContributedSectionBadge: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.Agents,
			availableHarnesses: [
				createVSCodeHarnessDescriptor(),
			],
			managementSections: [
				AICustomizationManagementSection.Plugins,
				AICustomizationManagementSection.McpServers,
				AICustomizationManagementSection.Skills,
				AICustomizationManagementSection.Instructions,
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Hooks,
				AICustomizationManagementSection.Tools,
				AICustomizationManagementSection.Extensions,
			],
			extensionSuggestions: true,
		}),
	}),

	// Sessions variant whose contributed section after the separator is selected in the navigation list.
	SessionsContributedSectionSelected: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: [
			'In the navigation list, a thin divider separates Hooks from the selected Extensions entry. The divider is not inside the selection background of Extensions, which has the same height and the same space above and below its label as the backgrounds of the other entries.',
			'The Extensions entry shows no badge.',
		],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.Extensions,
			availableHarnesses: [
				createVSCodeHarnessDescriptor(),
			],
			managementSections: [
				AICustomizationManagementSection.Plugins,
				AICustomizationManagementSection.McpServers,
				AICustomizationManagementSection.Skills,
				AICustomizationManagementSection.Instructions,
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Hooks,
				AICustomizationManagementSection.Tools,
				AICustomizationManagementSection.Extensions,
			],
		}),
	}),

	// Sessions Skills tab showing UI Integration badges on built-in skills
	SessionsSkillsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.Skills,
			availableHarnesses: [
				createVSCodeHarnessDescriptor(),
			],
			managementSections: [
				AICustomizationManagementSection.Plugins,
				AICustomizationManagementSection.McpServers,
				AICustomizationManagementSection.Skills,
				AICustomizationManagementSection.Instructions,
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Hooks,
				AICustomizationManagementSection.Tools,
				AICustomizationManagementSection.Prompts,
			],
			skillUIIntegrations: new Map([
				['act-on-feedback', 'Used by the Submit Feedback button in the Changes toolbar'],
				['generate-run-commands', 'Used by the Run button in the title bar'],
			]),
		}),
	}),

	// MCP Servers page with many servers to verify scrollable list layout
	McpServersTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The MCP Servers page uses a classic tree ordered Workspace, User, then Built-in, followed by Available when applicable. Plugin-, extension-, and organization-contributed servers render directly in flat scope lists with "Plugin: name", "Extension: name", or "Organization: name" secondary text. The tree edges align with the title and search field.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
		}),
	}),

	// The form that configures an MCP server installation, as a page of the editor
	McpServerInstallPage: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The content area shows the Install Contoso Files form in place of the MCP Servers list: a summary of the server and its command, fields grouped under Arguments, Environment Variables and Secrets, and Cancel and Install buttons at the bottom. The sidebar stays visible.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			mcpInstallRequest: {
				kind: 'configuration',
				operationId: 'operation',
				hostGeneration: 'generation',
				ownershipToken: 'ownership',
				displayName: 'Contoso Files',
				serverName: 'io.github.contoso/files',
				target: 'io.github.contoso/files',
				choices: [{
					choiceId: 'package:0',
					transport: 'stdio',
					command: 'npx @contoso/files-mcp@1.2.3 ${input:directory} --port ${input:port}',
					env: { LOG_LEVEL: '${input:LOG_LEVEL}' },
					configurationFields: ['args', 'command', 'env', 'type'],
					values: [
						{ key: 'directory', category: 'package-argument', valueType: 'path', required: true, isRepeated: false, title: 'Root directory', description: 'The only directory the server can read and write.' },
						{ key: '--port', category: 'package-argument', valueType: 'number', required: false, isRepeated: false, defaultValue: '3000' },
						{ key: 'LOG_LEVEL', category: 'environment-variable', valueType: 'enum', required: false, isRepeated: false, defaultValue: 'info', enumValues: ['error', 'info', 'debug'] },
					],
					secrets: [{ key: 'CONTOSO_TOKEN', placeholder: '${secret:1}' }],
				}],
			},
		}),
	}),

	// A server that needs no configuration is reviewed on the same page
	McpServerInstallReviewPage: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The content area shows the Install Contoso Notes page in place of the MCP Servers list: a summary with the server and its endpoint, and a footer with the trust notice and Cancel and Install buttons. There are no fields. The sidebar stays visible.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			mcpInstallRequest: {
				kind: 'configuration',
				operationId: 'operation',
				hostGeneration: 'generation',
				ownershipToken: 'ownership',
				displayName: 'Contoso Notes',
				serverName: 'com.contoso/notes',
				target: 'com.contoso/notes',
				choices: [{ choiceId: 'operation', transport: 'http', endpointSummary: 'https://mcp.contoso.com/notes', configurationFields: ['tools', 'type', 'url'], values: [], secrets: [] }],
			},
		}),
	}),

	McpServersCopilotConnectors: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The MCP Servers tree includes the connected Work IQ Mail MCP server with its catalog icon, Connector source, and row actions. Disconnected and unavailable connectors are not shown.'],
		render: async ctx => {
			await renderEditor(ctx, {
				sessionResource: localSessionResource,
				selectedSection: AICustomizationManagementSection.McpServers,
				copilotConnectorsEnabled: true,
				mcpSearchQuery: 'workiq',
			});
			const icon = ctx.container.querySelector<HTMLImageElement>('.mcp-server-item .mcp-server-icon img');
			assert(icon !== null, 'The connected Connector row must render its catalog icon.');
			await icon.decode();
		},
	}),

	McpServersCopilotConnectorsEmpty: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['When no connectors are connected, the MCP Servers page keeps the source-grouped tree without an empty Connector section.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			copilotConnectorsEnabled: true,
			copilotConnectors: [],
		}),
	}),

	McpServersReconciledConnectors: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Plugins group contains one Kusto row and one Microsoft Learn Docs row, each with its Connector provenance and Sign In action. No opaque github-copilot-connector rows or Built-In group appear.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.McpServers,
			copilotConnectorsEnabled: true,
			copilotConnectors: reconciledCopilotConnectors,
			marketplaceVisibilityEnabled: true,
			activeSessionMcpServers: reconciledConnectorMcpServers,
			mcpWorkbenchServers: [],
			mcpRuntimeServers: [],
			height: 460,
		}),
	}),

	LegacyMcpAvailableWithoutMarketplace: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['With Marketplace visibility off, MCP management keeps the existing gallery in its Available tree group.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			agentFinderPublicFeedEnabled: false,
			marketplaceVisibilityEnabled: false,
		}),
	}),

	McpServersProvenance: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		deferPaint: true,
		expectedVisualDescriptions: ['The MCP Servers page shows linked "Plugin: Linear" and "Extension: Acme Agent Tools" provenance labels beneath their installed server names.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			mcpSearchQuery: 'MCP',
		}),
	}),

	McpServersTabCopilotCompatibility: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['light2026', 'lightHighContrast'],
		expectedVisualDescriptions: ['With the Copilot harness selected, Unsupported begins its red message with a compact red error icon while Partially supported begins its yellow message with a compact yellow warning icon. Both messages include a Migrations link; compatibility icons do not appear beside the row actions, and configuration file paths and compatibility badges do not appear.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			mcpServerCompatibility: [
				{ id: 'component-explorer', kind: 'partiallySupported' },
				{ id: 'mcp-github', kind: 'unsupported' },
			],
		}),
	}),

	McpServersAllStates: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Every installed MCP row has the same height as the default running row. The tree presents all states without configuration file paths: a supported migration candidate shows a compact warning icon and linked yellow Migration available label, starting has a spinner, authentication shows Sign In without an auth icon, error retains the ordinary description and shows a Start button plus a red error icon before the switch, stopped shows a Start button styled like Sign In, disabled rows are dimmed with switches off and labels for Globally, Workspace, and Session scopes, Unsupported begins its red message with a compact error icon, and Partially supported begins its yellow message with a compact warning icon. Compatibility messages include a Migrations link; compatibility icons do not appear beside row actions, and no state badges, inline output actions, or inline error snippets appear.'],
		render: async ctx => {
			await renderEditor(ctx, {
				sessionResource: agentHostCopilotSessionResource,
				isSessionsWindow: true,
				selectedSection: AICustomizationManagementSection.McpServers,
				activeSessionMcpServers: allStateMcpServers,
				mcpServerCompatibility: [
					{ id: 'component-explorer', kind: 'supported' },
					{ id: 'linear-mcp', kind: 'unsupported' },
					{ id: 'acme-mcp', kind: 'partiallySupported' },
				],
				mcpMigrationCandidates: [componentExplorerMigrationCandidate],
				width: 800,
				height: 1200,
			});
			const rows = [...ctx.container.querySelectorAll<HTMLElement>('.mcp-server-item')];
			const runningRowHeight = rows.find(row => row.querySelector('.mcp-server-name')?.textContent === 'component-explorer')?.getBoundingClientRect().height;
			assert(runningRowHeight !== undefined && rows.every(row => Math.abs(row.getBoundingClientRect().height - runningRowHeight) < 0.5), 'All installed MCP rows must match the running row height.');
			const migratableRow = rows.find(row => row.querySelector('.mcp-server-name')?.textContent === 'component-explorer');
			assert(migratableRow?.querySelector<HTMLAnchorElement>('.mcp-server-compatibility-link')?.textContent === 'Migration available', 'Supported migration candidates must link to Migrations.');
			for (const [name, label] of [
				['Web Search', 'Disabled (Globally)'],
				['Filesystem', 'Disabled (Workspace)'],
				['Puppeteer', 'Disabled (Session)'],
			]) {
				const disabledRow = rows.find(row => row.querySelector('.mcp-server-name')?.textContent === name);
				assert(disabledRow?.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'false', `The ${name} switch must be off.`);
				assert(disabledRow?.querySelector('.mcp-server-disabled-label')?.textContent === label, `The ${name} row must show ${label}.`);
			}
			const unsupportedRow = rows.find(row => row.querySelector('.mcp-server-name')?.textContent === 'Linear MCP');
			const source = unsupportedRow?.querySelector('.mcp-server-source-path');
			const migrationLink = unsupportedRow?.querySelector<HTMLAnchorElement>('.mcp-server-compatibility-link');
			assert(source?.textContent === 'Plugin: Linear', 'Plugin provenance must share the compatibility secondary line.');
			assert(source.parentElement === migrationLink?.closest('.mcp-server-secondary-line'), 'Plugin provenance and compatibility must share the secondary line.');
			assert(migrationLink?.textContent === 'Migrations' && migrationLink.getAttribute('href') === '#', 'Compatibility messages must link to Migrations.');
		},
	}),

	McpServersMigrationAvailableNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['In a compact MCP Servers page, a supported migration candidate shows the complete linked yellow Migration available label without horizontal overflow.'],
		render: async ctx => {
			await renderEditor(ctx, {
				sessionResource: agentHostCopilotSessionResource,
				selectedSection: AICustomizationManagementSection.McpServers,
				mcpServerCompatibility: [{ id: 'component-explorer', kind: 'supported' }],
				mcpMigrationCandidates: [componentExplorerMigrationCandidate],
				mcpSearchQuery: 'component',
				width: 700,
				height: 400,
			});
			const row = [...ctx.container.querySelectorAll<HTMLElement>('.mcp-server-item')]
				.find(candidate => candidate.querySelector('.mcp-server-name')?.textContent === 'component-explorer');
			assert(row !== undefined, 'The fixture must render the supported migration candidate.');
			const link = row.querySelector<HTMLAnchorElement>('.mcp-server-compatibility-link');
			assert(link?.textContent === 'Migration available' && link.getAttribute('href') === '#', 'The migration candidate must expose an actionable migration link.');
			assert(row.scrollWidth <= row.clientWidth, 'The migration candidate row must not overflow horizontally.');
		},
	}),

	McpServersSearch: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			mcpSearchQuery: 'search',
		}),
	}),

	McpServersSearchDashedQuery: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Searching MCP servers for "remote-browser" finds the Remote Browser server.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.McpServers,
			activeSessionMcpServers,
			mcpSearchQuery: 'remote-browser',
		}),
	}),

	McpServersSearchEmpty: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['An MCP server search with no matches shows the empty-results state without stale server actions.'],
		render: async ctx => {
			await renderEditor(ctx, {
				sessionResource: localSessionResource,
				selectedSection: AICustomizationManagementSection.McpServers,
				mcpSearchQuery: 'no matching server',
			});
			assert(!ctx.container.querySelector('.mcp-server-item'), 'The empty search must not retain MCP server rows.');
		},
	}),

	McpServersTabActiveSession: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.McpServers,
			activeSessionMcpServers,
		}),
	}),

	McpServersErrorActions: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The error row retains its ordinary description and shows a Start button plus a red error icon immediately before the switch. No inline output action, error snippet, status badge, or expansion control appears.'],
		render: renderMcpErrorActions,
	}),

	McpServersErrorStartPending: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['After Start is activated on the errored server, the Start button remains visible but disabled while the retry is pending.'],
		render: renderMcpErrorStartPending,
	}),

	McpServersAuthRequired: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.McpServers,
			activeSessionMcpServers,
			mcpSearchQuery: 'Remote Browser',
		}),
	}),

	McpServerActiveSessionDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.McpServers,
			activeSessionMcpServers,
			openFirstItem: true,
			openItemLabel: 'Remote Browser',
		}),
	}),

	// Agents tab — workspace and user agents, scrollable
	AgentsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
		}),
	}),

	AgentsSearch: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
			customizationSearchQuery: 'review',
		}),
	}),

	AgentsEmptyUser: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
			emptyUserSection: true,
		}),
	}),

	// Skills tab — workspace and user skills, scrollable
	SkillsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Skills,
		}),
	}),

	CodexSkillMissingDescriptionHover: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The editor-window Customizations Skills view shows one disabled dreaming skill under Workspace. An error icon appears beside the skill name, and its visible hover reads "missing field `description`".'],
		render: ctx => renderCodexSkillMissingDescriptionHover(ctx, false),
	}),

	SessionsCodexSkillMissingDescriptionHover: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Agents-window Customizations Skills view shows one disabled dreaming skill under Workspace. An error icon appears beside the skill name, and its visible hover reads "missing field `description`".'],
		render: ctx => renderCodexSkillMissingDescriptionHover(ctx, true),
	}),

	RemoteSkillsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Skills,
			agentHostFiles: allFiles.filter(file => file.type !== PromptsType.skill || file.name === 'Accessibility' || file.name === 'Code Review' || file.storage === PromptsStorage.builtIn),
			remoteClientSkillName: 'Code Review',
			height: 800,
		}),
	}),

	// Instructions tab — many instructions with applyTo patterns, scrollable
	InstructionsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Instructions,
		}),
	}),

	// Hooks tab — workspace and user hooks, scrollable
	HooksTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Hooks,
		}),
	}),

	HooksEmptyWorkspace: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Hooks,
			emptyWorkspaceSection: true,
		}),
	}),

	// Prompts tab — workspace and user prompts, scrollable
	PromptsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Prompts page shows User, Workspace, Plugins, Extensions, and Built-In customizations as collapsible parent nodes in a tree.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Prompts,
		}),
	}),

	PromptsTabNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Prompts,
			width: 550,
			height: 500,
		}),
	}),

	MigrationDashboard: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The migration dashboard shows a flat tree of numbered migration types scoped to Workspace or Profile. Each expanded type lists the specific customizations and their source locations.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			configuration: {
				[PromptsConfig.AGENTS_LOCATION_KEY]: {
					'/home/dev/my-agents': true,
				},
				[PromptsConfig.INSTRUCTIONS_LOCATION_KEY]: {
					'/workspace/team-rules': true,
				},
				[PromptsConfig.SKILLS_LOCATION_KEY]: {
					'/workspace/team-skills': true,
				},
			},
		}),
	}),

	MigrationDashboardNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			width: 550,
			height: 500,
		}),
	}),

	PluginMarketplaceMigrationDashboard: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Profile-scoped Plugin Marketplaces group lists the chat.plugins.marketplaces source, the fixed ~/.copilot/settings.json destination, and a Copy action without offering destination configuration.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			pluginMarketplaceMigration: true,
			pluginMarketplaceMigrationOnly: true,
		}),
	}),

	PluginMarketplaceMigrationDashboardNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['In a constrained editor, the Plugin Marketplaces migration source, destination, selection control, and actions remain readable without horizontal overflow.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			pluginMarketplaceMigration: true,
			pluginMarketplaceMigrationOnly: true,
			width: 550,
			height: 500,
		}),
	}),

	PluginMarketplaceMigrationDisabled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['When the marketplace is deselected, its checkbox is off and the group action reads Migrate 0 in a disabled state.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			pluginMarketplaceMigration: true,
			pluginMarketplaceMigrationOnly: true,
			pluginMarketplaceMigrationDeselected: true,
		}),
	}),

	MigrationPromptDetailNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		// Let the tree's deferred selection update finish before teardown.
		virtualTime: { enabled: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			openFirstMigrationItem: true,
			width: 550,
			height: 500,
		}),
	}),

	MigrationGuidanceDashboard: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['The migrations dashboard lists Chat Participants (Extensions) and Tool Sets (User) groups below the MCP server migration. Guidance groups show Ignore and Learn More actions, and their read-only rows show the item source and a Review button.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationGuidance: true,
			files: [],
		}),
	}),

	MigrationToolSetGuidanceDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['The user tool-set migration detail uses the shared detail header with an arrow back button and a linked source file, followed by a migration warning card that explains why the tool set needs replacement and links to guidance.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationGuidance: true,
			files: [],
			openMigrationItemLabel: 'review-tools',
		}),
	}),

	MigrationParticipantGuidanceDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['The chat-participant migration detail uses the shared detail header with an arrow back button and a linked contributing extension, followed by a migration warning card with publisher-facing guidance.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationGuidance: true,
			files: [],
			openMigrationItemLabel: '@code-review',
		}),
	}),

	MigrationToolSetGuidanceDetailNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		virtualTime: { enabled: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationGuidance: true,
			files: [],
			openMigrationItemLabel: 'review-tools',
			// Omits the extension tool set so the user tool set row is rendered in the short viewport.
			toolSets: [],
			width: 550,
			height: 560,
		}),
	}),

	MigrationConfirmation: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['A standard confirmation dialog clearly summarizes the prompt-to-skill migration without listing individual source and destination paths. The delete-originals checkbox is visible, and Convert to Skills is the focused primary action.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationConfirmation: 'promptFiles',
		}),
	}),

	MigrationConfirmationConstrainedHeight: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['In a constrained-height editor, the concise prompt migration confirmation remains fully visible with its checkbox and both actions available.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationConfirmation: 'promptFiles',
			height: 500,
		}),
	}),

	PluginMarketplaceMigrationConfirmation: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['A concise confirmation dialog explains that migration adds the marketplace to Copilot and that the Local agent keeps using the existing VS Code setting.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			pluginMarketplaceMigration: true,
			pluginMarketplaceMigrationOnly: true,
			migrationConfirmation: 'pluginMarketplaces',
		}),
	}),

	McpMigrationWarningConfirmation: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['The MCP migration warning concisely explains the move and removal behavior without listing per-server source and destination paths. Migrate and Cancel remain visible.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationConfirmation: 'mcpWarning',
		}),
	}),

	MigrationDashboardActivityScrollable: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			migrationDashboard: true,
			migrationActivity: true,
			height: 500,
		}),
	}),

	ToolsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Tools page shows User, Copilot, and VS Code Managed groups as collapsible parent nodes in a classic tree; extension tool sets are listed under VS Code Managed and name their extension.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Tools,
			availableHarnesses: [{ ...createVSCodeHarnessDescriptor(), hiddenSections: [] }],
			managementSections: [
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Tools,
			],
		}),
	}),

	ToolsTabNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		deferPaint: true,
		expectedVisualDescriptions: ['The narrow Agents-window Tools page shows collapsible Copilot and VS Code Managed groups; VS Code Managed lists the VS Code tool sets followed by eight extension tool sets.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.Tools,
			toolSets: [...fixtureToolSets.filter(toolSet => toolSet.source.type !== 'extension'), ...overflowingExtensionToolSets],
			managementSections: [
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Tools,
			],
			width: 550,
			height: 500,
		}),
	}),

	ToolsSearchEmpty: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Tools,
			availableHarnesses: [{ ...createVSCodeHarnessDescriptor(), hiddenSections: [] }],
			managementSections: [
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Tools,
			],
			toolsSearchQuery: 'no such tool',
		}),
	}),

	ToolsEmptyExtensions: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Tools,
			availableHarnesses: [{ ...createVSCodeHarnessDescriptor(), hiddenSections: [] }],
			managementSections: [
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Tools,
			],
			emptyToolExtensions: true,
		}),
	}),

	// Plugins tab
	AgentHostPluginsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Plugins installed on the agent host are listed in flat scope groups ordered Workspace, User, then Built-in. Successfully loaded plugins have no status indicator. Loading, warning, and error states use compact icons rather than pills. Organization-contributed plugins show "Organization: name" as their secondary text, and the Built-in plugin has no Copilot tag. Browse replaces the Available group.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			marketplaceVisibilityEnabled: true,
			agentHostPlugins: [
				{ name: 'azure', description: 'Deploy and diagnose Azure resources', scope: 'user', status: 'loaded' },
				{ name: 'contoso-release', description: 'Required by the Contoso organization', scope: 'user', organization: 'contoso', status: 'loading' },
				{ name: 'github', description: 'GitHub workflows built into Copilot', scope: 'application', status: 'degraded', statusMessage: 'Some contributions could not be loaded' },
				{ name: 'invalid-plugin', description: 'Plugin with an invalid manifest', scope: 'application', status: 'error', statusMessage: 'Error parsing plugin' },
			],
			height: 1180,
		}),
	}),
	// Organization managed settings: agent-host plugins the organization requires,
	// blocks, or requires but could not install.
	OrgManagedAgentHostPlugins: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			marketplaceVisibilityEnabled: true,
			agentHostPlugins: [
				{ name: 'azure', description: 'Deploy and diagnose Azure resources', scope: 'user', status: 'loaded' },
				{ name: 'contoso-compliance', description: 'Compliance checks for Contoso repositories', scope: 'user', status: 'loaded', organizationControl: { requiredEnabled: true } },
				{ name: 'unapproved-deploy', description: 'Deploys to unapproved environments', scope: 'user', enabled: false, organizationControl: { requiredEnabled: false } },
				{ name: 'contoso-security', description: 'Security scanning required by your organization', scope: 'user', status: 'error', statusMessage: 'Your organization requires this plugin, but it isn\'t installed.', organizationControl: { requiredEnabled: true } },
				{ name: 'github', description: 'GitHub workflows built into Copilot', scope: 'application', status: 'loaded' },
			],
			height: 1180,
		}),
	}),

	// Plugins a GitHub Team assigns. This is provenance only, so the organization tag wins when both apply.
	TeamProvidedAgentHostPlugins: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The contoso-onboarding row shows a Managed by your GitHub Team tag with a shield icon next to its name. The contoso-compliance row, which the Team assigns and the organization requires, shows only the Managed by your organization tag. The azure row has no tag.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			marketplaceVisibilityEnabled: true,
			agentHostPlugins: [
				{ name: 'azure', description: 'Deploy and diagnose Azure resources', scope: 'user', status: 'loaded' },
				{ name: 'contoso-onboarding', description: 'Onboarding workflows for the Contoso platform team', scope: 'user', status: 'loaded', teamProvided: true },
				{ name: 'contoso-compliance', description: 'Compliance checks for Contoso repositories', scope: 'user', status: 'loaded', teamProvided: true, organizationControl: { requiredEnabled: true } },
			],
			height: 1180,
		}),
	}),

	// Organization managed settings: plugins the agent host runtime installed are listed as local rows
	// paired with their agent-host plugin, which reports what the organization requires for the session.
	OrgManagedRuntimeInstalledPlugins: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The contoso-compliance row shows the Managed by your organization tag and a switch that is on and disabled. The azure row has no tag and an enabled switch. The contoso-security row shows the tag and an error that the organization requires the plugin but it is not installed.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			marketplaceVisibilityEnabled: true,
			runtimeInstalledPlugins: ['contoso-compliance', 'azure'],
			agentHostPlugins: [
				{
					name: 'contoso-compliance', description: 'Compliance checks for Contoso repositories', scope: 'user', status: 'loaded', organizationControl: { requiredEnabled: true }, marketplace: 'contoso',
					actions: [{ id: 'agentPlugin.runtime.disable.global', label: 'Disable Globally', checked: true, enabled: false, tooltip: 'This plugin is managed by your organization.', scope: 'global', run: () => { } }],
				},
				{
					name: 'azure', description: 'Deploy and diagnose Azure resources', scope: 'user', status: 'loaded', marketplace: 'contoso',
					actions: [{ id: 'agentPlugin.runtime.disable.global', label: 'Disable Globally', checked: true, scope: 'global', run: () => { } }],
				},
				{ name: 'contoso-security', description: 'Security scanning required by your organization', scope: 'user', status: 'error', statusMessage: 'Your organization requires this plugin, but it isn\'t installed.', organizationControl: { requiredEnabled: true } },
			],
			height: 1180,
		}),
	}),

	// Organization managed settings: local plugins whose enablement policy locks.
	OrgManagedLocalPlugins: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			organizationManagedLocalPlugins: true,
			height: 1000,
		}),
	}),

	// Organization managed settings: skills restricted to plugins.
	OrgSkillsPluginOnly: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Skills,
			agentHostFiles: allFiles.filter(file => file.type !== PromptsType.skill || file.storage === PromptsStorage.builtIn),
			policyConfiguration: organizationPluginOnlyPolicy,
		}),
	}),

	// Organization managed settings: agents restricted to plugins.
	OrgAgentsPluginOnly: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
			agentHostFiles: allFiles.filter(file => file.type !== PromptsType.agent || file.storage === PromptsStorage.extension),
			policyConfiguration: organizationPluginOnlyPolicy,
		}),
	}),

	// Organization managed settings: hooks the organization provides are tagged
	// and locked on, alongside the user's own hooks.
	OrgManagedHooks: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Hooks,
			agentHostFiles: [...allFiles, ...organizationManagedHookFiles],
			height: 800,
		}),
	}),

	// Organization managed settings: only organization-provided hooks may load.
	OrgHooksOrganizationOnly: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Hooks,
			agentHostFiles: [...allFiles.filter(file => file.type !== PromptsType.hook), ...organizationManagedHookFiles],
			policyConfiguration: { [COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG]: true },
		}),
	}),

	// Organization managed settings: MCP servers restricted to an allowlist.
	OrgMcpAllowlist: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			activeSessionMcpServers: organizationManagedMcpServers,
			mcpWorkbenchServers: [],
			mcpRuntimeServers: [],
			policyConfiguration: { [mcpAllowedServersConfig]: [{ serverName: 'contoso-tickets' }, { serverName: 'contoso-docs' }, { serverName: 'component-explorer' }, { serverName: 'GitHub' }] },
		}),
	}),

	// Organization managed settings: only organization-provided MCP servers may load.
	OrgMcpOrganizationOnly: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			activeSessionMcpServers: organizationManagedMcpServers.filter(server => server.source === 'managed'),
			mcpWorkbenchServers: [],
			mcpRuntimeServers: [],
			policyConfiguration: { [COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_CONFIG]: true },
		}),
	}),


	PluginsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The Plugins page uses a classic tree ordered Workspace, User, then Built-in, followed by Available when applicable. Header action buttons use the standard gap. The add split button has a borderless, narrow compact-chevron segment and matches the Agents run split button resting and segment hover states.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			availableHarnesses: [{
				...createVSCodeHarnessDescriptor(),
				pluginActions: [{
					id: 'fixture.createPlugin',
					label: 'Create Plugin',
					tooltip: 'Create Plugin',
					run: async () => { },
				}],
			}],
		}),
	}),

	PluginMarketplaces: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: true },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The Marketplaces subpage of Plugins shows a back button, title, Browse All and Add Marketplace buttons, a "Search marketplaces..." box, and a User group with default, user-added, organization-managed, and organization-managed unavailable marketplaces.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			showPluginMarketplaces: true,
		}),
	}),

	SessionsPluginsTab: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			isSessionsWindow: true,
			selectedSection: AICustomizationManagementSection.Plugins,
			availableHarnesses: [
				createVSCodeHarnessDescriptor(),
			],
		}),
	}),

	DiscoverWithMcpGalleryOnly: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			agentFinderPublicFeedEnabled: false,
			marketplaceVisibilityEnabled: true,
			customizationMarketplaceState: 'empty',
		}),
	}),

	OverviewWithConnectorsEnabled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Overview remains visible when Copilot connectors are enabled but Marketplace is off.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: false,
			agentFinderPublicFeedEnabled: false,
			copilotConnectorsEnabled: true,
		}),
	}),

	OverviewWithMarketplaceDisabled: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The original Overview remains available when Marketplace visibility is off, even though the GitHub Feed is enabled by default.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: false,
		}),
	}),

	DiscoverWithPluginSourceOnly: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			agentFinderPublicFeedEnabled: false,
			customizationMarketplaceState: 'empty',
		}),
	}),

	EnableDiscoverFromOverview: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			agentFinderPublicFeedEnabled: false,
			marketplaceVisibilityEnabled: false,
			toggleMarketplaceVisibility: true,
		}),
	}),

	DisableDiscoverToOverview: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			toggleMarketplaceVisibility: true,
		}),
	}),

	SessionsDiscover: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			marketplaceVisibilityEnabled: true,
			isSessionsWindow: true,
		}),
	}),

	BrowseCuratedFeeds: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: [
			'Browse leads with a featured Copilot Connectors shelf containing up to four items and a View All action, followed by the three GitHub editorial sections in feed order using the existing two-column card grid.',
		],
		render: ctx => renderEditor(ctx, {
			sessionResource: agentHostCopilotSessionResource,
			marketplaceVisibilityEnabled: true,
			curatedFeedsEnabled: true,
			copilotConnectorsEnabled: true,
			width: 1200,
			height: 760,
		}),
	}),

	DiscoverSearchResults: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Wide Discover search uses the same centered content measure as the management pages. The title, search control, result selection bounds, and state messages share horizontal edges; rows retain compact icons, two-line text hierarchy, ratings, and centered actions.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			width: 1200,
			discoveryQuery: 'review',
			expectedDiscoveryContentWidth: 840,
		}),
	}),

	DiscoverSearchSpacedQueryMatchesDashedName: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Searching Discover for "handy commands" finds the handy-commands plugin.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			searchSeparatorResources: true,
			width: 1200,
			discoveryQuery: 'handy commands',
		}),
	}),

	DiscoverSearchDashedQueryMatchesSpacedName: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Searching Discover for "chrome-devtools" finds the Chrome DevTools MCP server.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			searchSeparatorResources: true,
			width: 1200,
			discoveryQuery: 'chrome-devtools',
		}),
	}),

	DiscoverSearchResultsNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Narrow Discover search keeps the title, search control, result selection bounds, and state messages on the same horizontal inset as Plugins without clipping descriptions or actions.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			width: 550,
			height: 500,
			discoveryQuery: 'review',
			expectedDiscoveryContentWidth: 310,
		}),
	}),

	DiscoverClearedSearch: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Clearing the search restores the Browse source sections immediately and the source picker defaults to All Marketplaces.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'review',
			clearDiscoveryQuery: true,
		}),
	}),

	DiscoverAvailableSearchResult: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Opening an available skill keeps discovery inside VS Code and shows Back, the skill icon beside its title, and Install in a compact header, followed by a subtle Try this section and an ordered Details table with linked source and repository metadata.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'correctness',
			selectDiscoveryResult: true,
		}),
	}),

	DiscoverCopilotConnector: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Discover shows Work IQ Mail as an available MCP resource from Copilot Connectors with a Connect action.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			copilotConnectorsEnabled: true,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'Work IQ Mail',
		}),
	}),

	DiscoverCopilotConnectorDetail: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Activating the WorkIQ recommendation opens Work IQ Mail directly in its in-product connector detail with Back, the connector identity and image, a Connect action, and its catalog metadata.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			copilotConnectorsEnabled: true,
			copilotConnectors: fixtureCopilotConnectors.map(connector => connector.name === 'workiq-mail' ? { ...connector, connectionStatus: 'not_connected' } : connector),
			marketplaceVisibilityEnabled: true,
			directConnectorName: 'workiq-mail',
		}),
	}),

	DiscoverPendingCopilotConnector: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A pending Copilot Connector remains actionable with a Connect button so interrupted authorization can be retried.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			copilotConnectorsEnabled: true,
			copilotConnectors: [{ ...fixtureCopilotConnectors[0], connectionStatus: 'pending' }],
			connectorConnectDelayMs: 2500,
			useRealConnectorInstallService: true,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'Work IQ Mail',
			selectDiscoveryResult: true,
		}),
	}),

	PendingConnectorRetry: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['The connector detail presents a pending connection with a Try Again action so authorization can be retried.'],
		render: renderPendingConnectorDetail,
	}),

	DiscoverAvailableSearchResultNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['At a narrow width, the available marketplace detail keeps Back, the resource icon, title, install state, and Install readable while Try this and the ordered Details table remain aligned in one scrollable column.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'correctness',
			selectDiscoveryResult: true,
			width: 560,
			height: 520,
		}),
	}),

	DiscoverMissingDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A missing marketplace customization shows the MCP-style warning banner and a primary Repair action above its details.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'repository review',
			selectDiscoveryResult: true,
			customizationMarketplaceDetailState: 'missing',
		}),
	}),

	DiscoverInstallErrorDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A marketplace installation error shows the MCP-style error banner with its failure reason and a disabled Install action above its details.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'repository review',
			selectDiscoveryResult: true,
			customizationMarketplaceDetailState: 'error',
		}),
	}),

	DiscoverUnavailableDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['An unavailable marketplace customization shows the MCP-style warning banner with its setup reason and a View Setup action above its details.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'repository review',
			selectDiscoveryResult: true,
			customizationMarketplaceDetailState: 'unavailable',
		}),
	}),

	DiscoverMcpDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['An MCP marketplace item without a safely resolved workbench server uses the generic detail presentation and preserves its setup/install state and metadata.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'website',
			selectDiscoveryResult: true,
		}),
	}),

	DiscoverPluginDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['An available plugin shows its icon beside the title, Try this, ordered linked metadata, and its remotely loaded README inline beneath one theme-aware page scrollbar. There is no Contains section.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'figma',
			selectDiscoveryResult: true,
		}),
	}),

	DiscoverInfiniteScroll: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The flat Discover results list keeps loaded rows visible with a trailing Marketplace loading placeholder, no loading text, and an inactive reserved progress slot above search.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'review',
			customizationMarketplaceState: 'loadingMore',
		}),
	}),

	DiscoverPluginsLoadingMore: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Plugins-filtered Discover results show a trailing Marketplace loading placeholder without loading text or an active horizontal bar.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: '@type:plugin',
			customizationMarketplaceState: 'loadingMore',
		}),
	}),

	DiscoverInstalledFilter: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: '@installed',
		}),
	}),

	DiscoverError: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			customizationMarketplaceState: 'error',
		}),
	}),

	DiscoverLoading: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Initial Discover loading shows the shared moving progress bar traveling across the full search-row width in reserved space, without loading text or row placeholders.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			customizationMarketplaceState: 'loading',
		}),
	}),

	DiscoverPartialLoading: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Browse renders available customization cards immediately while a quiet status reports that one of four sources has loaded and the shared progress bar remains active.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			customizationMarketplaceState: 'partialLoading',
		}),
	}),

	DiscoverCachedRefresh: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['Browse reuses cached customization cards immediately beneath the search row while the shared indeterminate progress bar remains active without loading text or an empty status gap.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			customizationMarketplaceState: 'cachedRefresh',
		}),
	}),

	DiscoverSearchLoading: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: '@type:plugin review',
			customizationMarketplaceState: 'loading',
		}),
	}),

	DiscoverInstallStates: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			customizationMarketplaceInstallationState: 'mixed',
		}),
	}),

	DiscoverMissingInstallation: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A recorded marketplace skill with missing files is shown as Missing files with primary Repair and secondary Uninstall actions.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'repository review',
			customizationMarketplaceInstallationState: 'missing',
		}),
	}),

	DiscoverRequiredPlugin: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Figma plugin required by the organization shows a disabled Uninstall action instead of Retry Uninstall.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'figma',
			customizationMarketplaceInstallationState: 'requiredPlugin',
		}),
	}),

	DiscoverInstallError: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The first resource has an installation error and Retry Install action while the remaining Discover results stay available.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			marketplaceVisibilityEnabled: true,
			discoveryQuery: 'review',
			customizationMarketplaceInstallationState: 'error',
		}),
	}),

	// MCP browse/marketplace mode — standalone widget with gallery results, scrollable
	// Verifies fix for https://github.com/microsoft/vscode/issues/304139
	McpBrowseMode: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: renderMcpBrowseMode,
	}),

	// Plugin browse/marketplace mode — standalone widget with marketplace results, scrollable
	PluginBrowseMode: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: renderPluginBrowseMode,
	}),

	PluginCatalogHome: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Plugins page shows separate User and Workspace sections plus Available, with no Featured section.'],
		render: renderPluginHomeMode,
	}),

	PluginCatalogSearch: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: renderPluginSearchMode,
	}),

	PluginCatalogHomeNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: renderPluginHomeNarrowMode,
	}),

	PluginCatalogHomeEmptyInstalled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: renderPluginHomeEmptyInstalledMode,
	}),

	// MCP disabled splash — chat.mcp.access set to 'none' by user
	McpDisabledByUser: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderMcpDisabled(ctx, false),
	}),

	// MCP disabled splash — chat.mcp.access locked to 'none' by enterprise policy
	McpDisabledByPolicy: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderMcpDisabled(ctx, true),
	}),

	// Plugins disabled splash — chat.plugins.enabled=false by user
	PluginsDisabledByUser: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderPluginDisabled(ctx, false),
	}),

	// Plugins disabled splash — chat.plugins.enabled locked to false by enterprise policy
	PluginsDisabledByPolicy: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderPluginDisabled(ctx, true),
	}),

	// Scrolled-to-bottom variants — verify last items are fully visible above footer
	PromptsTabScrolled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The scrolled Prompts tree has no vertical indent guide beneath group chevrons, its sticky group header matches the panel background, and its final rows remain inside the panel above the bottom inset.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Prompts,
			scrollToBottom: true,
		}),
	}),

	McpServersTabScrolled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			scrollToBottom: true,
		}),
	}),

	PluginsTabScrolled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			scrollToBottom: true,
		}),
	}),

	// Narrow viewport — catches badge clipping and layout overflow at small sizes
	McpServersTabNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			width: 550,
			height: 400,
		}),
	}),

	AgentsTabNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
			width: 550,
			height: 400,
		}),
	}),

	PluginsTabNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			width: 550,
			height: 400,
		}),
	}),

	// Item-preview view (after clicking an agent) — verifies the structured front
	// matter preview and rendered markdown body.
	AgentsItemPreview: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
			openFirstItem: true,
		}),
	}),

	// Raw markdown editor view reached from the structured preview's Edit action.
	AgentsItemRaw: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Agents,
			openFirstItem: true,
			editorDisplayMode: 'raw',
		}),
	}),

	// Built-in skill preview view — verifies that built-in skills open in the
	// structured preview while still offering an editable raw override path.
	BuiltinSkillItemPreview: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Skills,
			openFirstItem: true,
			openItemLabel: 'act-on-feedback',
		}),
	}),

	// Built-in skill raw view reached from the structured preview's Edit action.
	BuiltinSkillItemRaw: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Skills,
			openFirstItem: true,
			openItemLabel: 'act-on-feedback',
			editorDisplayMode: 'raw',
		}),
	}),

	// MCP definition editor — matches the standard customization file editor layout.
	McpServerDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			openFirstItem: true,
		}),
	}),

	// Narrow MCP editor — catches header overflow and editor framing regressions.
	McpServerDetailNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			openFirstItem: true,
			width: 550,
			height: 400,
		}),
	}),

	ConnectorDetail: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The Work IQ Mail connector detail shows connection controls, metadata, contained MCP servers, and external information instead of a raw MCP configuration.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			copilotConnectorsEnabled: true,
			mcpSearchQuery: 'workiq',
			openFirstItem: true,
			openItemLabel: 'Work IQ Mail',
		}),
	}),

	ConnectorDetailShort: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The connector detail overflows a short editor and scrolls with the themed overlay scrollbar (rounded slider, no arrow buttons) instead of the native browser scrollbar.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			copilotConnectorsEnabled: true,
			mcpSearchQuery: 'workiq',
			openFirstItem: true,
			openItemLabel: 'Work IQ Mail',
			height: 360,
		}),
	}),

	ConnectorDetailNarrow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The connector name and connection action remain within the detail header at a narrow width, with the homepage link in the Details table.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.McpServers,
			copilotConnectorsEnabled: true,
			mcpSearchQuery: 'workiq',
			openFirstItem: true,
			openItemLabel: 'workiq-mail-mcp',
			width: 550,
			height: 500,
		}),
	}),

	// Plugin detail view — same alignment check for the detail back button.
	PluginDetail: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The plugin detail page shows an overflowing README with themed vertical and horizontal scrollbars.'],
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			openFirstItem: true,
			pluginReadmeContent: overflowingPluginReadme,
		}),
	}),

	PluginDetailNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEditor(ctx, {
			sessionResource: localSessionResource,
			selectedSection: AICustomizationManagementSection.Plugins,
			openFirstItem: true,
			width: 550,
			height: 400,
		}),
	}),

	// Standalone embedded MCP detail widget with a workspace stdio definition.
	EmbeddedMcpDetailWorkspace: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedMcpDetail(ctx, makeLocalMcpServer('mcp-postgres', 'PostgreSQL', LocalMcpServerScope.Workspace, 'Database access for the active workspace', {
			type: McpServerType.LOCAL,
			command: 'npx',
			args: ['-y', '@modelcontextprotocol/server-postgres'],
		})),
	}),

	// Configuration form for a server from a workspace root .mcp.json, which supports a subset of mcp.json.
	EmbeddedMcpDetailConfigurationForm: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The MCP detail shows an editable configuration form with a stdio/http type switch, command and argument fields, environment variable name/value rows with remove buttons and a left-aligned Add Variable button, and Discard Changes/Save buttons. There is no Configuration heading, diagnostics text or footer divider.'],
		render: ctx => renderEmbeddedMcpDetail(ctx, makeLocalMcpServer('github', 'GitHub', LocalMcpServerScope.Workspace, 'GitHub repositories, issues and pull requests'), {
			width: 560,
			height: 700,
			source: { uri: URI.file('/workspace/.mcp.json') },
			editableConfiguration: {
				config: { type: McpServerType.LOCAL, command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_TOKEN}', GITHUB_HOST: 'github.com' } },
				format: McpResourceFormat.WorkspaceRoot,
				save: async () => { },
			},
		}),
	}),

	// Configuration form for a server from the Copilot CLI's mcp-config.json, which has no environment file.
	EmbeddedMcpDetailCopilotGlobalForm: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['light2026'],
		render: ctx => renderEmbeddedMcpDetail(ctx, makeLocalMcpServer('local-memory', 'local-memory', LocalMcpServerScope.User), {
			width: 560,
			height: 760,
			source: { uri: URI.file('/Users/me/.copilot/mcp-config.json') },
			editableConfiguration: {
				config: { type: McpServerType.LOCAL, command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], env: { MEMORY_FILE_PATH: '/Users/me/.copilot/memory.json' } },
				format: McpResourceFormat.CopilotGlobal,
				save: async () => { },
			},
		}),
	}),

	EmbeddedMcpDetailSourceLink: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The MCP detail header shows mcp.json as a themed source link above the configuration.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('mcp-postgres', 'PostgreSQL', LocalMcpServerScope.Workspace, 'Database access for the active workspace', {
				type: McpServerType.LOCAL,
				command: 'npx',
				args: ['-y', '@modelcontextprotocol/server-postgres'],
			}),
			{
				source: {
					uri: URI.file('/workspace/.vscode/mcp.json'),
					range: new Range(3, 3, 10, 4),
				},
			},
		),
	}),

	// Standalone embedded MCP detail widget with a user HTTP definition.
	EmbeddedMcpDetailUser: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedMcpDetail(ctx, makeLocalMcpServer('mcp-web-search', 'Web Search', LocalMcpServerScope.User, 'Search the web from any session', {
			type: McpServerType.REMOTE,
			url: 'https://mcp.example.com/search',
		})),
	}),

	EmbeddedMcpDetailBuiltinAgent: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The MCP detail header shows Built-in: Copilot as plain description text in the proportional font below the server name. There is no Edit Configuration button. Configuration explains that Copilot configures this server automatically so its definition can\'t be viewed or edited, followed by an Open Settings link.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('github-mcp-server', 'github-mcp-server', LocalMcpServerScope.User),
			{
				provenance: { label: 'Built-in: Copilot' },
				definitionUnavailable: {
					message: 'Copilot configures this server automatically, so its definition can\'t be viewed or edited.',
					settingId: 'chat.agentHost.githubMcpServer.enabled',
				},
			},
		),
	}),

	EmbeddedMcpDetailBuiltinExtension: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The MCP detail header shows Built-in: GitHub Copilot Chat as a themed link in the proportional font below the server name. There is no Edit Configuration button, and the HTTP configuration is shown below.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('github', 'GitHub', LocalMcpServerScope.User, 'GitHub tools from Copilot', {
				type: McpServerType.REMOTE,
				url: 'https://api.githubcopilot.com/mcp/',
			}),
			{ provenance: { label: 'Built-in: GitHub Copilot Chat', ariaLabel: 'Open extension details for GitHub Copilot Chat', open: () => { } } },
		),
	}),

	EmbeddedMcpDetailErrorUnsupported: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Two untitled diagnostic cards appear above Configuration and are stacked vertically with red backgrounds in color themes. The first reports the connection-refused error; the second says Not supported by Copilot and explains the unsupported source location.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('mcp-postgres', 'PostgreSQL', LocalMcpServerScope.Workspace, 'Database access', {
				type: McpServerType.LOCAL,
				command: 'npx',
				args: ['-y', '@modelcontextprotocol/server-postgres'],
			}),
			{
				width: 800,
				height: 560,
				harnessLabel: 'Copilot',
				error: 'Connection refused at localhost:5432. Check that the database is running.',
				compatibility: {
					id: 'mcp-postgres',
					kind: 'unsupported',
					details: ['The current configuration location for this server is not supported by the Copilot harness.\nMove the server configuration to the workspace root .mcp.json file.'],
				},
			},
		),
	}),

	EmbeddedMcpDetailPartiallySupported: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A single untitled yellow diagnostic card appears above Configuration. It says Partially supported by Copilot and lists two configuration limitations; no error card is shown.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('component-explorer', 'component-explorer', LocalMcpServerScope.Workspace, 'Component fixtures', {
				type: McpServerType.LOCAL,
				command: 'npm',
			}),
			{
				width: 800,
				height: 560,
				harnessLabel: 'Copilot',
				compatibility: {
					id: 'component-explorer',
					kind: 'partiallySupported',
					details: [
						'Environment files are not supported by the Copilot harness.\nMove required variables from the environment file into the server env configuration.',
						'Per-server sandbox settings are not supported by the Copilot harness.\nRemove the server sandbox setting to use the MCP server.',
					],
				},
			},
		),
	}),

	EmbeddedMcpDetailSupportUnknown: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A yellow compatibility card explains that support could not be determined because the server definition has not loaded, followed by an actionable refresh suggestion.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('component-explorer', 'component-explorer', LocalMcpServerScope.Workspace, 'Component fixtures', {
				type: McpServerType.LOCAL,
				command: 'npm',
			}),
			{
				width: 800,
				height: 560,
				harnessLabel: 'Copilot',
				compatibility: {
					id: 'component-explorer',
					kind: 'unknown',
					details: ['Compatibility cannot be determined because the server definition has not loaded.\nWait for MCP discovery to finish, then refresh this view.'],
				},
			},
		),
	}),

	EmbeddedMcpDetailCheckingCompatibility: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A neutral compatibility card with a loading icon says Checking compatibility with Copilot instead of showing a clean diagnostics state.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('component-explorer', 'component-explorer', LocalMcpServerScope.Workspace, 'Component fixtures', {
				type: McpServerType.LOCAL,
				command: 'npm',
			}),
			{
				width: 800,
				height: 560,
				harnessLabel: 'Copilot',
				compatibility: { id: 'component-explorer', kind: 'supported' },
				compatibilityResolved: false,
			},
		),
	}),

	EmbeddedMcpDetailCompatible: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The Configuration heading appears directly below the header. No diagnostics text, header or diagnostic cards are shown.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('component-explorer', 'component-explorer', LocalMcpServerScope.Workspace, 'Component fixtures', {
				type: McpServerType.LOCAL,
				command: 'npm',
			}),
			{
				width: 800,
				height: 560,
				harnessLabel: 'Copilot',
				compatibility: { id: 'component-explorer', kind: 'supported' },
			},
		),
	}),

	EmbeddedMcpDetailMigratable: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['A yellow Migrate MCP Server card appears above Configuration with a warning icon, text explaining that migration is required to keep working, and an emphasized Review Migrations link using the warning foreground instead of the generic blue link color. No error or compatibility issue card is shown.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('mcp-postgres', 'PostgreSQL', LocalMcpServerScope.Workspace, 'Database access', {
				type: McpServerType.LOCAL,
				command: 'npx',
				args: ['-y', '@modelcontextprotocol/server-postgres'],
			}),
			{
				width: 800,
				height: 560,
				harnessLabel: 'Copilot',
				compatibility: { id: 'mcp-postgres', kind: 'supported' },
				migratable: true,
			},
		),
	}),

	EmbeddedMcpDetailMigratableNarrow: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['In a narrow MCP detail, the migration warning copy and warning-foreground Review Migrations link remain readable without clipping or horizontal overflow.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('mcp-postgres', 'PostgreSQL', LocalMcpServerScope.Workspace, 'Database access', {
				type: McpServerType.LOCAL,
				command: 'npx',
				args: ['-y', '@modelcontextprotocol/server-postgres'],
			}),
			{
				width: 550,
				height: 500,
				harnessLabel: 'Copilot',
				compatibility: { id: 'mcp-postgres', kind: 'supported' },
				migratable: true,
			},
		),
	}),

	EmbeddedMcpDetailNeedsManualReview: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The MCP detail shows a single Partially supported by Copilot warning card above the server configuration. Its bulleted details explain that the OAuth client configuration is ignored and that the server needs to be migrated manually because its OAuth client secret is stored in VS Code. There is no separate Unsupported or Migrate MCP Server card and no Review Migrations link.'],
		render: ctx => renderEmbeddedMcpDetail(
			ctx,
			makeLocalMcpServer('oauth-secret', 'oauth-secret', LocalMcpServerScope.Workspace, undefined, {
				type: McpServerType.REMOTE,
				url: 'https://example.com/secret/mcp',
			}),
			{
				width: 800,
				height: 520,
				harnessLabel: 'Copilot',
				migrationEnabled: true,
				compatibility: {
					id: 'oauth-secret',
					kind: 'partiallySupported',
					details: ['The Copilot harness does not receive this server\'s custom OAuth client configuration from VS Code.\nMigrate this server to keep its OAuth client ID. Servers that use a client secret or enterprise-managed sign-in cannot be migrated.'],
				},
				manualReviewReason: 'This server\'s OAuth client uses a client secret stored in VS Code, which Copilot cannot use.',
			},
		),
	}),

	// Standalone embedded MCP detail widget before marketplace installation.
	EmbeddedMcpDetailUninstalled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedMcpDetail(ctx, galleryServers[0]),
	}),

	// Standalone embedded MCP detail widget — empty / no input state.
	EmbeddedMcpDetailEmpty: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedMcpDetail(ctx, undefined),
	}),

	// Standalone embedded plugin detail widget — installed plugin.
	EmbeddedPluginDetailInstalled: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The installed plugin detail shows its version, its marketplace and linked repository, and its location alongside Disable Globally and Uninstall actions. Uninstall uses the standard secondary button style, and the Disable Globally split-button divider is visible without leaking through the outer border at its top or bottom edge.'],
		render: ctx => renderEmbeddedPluginDetail(ctx, makeInstalledPluginItem('Linear', 'Issue tracking and project management integration', undefined, undefined, undefined, {
			marketplaceId: 'copilot', marketplacePlugin: 'Linear', repositoryUri: URI.parse('https://github.com/example/linear-plugin'),
		})),
	}),

	EmbeddedPluginDetailInstalledNoRepository: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['An installed plugin without trustworthy repository metadata omits the Repository row while retaining Version and Location.'],
		render: ctx => renderEmbeddedPluginDetail(ctx, makeInstalledPluginItem('Local Tools', 'Local-only plugin without marketplace provenance')),
	}),

	EmbeddedPluginDetailExcludedWorkspace: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedPluginDetail(ctx, makeInstalledPluginItem('PagerDuty', 'Incident response and on-call management', ContributionEnablementState.DisabledWorkspace)),
	}),

	EmbeddedPluginDetailPolicyBlocked: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedPluginDetail(ctx, makeInstalledPluginItem('Deployment Guard', 'Deployment controls managed by your organization', ContributionEnablementState.DisabledProfile, true)),
	}),

	EmbeddedPluginDetailRequiredByOrganization: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The organization-required plugin detail shows only a disabled Uninstall action, with no Managed by Organization button.'],
		render: ctx => renderEmbeddedPluginDetail(ctx, makeInstalledPluginItem('Handy Commands', 'Commands required by your organization', ContributionEnablementState.EnabledProfile, false, true)),
	}),

	// Standalone embedded plugin detail widget — marketplace plugin.
	EmbeddedPluginDetailMarketplace: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['The uninstalled plugin shows a linked Repository in Details alongside Version and Marketplace.'],
		render: ctx => renderEmbeddedPluginDetail(ctx, makeMarketplacePluginItem('Sentry', 'Error monitoring and performance tracing')),
	}),

	EmbeddedPluginDetailMarketplaceRecommended: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A Recommended badge follows the uninstalled plugin\'s name, and Install is enabled.'],
		render: ctx => renderEmbeddedPluginDetail(ctx, makeMarketplacePluginItem('Twilio', 'Communication APIs for SMS and voice', { recommendation: { source: 'organization', reason: 'Used for customer notifications' } })),
	}),

	EmbeddedPluginDetailMarketplaceBlockedByOrganization: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		expectedVisualDescriptions: ['A "Managed by your organization" tag follows the uninstalled plugin\'s name, and Install is disabled.'],
		render: ctx => renderEmbeddedPluginDetail(ctx, makeMarketplacePluginItem('Auth0', 'Identity and access management', { organizationRequiredEnabled: false })),
	}),

	// Standalone embedded plugin detail widget — empty / no input state.
	EmbeddedPluginDetailEmpty: defineComponentFixture({
		labels: { kind: 'screenshot', blocksCi: false },
		render: ctx => renderEmbeddedPluginDetail(ctx, undefined),
	}),
});
