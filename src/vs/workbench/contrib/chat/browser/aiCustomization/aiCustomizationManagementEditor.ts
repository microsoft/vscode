/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/aiCustomizationManagement.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { IManagedHover } from '../../../../../base/browser/ui/hover/hover.js';
import { CustomizationMarketplaceIcon, CustomizationMarketplaceMediaType, getCustomizationMarketplaceResourceKey, ICustomizationMarketplaceCursor, ICustomizationMarketplacePage, ICustomizationMarketplaceResource, ICustomizationMarketplaceService } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceConfiguration, CustomizationMarketplaceSources, getVisibleCustomizationMarketplaceSources } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { mcpAccessConfig, McpAccessValue, normalizeMcpGalleryUrl } from '../../../../../platform/mcp/common/mcpManagement.js';
import { getGitHubMcpRegistryIdentity, getGitHubMcpRegistryResourceIdentity } from '../../common/githubMcpRegistryIcons.js';
import { dirname as dirnamePath } from '../../../../../base/common/path.js';

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Delayer, RunOnceScheduler, Sequencer, timeout } from '../../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken } from '../../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { getErrorMessage, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Action } from '../../../../../base/common/actions.js';
import { DisposableStore, IDisposable, IReference, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { ResourceMap, ResourceSet } from '../../../../../base/common/map.js';
import { autorun } from '../../../../../base/common/observable.js';
import { Orientation, Sizing, SplitView } from '../../../../../base/browser/ui/splitview/splitview.js';
import { Color } from '../../../../../base/common/color.js';
import { localize } from '../../../../../nls.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext, SaveReason } from '../../../../common/editor.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IListEvent, IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { basename, dirname, getComparisonKey, isEqual } from '../../../../../base/common/resources.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { URI } from '../../../../../base/common/uri.js';
import { AICustomizationManagementEditorInput } from './aiCustomizationManagementEditorInput.js';
import { aiCustomizationManagementSectionRegistry, IAICustomizationManagementSectionWidget } from './aiCustomizationManagementSectionRegistry.js';
import { observeVisibleSectionBadges } from './aiCustomizationSectionBadges.js';
import { AICustomizationListWidget } from './aiCustomizationListWidget.js';
import { IAICustomizationListItem } from './aiCustomizationItemSource.js';
import { IAICustomizationItemsModel, ITEMS_MODEL_SECTIONS } from './aiCustomizationItemsModel.js';
import { renderCustomizationMarketplaceIcon } from './aiCustomizationPresentation.js';
import { McpListWidget } from './mcpListWidget.js';
import { PluginListWidget } from './pluginListWidget.js';
import { PluginMarketplacesWidget } from './pluginMarketplacesWidget.js';
import { ToolsListWidget } from './toolsListWidget.js';
import { AGENT_HOST_COPILOT_CLI_SESSION_TYPE } from '../agentSessions/agentHost/agentHostToolSetEnablementService.js';
import {
	AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID,
	AI_CUSTOMIZATION_MANAGEMENT_SIDEBAR_WIDTH_KEY,
	AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY,
	AICustomizationManagementSection,
	AICustomizationSource,
	CONTEXT_AI_CUSTOMIZATION_MANAGEMENT_EDITOR,
	CONTEXT_AI_CUSTOMIZATION_MANAGEMENT_SECTION,
	CONTEXT_AI_CUSTOMIZATION_MANAGEMENT_HARNESS,
	SIDEBAR_DEFAULT_WIDTH,
	SIDEBAR_MIN_WIDTH,
	SIDEBAR_MAX_WIDTH,
	CONTENT_MIN_WIDTH,
} from './aiCustomizationManagement.js';
import { skillIcon } from './aiCustomizationIcons.js';
import { ChatModelsWidget } from '../chatManagement/chatModelsWidget.js';
import { IChatWidgetService } from '../chat.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { startCopilotChatWithPrompt } from '../agentSessions/copilotChatPrompt.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { PromptsType, Target } from '../../common/promptSyntax/promptTypes.js';
import { CustomizationMigration, CustomizationMigrationCandidate, CustomizationMigrationType, FileCustomizationMigrationFailureReason, getCustomizationMigrationTargetType, getMcpServerCustomizationMigrationCandidateKey, GuidanceCustomizationMigration, ICustomizationMigrationService, IMcpServerCustomizationMigrationCandidate, IMcpServerCustomizationMigrationExclusion, IMcpServerCustomizationMigrationResult, IPluginMarketplaceCustomizationMigrationCandidate, IPluginMarketplaceCustomizationMigrationResult, isFileCustomizationMigrationCandidate, isMcpServerCustomizationMigrationCandidate, isPluginMarketplaceCustomizationMigrationCandidate, MigratableConfiguration } from '../../common/promptSyntax/service/customizationMigrationService.js';
import { ICustomizationMigrationTelemetryService } from '../../common/promptSyntax/service/customizationMigrationTelemetryService.js';
import { IPromptsService, PromptsStorage } from '../../common/promptSyntax/service/promptsService.js';
import { IHeaderAttribute, IValue, ParsedPromptFile, PromptHeaderAttributes } from '../../common/promptSyntax/promptFileParser.js';
import { AGENT_MD_FILENAME } from '../../common/promptSyntax/config/promptFileLocations.js';
import { PromptsConfig } from '../../common/promptSyntax/config/config.js';
import { getAttributeDefinition, getTarget } from '../../common/promptSyntax/languageProviders/promptFileAttributes.js';
import { INewPromptOptions, NEW_PROMPT_COMMAND_ID, NEW_INSTRUCTIONS_COMMAND_ID, NEW_AGENT_COMMAND_ID, NEW_SKILL_COMMAND_ID } from '../promptSyntax/newPromptFileActions.js';
import { createCopilotHook } from '../promptSyntax/hookActions.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { resolveWorkspaceTargetDirectory, resolveUserTargetDirectory, CustomizationLocationPicker } from './customizationCreatorService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { AICustomizationSources, IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { isAgentHostTarget, isRemoteAgentHostTarget, NEW_SESSION_IN_AGENTS_WINDOW_COMMAND_ID } from '../../common/chatSessionsService.js';
import { IAgentCustomizationInstallationAnswers, IAgentCustomizationInstallationConfigurationRequest } from '../../../../../platform/agentHost/common/agent.js';
import { hasReadableCustomizationContent } from '../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { isRemoteAgentHostSessionType, parseAgentHostHarness } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { createTextBufferFactoryFromSnapshot } from '../../../../../editor/common/model/textModel.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { isCustomizationDiscoveryAvailable, isCustomizationMarketplaceValueFromDefault } from './customizationMarketplaceConfiguration.js';
import { getSimpleEditorOptions } from '../../../codeEditor/browser/simpleEditorOptions.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../../platform/files/common/files.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { NotificationTelemetryId } from '../../../../../platform/notification/common/notificationTelemetry.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { isHarnessPluginDetailInput, PluginDetailInput } from './customizationHarnessPlugins.js';
import { createWorkbenchMcpServerDetailInput, EmbeddedMcpServerDetail, findMcpServerDetailMigrationEntry, IMcpServerDetailInput, isMcpServerDetailMigratable } from './embeddedMcpServerDetail.js';
import { EmbeddedAgentPluginDetail, resolvePluginSkillUri } from './embeddedAgentPluginDetail.js';
import { EmbeddedConnectorDetail } from './embeddedConnectorDetail.js';
import { ICopilotConnector, ICopilotConnectorsService } from './copilotConnectorsService.js';
import { EmbeddedMarketplaceDetail } from './embeddedMarketplaceDetail.js';
import { IMcpService, IMcpWorkbenchService, isMcpOAuthClientSecretStorageKey, type IWorkbenchMcpServer, McpServerInstallState } from '../../../mcp/common/mcpTypes.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { IAgentHostCustomizationService } from '../agentSessions/agentHost/agentHostCustomizationService.js';
import { IAgentHostActiveClientService } from '../agentSessions/agentHost/agentHostActiveClientService.js';
import { ICustomizationInstallationConfigurationService } from '../agentSessions/agentHost/customizationInstallationConfigurationService.js';
import { McpServerInstallForm } from '../agentSessions/agentHost/mcpServerInstallForm.js';
import { type CustomizationSourceFolderReadiness, ICustomizationHarnessService, type ICustomizationSourceFolder } from '../../common/customizationHarnessService.js';
import { ChatConfiguration } from '../../common/constants.js';
import { getChatSessionType, isUntitledChatSession } from '../../common/model/chatUri.js';
import { openCustomizationChat } from '../actions/chatActions.js';
import { AICustomizationWelcomePage, type ICustomizationMarketplaceOrigin, type ICustomizationMigrationCategorySummary, type IInstalledCustomizationTarget } from './aiCustomizationWelcomePage.js';
import { ICustomizationMarketplaceInstallService } from '../../common/customizationMarketplaceInstallService.js';
import { createCustomizationMigrationAgentPrompt, getCustomizationMigrationConflictTarget, type CustomizationMigrationTargetFolders, type ICustomizationMigrationFailure, type ICustomizationMigrationNameConflict, type IMigratedCustomizationsWithFailureReasonsResult, migrateCustomizations, resolveWorkspaceMigrationTargetFolder } from './customizationMigration.js';
import { getLocalFormatHookMessage, resolveHookCommandFiles } from './localFormatHooks.js';
import { CUSTOMIZATION_MIGRATION_CATEGORIES, CustomizationMigrationCategoryId, customizationMigrationGuidance, getCustomizationMigrationCategory, homepageMigrationCategories, type ICustomizationMigrationCategory } from './customizationMigrationCategories.js';
import { getCustomizationMigrationGroupIgnoreKey, getIgnoredCustomizationMigrationGroupKeys, storeIgnoredCustomizationMigrationGroupKeys } from './customizationMigrationIgnoredGroups.js';
import { createCustomizationMigrationRecoveryPlan, ICustomizationMigrationRecoveryManifest, listCustomizationMigrationRecoveries, prepareCustomizationMigrationRecovery, restoreCustomizationMigrationSources, updateCustomizationMigrationRecovery } from './customizationMigrationRecovery.js';
import { CustomizationMigrationResultToolId } from './customizationMigrationResultTool.js';
import {
	CustomizationMigrationDashboard,
	type ICustomizationMigrationDashboardDestination,
	type ICustomizationMigrationDashboardOverview,
	type ICustomizationMigrationDashboardCategory,
	type ICustomizationMigrationDashboardItem,
	type ICustomizationMigrationDashboardRecovery,
} from './customizationMigrationDashboard.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { showNoFoldersDialog } from '../promptSyntax/pickers/askForPromptSourceFolder.js';
import { showExtensionsWithIdsCommandId } from '../../../extensions/browser/extensionsActions.js';

const $ = DOM.$;

/**
 * Whether a detail page's primary action can receive focus: it exists, is enabled, and is shown.
 */
function isFocusablePrimaryAction(button: Button | undefined): button is Button {
	return !!button && button.enabled && button.element.checkVisibility();
}

/**
 * Whether a keyboard event target is a control in a detail page header. Header controls are buttons
 * that do not use arrow keys, so the page can use them to scroll its content.
 */
function isHeaderControl(header: HTMLElement, target: EventTarget | null): boolean {
	return DOM.isHTMLElement(target) && header.contains(target);
}

//#region Telemetry

type CustomizationEditorOpenedEvent = {
	section: string;
};

type CustomizationEditorOpenedClassification = {
	section: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The initially selected section when the editor opens.' };
	owner: 'joshspicer';
	comment: 'Tracks when the Agent Customizations editor is opened.';
};

type CustomizationEditorSectionChangedEvent = {
	section: string;
};

type CustomizationEditorSectionChangedClassification = {
	section: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The section the user navigated to.' };
	owner: 'joshspicer';
	comment: 'Tracks section navigation within the Agent Customizations editor.';
};

export function isCurrentPluginContributionNavigation(
	requestGeneration: number,
	currentGeneration: number,
	requestedSection: AICustomizationManagementSection,
	selectedSection: AICustomizationManagementSection | undefined,
	isListView: boolean,
): boolean {
	return requestGeneration === currentGeneration && requestedSection === selectedSection && isListView;
}

export function isCurrentConnectorDetailNavigation(
	requestGeneration: number,
	currentGeneration: number,
	requestInput: object | undefined,
	currentInput: object | undefined,
): boolean {
	return requestGeneration === currentGeneration && requestInput !== undefined && requestInput === currentInput;
}

export const enum CopilotConnectorDetailOpenResult {
	Opened = 'opened',
	NotFound = 'notFound',
	Superseded = 'superseded',
}

type CustomizationEditorItemSelectedEvent = {
	section: string;
	promptType: string;
	storage: string;
};

type CustomizationEditorItemSelectedClassification = {
	section: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The active section when the item was selected.' };
	promptType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The prompt type of the selected item.' };
	storage: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The storage location of the selected item (local, user, extension, plugin, builtin).' };
	owner: 'joshspicer';
	comment: 'Tracks item selection in the Agent Customizations editor.';
};

type CustomizationEditorCreateItemEvent = {
	section: string;
	promptType: string;
	creationMode: 'ai' | 'manual';
	target: string;
};

type CustomizationEditorCreateItemClassification = {
	section: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The active section when the item was created.' };
	promptType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of customization being created.' };
	creationMode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the item was created via AI-guided flow or manual creation.' };
	target: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The target storage for the new item (workspace, user).' };
	owner: 'joshspicer';
	comment: 'Tracks customization creation in the Agent Customizations editor.';
};

type CustomizationEditorSaveItemEvent = {
	promptType: string;
	storage: string;
	saveTarget: string;
};

type CustomizationEditorSaveItemClassification = {
	promptType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of customization being saved.' };
	storage: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The original storage location of the item.' };
	saveTarget: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The target storage for the save (workspace, user, existing).' };
	owner: 'joshspicer';
	comment: 'Tracks save actions in the Agent Customizations editor.';
};

//#endregion

//#region Sidebar Section Item

interface ISectionItem {
	readonly id: AICustomizationManagementSection;
	readonly label: string;
	readonly description: string;
	readonly separatorBefore?: boolean;
	count: number;
	/** Describes why the entry shows a badge, if it does. */
	badge?: string;
}

const SECTION_ITEM_HEIGHT = 26;
const SECTION_ITEM_SEPARATOR_SPACING = 8;

function getSectionItemHeight(element: ISectionItem): number {
	return SECTION_ITEM_HEIGHT + (element.separatorBefore ? SECTION_ITEM_SEPARATOR_SPACING : 0);
}

interface ISaveTargetQuickPickItem extends IQuickPickItem {
	readonly target: 'workspace' | 'user' | 'cancel';
	readonly folder?: URI;
}

interface IMigrationTargetQuickPickItem extends IQuickPickItem {
	readonly folder: ICustomizationSourceFolder;
}

interface IMigrationDestinationQuickPickItem extends IQuickPickItem {
	readonly folder?: ICustomizationSourceFolder;
	readonly chooseAnother?: boolean;
}

interface IBuiltinPromptSaveRequest {
	readonly target: 'workspace' | 'user';
	readonly folder: URI;
	readonly sourceUri: URI;
	readonly content: string;
	readonly promptType: PromptsType;
	readonly projectRoot?: URI;
}

interface IExistingCustomizationSaveRequest {
	readonly fileUri: URI;
	readonly content: string;
	readonly projectRoot?: URI;
}

class SectionItemDelegate implements IListVirtualDelegate<ISectionItem> {
	getHeight(element: ISectionItem): number {
		return getSectionItemHeight(element);
	}

	getTemplateId(): string {
		return 'sectionItem';
	}
}

interface ISectionItemTemplateData {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
	readonly badge: HTMLElement;
	readonly count: HTMLElement;
	readonly templateDisposables: DisposableStore;
}

class SectionItemRenderer implements IListRenderer<ISectionItem, ISectionItemTemplateData> {
	readonly templateId = 'sectionItem';

	constructor(private readonly hoverService: IHoverService) { }

	renderTemplate(container: HTMLElement): ISectionItemTemplateData {
		container.classList.add('section-list-item');
		const label = DOM.append(container, $('.section-label'));
		// The row's accessible name includes the badge description.
		const badge = DOM.append(container, $('.section-badge', { 'aria-hidden': 'true' }));
		const count = DOM.append(container, $('.section-count'));
		const templateDisposables = new DisposableStore();
		return { container, label, badge, count, templateDisposables };
	}

	renderElement(element: ISectionItem, index: number, templateData: ISectionItemTemplateData): void {
		templateData.templateDisposables.clear();
		templateData.container.classList.toggle('section-separator-before', element.separatorBefore === true);
		// Leaves the separator's spacing above the row's box, so the row's hover, selection, and focus look like the other rows'.
		templateData.container.style.marginTop = element.separatorBefore ? `${SECTION_ITEM_SEPARATOR_SPACING}px` : '';
		templateData.container.style.maxHeight = element.separatorBefore ? `${SECTION_ITEM_HEIGHT}px` : '';
		templateData.label.textContent = element.label;
		templateData.badge.style.display = element.badge ? '' : 'none';
		if (element.count > 0) {
			templateData.count.textContent = String(element.count);
			templateData.count.style.display = '';
		} else {
			templateData.count.textContent = '';
			templateData.count.style.display = 'none';
		}
		templateData.templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), templateData.container, element.badge ?? element.description));
	}

	disposeTemplate(templateData: ISectionItemTemplateData): void {
		templateData.templateDisposables.dispose();
	}
}

//#endregion

type CustomizationDetailBaseOrigin =
	| { readonly kind: 'discover'; readonly marketplaceOrigin?: ICustomizationMarketplaceOrigin }
	| { readonly kind: 'section'; readonly section: AICustomizationManagementSection }
	| { readonly kind: 'migration' };

type CustomizationDetailOrigin =
	| CustomizationDetailBaseOrigin
	| { readonly kind: 'pluginDetail'; readonly item: PluginDetailInput; readonly origin: CustomizationDetailBaseOrigin };

interface IMigrationDetailContext {
	readonly item: ICustomizationMigrationDashboardItem;
	readonly storage: PromptsStorage;
}

interface IMigrationDetailActions {
	readonly migrate: Button;
	readonly delete: Button;
}

/**
 * Editor pane for the AI Customizations Management Editor.
 * Provides a global view of all AI customizations with a sidebar for navigation
 * and a content area showing a searchable list of items.
 */
export class AICustomizationManagementEditor extends EditorPane {

	static readonly ID = AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID;

	private container!: HTMLElement;
	private splitViewContainer!: HTMLElement;
	private splitView!: SplitView<number>;
	private sidebarContainer!: HTMLElement;
	private sectionsListContainer: HTMLElement | undefined;
	private sectionsList!: WorkbenchList<ISectionItem>;
	private contentContainer!: HTMLElement;
	private contentInner!: HTMLElement;
	private listWidget!: AICustomizationListWidget;
	private listWidgetSectionLoad: Promise<void> = Promise.resolve();
	private mcpListWidget: McpListWidget | undefined;
	private pluginListWidget: PluginListWidget | undefined;
	private pluginMarketplacesWidget: PluginMarketplacesWidget | undefined;
	private pluginMarketplacesVisible = false;
	private modelsWidget: ChatModelsWidget | undefined;
	private toolsListWidget: ToolsListWidget | undefined;
	private promptsContentContainer!: HTMLElement;
	private mcpContentContainer: HTMLElement | undefined;
	private pluginContentContainer: HTMLElement | undefined;
	private modelsContentContainer: HTMLElement | undefined;
	private toolsContentContainer: HTMLElement | undefined;
	private readonly contributedSectionContainers = new Map<AICustomizationManagementSection, HTMLElement>();
	private readonly contributedSectionWidgets = new Map<AICustomizationManagementSection, IAICustomizationManagementSectionWidget>();
	private readonly contributedSectionWidgetDisposables = new Map<AICustomizationManagementSection, DisposableStore>();
	private modelsFooterElement: HTMLElement | undefined;

	// Embedded editor state
	private editorContentContainer: HTMLElement | undefined;
	private editorPreviewContainer: HTMLElement | undefined;
	private editorPreviewScrollContainer: HTMLElement | undefined;
	private editorPreviewIssuesContainer: HTMLElement | undefined;
	private editorPreviewFrontMatterSection: HTMLElement | undefined;
	private editorPreviewFrontMatterTitle: HTMLElement | undefined;
	private editorPreviewFrontMatterContainer: HTMLElement | undefined;
	private editorPreviewBodySection: HTMLElement | undefined;
	private editorPreviewBodyTitle: HTMLElement | undefined;
	private editorPreviewBodyContainer: HTMLElement | undefined;
	private embeddedEditorContainer: HTMLElement | undefined;
	private embeddedEditor: CodeEditorWidget | undefined;
	private editorActionButton!: HTMLButtonElement;
	private editorActionButtonHover: IManagedHover | undefined;
	private editorActionButtonIcon!: HTMLElement;
	private editorModeButton: HTMLButtonElement | undefined;
	private editorMigrationDetailActions: IMigrationDetailActions | undefined;
	private editorMigrationDetailWarning: HTMLElement | undefined;
	private editorHookMigrationNotice: HTMLElement | undefined;
	private editorHookMigrationNoticeMessage: HTMLElement | undefined;
	private editorHookMigrationNoticeLink: HTMLAnchorElement | undefined;
	/** The list's explanation for a Local-format hook that is not a migration candidate here, such as a plugin hook. */
	private currentLocalFormatHookMessage: string | undefined;
	private editorActionButtonInProgress = false;
	private editorDisplayMode: 'preview' | 'raw' = 'preview';
	private currentCustomizationDetail = false;
	private editorItemMarketplaceIcon: CustomizationMarketplaceIcon | undefined;
	private editorItemIconElement!: HTMLElement;
	private editorItemNameElement!: HTMLElement;
	private editorItemDescriptionElement!: HTMLElement;
	private editorItemPathElement!: HTMLAnchorElement;
	private editorSaveIndicator!: HTMLElement;
	private readonly editorModelChangeDisposables = this._register(new DisposableStore());
	private readonly editorPreviewDisposables = this._register(new DisposableStore());
	private readonly editorItemIconDisposables = this._register(new DisposableStore());
	private readonly editorPreviewRenderScheduler = this._register(new RunOnceScheduler(() => {
		if (this.viewMode === 'editor' && this.editorDisplayMode === 'preview') {
			this.renderCurrentEditorPreview();
		}
	}, 200));
	private readonly builtinEditingSessions = new Map<string, { model: ITextModel; originalContent: string }>();
	private currentEditingUri: URI | undefined;
	private currentEditingProjectRoot: URI | undefined;
	private currentEditingSource: AICustomizationSource | undefined;
	private currentEditingPromptType: PromptsType | undefined;
	private currentEditingReadOnly = false;
	private editorReturnViewMode: 'list' | 'migration' = 'list';
	private customizationDetailOrigin: CustomizationDetailOrigin | undefined;
	private currentModelRef: IReference<IResolvedTextEditorModel> | undefined;
	private viewMode: 'list' | 'migration' | 'editor' | 'marketplaceDetail' | 'mcpDetail' | 'connectorDetail' | 'pluginDetail' = 'list';
	private migrationContentContainer: HTMLElement | undefined;
	private migrationDashboardContainer: HTMLElement | undefined;
	private migrationDashboardScrollable: DomScrollableElement | undefined;
	private migrationDashboard: CustomizationMigrationDashboard | undefined;
	private migrationFlowId: string | undefined;
	private currentMigrationDetail: IMigrationDetailContext | undefined;
	private migrationContextKey = '';
	private selectedCustomizationMigrationItems = new ResourceMap<Set<PromptsStorage>>();
	private guidanceMigrations: readonly GuidanceCustomizationMigration[] = [];
	private selectedMcpServerMigrationItems = new Set<string>();
	private knownMcpServerMigrationItems = new Set<string>();
	private selectedPluginMarketplaceMigrationItems = new Set<string>();
	private knownPluginMarketplaceMigrationItems = new Set<string>();
	private readonly recentlyMigratedCustomizationItems = new Set<string>();
	private agentMigrationRecoveries: readonly { readonly manifestResource: URI; readonly manifest: ICustomizationMigrationRecoveryManifest }[] = [];
	private selectedCustomizationMigrationTargets = new Map<string, ICustomizationSourceFolder>();
	private readonly explicitlySelectedCustomizationMigrationTargets = new Set<string>();

	// Embedded MCP server detail view
	private mcpDetailContainer: HTMLElement | undefined;
	private embeddedMcpDetail: EmbeddedMcpServerDetail | undefined;
	private mcpDetailScrollable: DomScrollableElement | undefined;
	private mcpDetailInput: IMcpServerDetailInput | undefined;
	private mcpDetailBackButton: HTMLButtonElement | undefined;
	private mcpDetailBackHover: IManagedHover | undefined;
	private mcpDetailOrigin: CustomizationDetailBaseOrigin | undefined;
	private mcpMigrationDetailActions: IMigrationDetailActions | undefined;
	private readonly mcpDetailDisposables = this._register(new DisposableStore());
	private readonly mcpDetailScrollUpdate = this._register(new MutableDisposable());

	// Embedded connector detail view
	private connectorDetailContainer: HTMLElement | undefined;
	private embeddedConnectorDetail: EmbeddedConnectorDetail | undefined;
	private connectorDetailScrollable: DomScrollableElement | undefined;
	private readonly connectorDetailScrollUpdate = this._register(new MutableDisposable());
	private connectorDetailBackButton: HTMLButtonElement | undefined;
	private connectorDetailBackHover: IManagedHover | undefined;

	private marketplaceDetailContainer: HTMLElement | undefined;
	private marketplaceDetailScrollable: DomScrollableElement | undefined;
	private embeddedMarketplaceDetail: EmbeddedMarketplaceDetail | undefined;
	private marketplaceDetailBackButton: HTMLButtonElement | undefined;
	private marketplaceDetailBackHover: IManagedHover | undefined;
	private marketplaceDetailOrigin: ICustomizationMarketplaceOrigin | undefined;
	private marketplaceDetailResource: ICustomizationMarketplaceResource | undefined;
	private readonly marketplaceDetailScrollUpdate = this._register(new MutableDisposable());

	// Embedded plugin detail view
	private pluginDetailContainer: HTMLElement | undefined;
	private embeddedPluginDetail: EmbeddedAgentPluginDetail | undefined;
	private pluginDetailScrollable: DomScrollableElement | undefined;
	private pluginDetailBackButton: HTMLButtonElement | undefined;
	private pluginDetailBackHover: IManagedHover | undefined;
	private readonly pluginDetailDisposables = this._register(new DisposableStore());
	private readonly pluginDetailScrollUpdate = this._register(new MutableDisposable());
	private pluginDetailInput: PluginDetailInput | undefined;
	private pluginDetailOrigin: CustomizationDetailBaseOrigin | undefined;

	// The form that configures an MCP server installation, shown over the current page
	private readonly mcpInstallPage = this._register(new MutableDisposable<IDisposable & { readonly form: McpServerInstallForm; readonly returnFocus: Element | null }>());
	private readonly mcpInstallPresenter = this._register(new MutableDisposable());

	private dimension: DOM.Dimension | undefined;
	private readonly sections: ISectionItem[] = [];
	private readonly sectionBadges = new Map<AICustomizationManagementSection, string>();
	private readonly allSections: ISectionItem[] = [];
	private selectedSection: AICustomizationManagementSection | undefined;
	private contentNavigationGeneration = 0;

	// Welcome page
	private welcomePage: AICustomizationWelcomePage | undefined;
	private customizationsByMigrationCategory = new Map<CustomizationMigrationCategoryId, readonly CustomizationMigrationCandidate[]>();
	private pluginMarketplaceMigrationDiscoveryError: Error | undefined;
	private mcpServerMigrationExclusions: readonly IMcpServerCustomizationMigrationExclusion[] = [];
	private customizationMigrationTargetFoldersByType = new Map<PromptsType, readonly ICustomizationSourceFolder[]>();
	private customizationMigrationRefreshSequence = 0;
	private readonly customizationMigrationRefreshDelayer = this._register(new Delayer<void>(0));
	private readonly customizationMigrationRequest = this._register(new DisposableStore());
	private customizationMigrationLoading = false;
	private customizationMigrationLoadError: string | undefined;
	private customizationMigrationResultsSettled = false;
	private customizationMigrationInProgress = false;
	private customizationMigrationWritesInProgress = false;
	private activeCustomizationMigration: { readonly categoryId: CustomizationMigrationCategoryId; readonly storage: PromptsStorage } | undefined;

	private readonly editorDisposables = this._register(new DisposableStore());
	private _editorContentChanged = false;
	/**
	 * Tracks a save that has not been committed to git yet. Auto save clears the dirty state, so
	 * this is tracked separately from {@link _editorContentChanged} to still commit when leaving the editor.
	 */
	private _editorHasUncommittedSave = false;
	private readonly customizationCommitSequencer = new Sequencer();
	private _previousActiveHarnessId: string | undefined;

	private sidebarHeaderContainer: HTMLElement | undefined;
	private homeButton: HTMLElement | undefined;
	private homeButtonLabel: HTMLElement | undefined;
	private migrationShortcutContainer: HTMLElement | undefined;
	private migrationShortcutButton: HTMLButtonElement | undefined;
	private migrationShortcutCount: HTMLElement | undefined;
	private sidebarWidth = 0;
	private sidebarHeight = 0;

	private readonly inEditorContextKey: IContextKey<boolean>;
	private readonly sectionContextKey: IContextKey<string>;
	private readonly harnessContextKey: IContextKey<string>;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ICommandService private readonly commandService: ICommandService,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
		@IPromptsService private readonly promptsService: IPromptsService,
		@ICustomizationMigrationService private readonly customizationMigrationService: ICustomizationMigrationService,
		@ITextModelService private readonly textModelService: ITextModelService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkingCopyService private readonly workingCopyService: IWorkingCopyService,
		@IHoverService private readonly hoverService: IHoverService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IModelService private readonly modelService: IModelService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@INotificationService private readonly notificationService: INotificationService,
		@IProgressService private readonly progressService: IProgressService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IDialogService private readonly dialogService: IDialogService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
		@IViewsService private readonly viewsService: IViewsService,
		@ILabelService private readonly labelService: ILabelService,
		@IAICustomizationItemsModel private readonly itemsModel: IAICustomizationItemsModel,
		@IMcpService private readonly mcpService: IMcpService,
		@IMcpWorkbenchService private readonly mcpWorkbenchService: IMcpWorkbenchService,
		@IAgentHostCustomizationService private readonly agentHostCustomizationService: IAgentHostCustomizationService,
		@ICustomizationMigrationTelemetryService private readonly customizationMigrationTelemetryService: ICustomizationMigrationTelemetryService,
		@IEditorService private readonly editorService: IEditorService,
		@ICustomizationMarketplaceService private readonly marketplaceService: ICustomizationMarketplaceService,
		@ICustomizationMarketplaceInstallService private readonly marketplaceInstallService: ICustomizationMarketplaceInstallService,
		@ICopilotConnectorsService private readonly copilotConnectorsService: ICopilotConnectorsService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IChatService private readonly chatService: IChatService,
		@IAgentHostActiveClientService private readonly agentHostActiveClientService: IAgentHostActiveClientService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@ICustomizationInstallationConfigurationService private readonly installationConfigurationService: ICustomizationInstallationConfigurationService,
	) {
		super(AICustomizationManagementEditor.ID, group, telemetryService, themeService, storageService);

		this.inEditorContextKey = CONTEXT_AI_CUSTOMIZATION_MANAGEMENT_EDITOR.bindTo(contextKeyService);
		this.sectionContextKey = CONTEXT_AI_CUSTOMIZATION_MANAGEMENT_SECTION.bindTo(contextKeyService);
		this.harnessContextKey = CONTEXT_AI_CUSTOMIZATION_MANAGEMENT_HARNESS.bindTo(contextKeyService);
		this.updateTargetLabelPresentation();
		this._register(this.themeService.onDidColorThemeChange(() => this.renderEditorItemIcon()));

		// Track workspace changes for embedded editor
		this._register(autorun(reader => {
			this.workspaceService.activeProjectRoot.read(reader);
			this.workspaceService.activeProjectLabel.read(reader);
			this.workspaceService.activeTargetLabels?.read(reader);
			this.updateTargetLabelPresentation();
			if (this.viewMode === 'editor') {
				this.currentEditingProjectRoot = this.workspaceService.getActiveProjectRoot();
			}
		}));
		this._register(toDisposable(() => {
			this.currentModelRef?.dispose();
			this.currentModelRef = undefined;
		}));
		this._register(toDisposable(() => this.disposeBuiltinEditingSessions()));

		// Build sections from the workspace service configuration
		const sectionInfo: Record<string, { label: string; description: string }> = {
			[AICustomizationManagementSection.Agents]: { label: localize('agents', "Agents"), description: localize('agentsDesc', "Define custom agents with specialized personas, tool access, and instructions for specific tasks.") },
			[AICustomizationManagementSection.Skills]: { label: localize('skills', "Skills"), description: localize('skillsDesc', "Create reusable skill files that provide domain-specific knowledge and workflows.") },
			[AICustomizationManagementSection.Instructions]: { label: localize('instructions', "Instructions"), description: localize('instructionsDesc', "Set always-on instructions that guide AI behavior across your workspace or user profile.") },
			[AICustomizationManagementSection.Prompts]: { label: localize('prompts', "Prompts"), description: localize('promptsDesc', "Reusable prompt templates that can be invoked as slash commands.") },
			[AICustomizationManagementSection.Hooks]: { label: localize('hooks', "Hooks"), description: localize('hooksDesc', "Configure automated actions triggered by events like saving files or running tasks.") },
			[AICustomizationManagementSection.McpServers]: { label: localize('mcpServers', "MCP Servers"), description: localize('mcpServersDesc', "Connect external tool servers that extend AI capabilities with custom tools and data sources.") },
			[AICustomizationManagementSection.Plugins]: { label: localize('plugins', "Plugins"), description: localize('pluginsDesc', "Install and manage agent plugins that add additional tools, skills, and integrations.") },
			[AICustomizationManagementSection.Models]: { label: localize('models', "Models"), description: localize('modelsDesc', "Configure and manage language models available for use.") },
			[AICustomizationManagementSection.Tools]: { label: localize('tools', "Tools"), description: localize('toolsDesc', "Enable or disable groups of language model tools available to chat.") },
		};
		const activeHarnessId = this.harnessService.activeHarness.get();
		for (const id of this.workspaceService.managementSections) {
			const contribution = aiCustomizationManagementSectionRegistry.get(id, activeHarnessId) ?? aiCustomizationManagementSectionRegistry.getDefault(id);
			const info = contribution ?? sectionInfo[id];
			if (info) {
				this.allSections.push({ id, label: info.label, description: info.description, separatorBefore: contribution?.separatorBefore, count: 0 });
			}
		}
		this.rebuildVisibleSections();

		// Restore selected section from storage, falling back to welcome page
		const savedSection = this.storageService.get(AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY, StorageScope.PROFILE);
		if (savedSection && this.sections.some(s => s.id === savedSection)) {
			this.selectedSection = savedSection as AICustomizationManagementSection;
		} else {
			this.selectedSection = undefined; // Show welcome page
		}
	}

	protected override createEditor(parent: HTMLElement): void {
		this.cancelCustomizationMigrationRefresh();
		this.editorDisposables.clear();
		this.contributedSectionContainers.clear();
		this.contributedSectionWidgets.clear();
		this.contributedSectionWidgetDisposables.clear();
		this.container = DOM.append(parent, $('.ai-customization-management-editor'));
		this.trackPointerFocus(this.container);

		this.createSplitView();
		this.updateStyles();
	}

	/**
	 * Marks the editor while the latest input was a pointer. Monaco lists focus themselves from script
	 * on mouse down, so controls focused after clicking a row still match `:focus-visible`. Detail page
	 * header controls use this marker to show their focus ring only for keyboard navigation.
	 */
	private trackPointerFocus(container: HTMLElement): void {
		const targetWindow = DOM.getWindow(container);
		this.editorDisposables.add(DOM.addDisposableListener(targetWindow, DOM.EventType.POINTER_DOWN, () => container.classList.add('pointer-focus'), true));
		this.editorDisposables.add(DOM.addDisposableListener(targetWindow, DOM.EventType.KEY_DOWN, () => container.classList.remove('pointer-focus'), true));
	}

	private createSplitView(): void {
		this.splitViewContainer = DOM.append(this.container, $('.management-split-view'));

		this.sidebarContainer = $('.management-sidebar');
		this.contentContainer = $('.management-content');

		this.createSidebar();
		this.createContent();

		this.splitView = this.editorDisposables.add(new SplitView(this.splitViewContainer, {
			orientation: Orientation.HORIZONTAL,
			proportionalLayout: true,
		}));

		const savedWidth = this.storageService.getNumber(AI_CUSTOMIZATION_MANAGEMENT_SIDEBAR_WIDTH_KEY, StorageScope.PROFILE, SIDEBAR_DEFAULT_WIDTH);

		// Sidebar view
		this.splitView.addView({
			onDidChange: Event.None,
			element: this.sidebarContainer,
			minimumSize: SIDEBAR_MIN_WIDTH,
			maximumSize: SIDEBAR_MAX_WIDTH,
			layout: (width, _, height) => {
				this.sidebarContainer.style.width = `${width}px`;
				if (height !== undefined) {
					this.layoutSidebar(width, height);
				}
			},
		}, savedWidth, undefined, true);

		// Content view
		this.splitView.addView({
			onDidChange: Event.None,
			element: this.contentContainer,
			minimumSize: CONTENT_MIN_WIDTH,
			maximumSize: Number.POSITIVE_INFINITY,
			layout: (width, _, height) => {
				this.contentContainer.style.width = `${width}px`;
				if (height !== undefined) {
					if (this.promptsContentContainer?.style.display !== 'none') {
						this.listWidget.layout(height - 8, width - 16);
					}
					if (this.mcpContentContainer?.style.display !== 'none') {
						this.mcpListWidget?.layout(height - 8, width - 16);
					}
					if (this.pluginContentContainer?.style.display !== 'none') {
						if (this.pluginMarketplacesVisible) {
							this.pluginMarketplacesWidget?.layout(height - 8, width - 16);
						} else {
							this.pluginListWidget?.layout(height - 8, width - 16);
						}
					}
					if (this.toolsContentContainer?.style.display !== 'none') {
						this.toolsListWidget?.layout(height - 8, width - 16);
					}
					const modelsFooterHeight = this.modelsFooterElement?.offsetHeight || 80;
					this.modelsWidget?.layout(height - 8 - modelsFooterHeight, width);
					if (this.viewMode === 'editor' && this.embeddedEditor && this.embeddedEditorContainer) {
						// Use the actual rendered size of the embedded editor container so
						// the Monaco editor (and its scrollbars) stay within the rounded
						// panel chrome regardless of header/margin changes. Guard against
						// the container being hidden (clientHeight === 0); re-layout once
						// it becomes visible to avoid a zero-height editor.
						const { clientWidth, clientHeight } = this.embeddedEditorContainer;
						if (clientWidth > 0 && clientHeight > 0) {
							this.embeddedEditor.layout({ width: clientWidth, height: clientHeight });
						} else if (this.dimension) {
							DOM.getWindow(this.embeddedEditorContainer).requestAnimationFrame(() => {
								if (this.embeddedEditor && this.embeddedEditorContainer) {
									const { clientWidth: w, clientHeight: h } = this.embeddedEditorContainer;
									if (w > 0 && h > 0) {
										this.embeddedEditor.layout({ width: w, height: h });
									}
								}
							});
						}
					}
					// The MCP detail editor uses automatic layout; plugin details flow with
					// their container, so neither requires an explicit layout call here.
				}
			},
		}, Sizing.Distribute, undefined, true);

		// Persist sidebar width
		this.editorDisposables.add(this.splitView.onDidSashChange(() => {
			const width = this.splitView.getViewSize(0);
			this.storageService.store(AI_CUSTOMIZATION_MANAGEMENT_SIDEBAR_WIDTH_KEY, width, StorageScope.PROFILE, StorageTarget.USER);
		}));

		// Reset on double-click
		this.editorDisposables.add(this.splitView.onDidSashReset(() => {
			const totalWidth = this.splitView.getViewSize(0) + this.splitView.getViewSize(1);
			this.splitView.resizeView(0, SIDEBAR_DEFAULT_WIDTH);
			this.splitView.resizeView(1, totalWidth - SIDEBAR_DEFAULT_WIDTH);
		}));
	}

	private getActiveHarnessLabel(): string {
		const label = this.harnessService.getActiveDescriptor().label;
		return label || (this.workspaceService.isSessionsWindow ? '' : localize('localHarnessLabel', "Local"));
	}

	private updateTargetLabelPresentation(): void {
		const targetLabels = this.workspaceService.activeTargetLabels?.get();
		const harnessLabel = targetLabels?.harness ?? this.getActiveHarnessLabel();
		const workspaceLabel = targetLabels?.workspace ?? this.workspaceService.activeProjectLabel.get();
		this.welcomePage?.setHarnessLabel(harnessLabel);
		if (this.input instanceof AICustomizationManagementEditorInput) {
			this.input.setTargetLabels(harnessLabel, workspaceLabel, targetLabels?.environment);
		}
	}

	/**
	 * Rebuilds the visible sections list based on the active harness's
	 * `hiddenSections`. If the current selection falls into a hidden
	 * section, the first visible section is selected instead.
	 */
	private rebuildVisibleSections(): void {
		const activeId = this.harnessService.activeHarness.get();

		this.sections.length = 0;
		for (const s of this.allSections) {
			const contribution = aiCustomizationManagementSectionRegistry.get(s.id, activeId);
			if (aiCustomizationManagementSectionRegistry.isVisible(s.id, activeId, this.harnessService, this.configurationService)) {
				s.badge = this.sectionBadges.get(s.id);
				this.sections.push(contribution ? {
					...s,
					label: contribution.label,
					description: contribution.description,
					separatorBefore: contribution.separatorBefore,
				} : s);
			}
		}
		this.updateSidebarMigrationSeparator();

		// Update the list widget if it exists
		if (this.sectionsList) {
			this.sectionsList.splice(0, this.sectionsList.length, this.sections);
			this.layoutSidebar(this.sidebarWidth, this.sidebarHeight);
		}

		// Rebuild welcome cards to reflect new visible sections
		this.welcomePage?.rebuildCards(new Set(this.sections.map(s => s.id)));

		// If the current selection is hidden, fall back to welcome page
		if (this.selectedSection !== undefined && !this.sections.some(s => s.id === this.selectedSection)) {
			this.showWelcomePage();
		} else {
			this.ensureSectionsListReflectsActiveSection();
		}
	}

	private isContributedSectionEnabled(section: AICustomizationManagementSection): boolean {
		return aiCustomizationManagementSectionRegistry.isEnabled(aiCustomizationManagementSectionRegistry.get(section, this.harnessService.activeHarness.get()), this.configurationService);
	}

	private updateContributedSectionEnablement(): void {
		for (const section of this.contributedSectionWidgets.keys()) {
			if (!this.isContributedSectionEnabled(section)) {
				this.disposeContributedSectionWidget(section);
			}
		}
		this.rebuildVisibleSections();
		this.initializeContributedSectionWidgets();
	}

	private createSidebar(): void {
		const sidebarContent = DOM.append(this.sidebarContainer, $('.sidebar-content'));

		this.createSidebarHeader(sidebarContent);

		// Main sections list container (takes remaining space)
		const sectionsListContainer = this.sectionsListContainer = DOM.append(sidebarContent, $('.sidebar-sections-list'));

		this.sectionsList = this.editorDisposables.add(this.instantiationService.createInstance(
			WorkbenchList<ISectionItem>,
			'AICustomizationManagementSections',
			sectionsListContainer,
			new SectionItemDelegate(),
			[new SectionItemRenderer(this.hoverService)],
			{
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				accessibilityProvider: {
					getAriaLabel: (item: ISectionItem) => {
						const label = item.count > 0
							? localize('sectionAriaLabelWithCount', "{0}, {1} items", item.label, item.count)
							: item.label;
						return item.badge ? localize('sectionAriaLabelWithBadge', "{0}, {1}", label, item.badge) : label;
					},
					getWidgetAriaLabel: () => localize('sectionsAriaLabel', "Agent Customization Sections"),
				},
				openOnSingleClick: true,
				identityProvider: {
					getId: (item: ISectionItem) => item.id,
				},
			}
		));

		this.sectionsList.splice(0, this.sectionsList.length, this.sections);
		this.ensureSectionsListReflectsActiveSection();

		this.editorDisposables.add(this.sectionsList.onDidChangeSelection(e => this.onDidChangeSidebarSelection(e)));
		this.registerSidebarKeyboardNavigation();

		// React to harness changes — rebuild visible sections and refresh counts.
		// Also track availableHarnesses to handle agent registration/unregistration.
		this.editorDisposables.add(autorun(reader => {
			this.harnessService.availableHarnesses.read(reader);
			const activeId = this.harnessService.activeHarness.read(reader);
			this.harnessContextKey.set(activeId);
			this.updateHomeButtonHarnessPresentation();
			this.rebuildVisibleSections();
			// Reset counts to zero immediately on harness switch to prevent
			// stale counts from the previous harness flashing before the async
			// count refresh completes. Only reset when the active harness
			// actually changed to avoid flicker on harness registration events.
			if (this._previousActiveHarnessId !== undefined && this._previousActiveHarnessId !== activeId) {
				for (const section of [...this.contributedSectionWidgets.keys()]) {
					this.disposeContributedSectionWidget(section);
				}
				for (const section of this.sections) {
					this.updateSectionCount(section.id, 0);
				}
				this.updateContentVisibility();
				this.initializeContributedSectionWidgets();
			}
			this._previousActiveHarnessId = activeId;
		}));
		this.registerSectionBadges();

		this.editorDisposables.add(this.configurationService.onDidChangeConfiguration(e => {
			if (this.welcomePage?.isMarketplaceConfigurationChange(e)) {
				this.updateHomeButtonHarnessPresentation();
				if (this.marketplaceDetailResource && this.marketplaceDetailOrigin && !this.isMarketplaceSourceEnabled(this.marketplaceDetailResource.sourceId)) {
					this.embeddedPluginDetail?.clearInput();
					this.showGenericMarketplaceDetail(this.marketplaceDetailResource, this.marketplaceDetailOrigin);
				}
			}
			if (this.allSections.some(section => {
				const settings = aiCustomizationManagementSectionRegistry.get(section.id, this.harnessService.activeHarness.get())?.enablementSettings;
				return settings?.some(setting => e.affectsConfiguration(setting));
			})) {
				this.updateContributedSectionEnablement();
			}

			if (e.affectsConfiguration(ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled)) {
				this.onStructuredPreviewSettingChanged();
			}
			// Candidates are only collected for enabled categories, so enabling one must re-scan.
			if (!this.customizationMigrationWritesInProgress && CUSTOMIZATION_MIGRATION_CATEGORIES.some(category =>
				e.affectsConfiguration(category.enablementSetting)
				|| category.configurationSettingIds?.some(settingId => e.affectsConfiguration(settingId))
			)) {
				void this.refreshCustomizationMigrationInfo();
			}
		}));
		this.editorDisposables.add(this.marketplaceInstallService.onDidChange(() => this.ensureMarketplaceDetailInstallState()));

		this.createSidebarMigrationShortcut(sidebarContent);
	}

	private onDidChangeSidebarSelection(e: IListEvent<ISectionItem>): void {
		if (e.elements.length === 0) {
			if (this.selectedSection !== undefined) {
				this.showWelcomePage();
			}
			return;
		}
		const section = e.elements[0].id;
		// Clicking the active section returns to its home. Count updates re-fire the
		// selection without a browser event, so those must not leave a detail view.
		if (e.browserEvent && section === this.selectedSection) {
			this.selectSectionById(section);
		} else {
			this.selectSection(section);
		}
	}

	private isMarketplaceSourceEnabled(sourceId: string): boolean {
		const source = this.marketplaceService.sources.find(candidate => candidate.id === sourceId);
		return !!source && this.configurationService.getValue<boolean>(source.enablementSetting) === true;
	}

	private layoutSidebar(width: number, height: number): void {
		this.sidebarWidth = width;
		this.sidebarHeight = height;
		if (!this.sectionsListContainer) {
			return;
		}

		// Subtract sidebar-content padding (4px each side = 8px), the fixed header,
		// and the optional migration row so the sections list only occupies the
		// space it needs and the migration entry can sit directly beneath it.
		const headerHeight = this.sidebarHeaderContainer?.offsetHeight ?? 0;
		const migrationHeight = this.migrationShortcutContainer?.style.display !== 'none'
			? (this.migrationShortcutContainer?.offsetHeight ?? 0)
			: 0;
		const availableListHeight = Math.max(0, height - 8 - headerHeight - migrationHeight);
		const listHeight = Math.min(availableListHeight, this.sections.reduce((height, section) => height + getSectionItemHeight(section), 0));
		this.sectionsListContainer.style.height = `${listHeight}px`;
		this.sectionsList.layout(listHeight, width);
	}

	private createSidebarHeader(sidebarContent: HTMLElement): void {
		const headerRow = this.sidebarHeaderContainer = DOM.append(sidebarContent, $('.sidebar-header-row'));

		// Home/overview button
		const homeButton = this.homeButton = DOM.append(headerRow, $('button.sidebar-home-button'));
		homeButton.classList.add('sidebar-harness-home-button');
		this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), homeButton, () => this.getHomeButtonTooltip()));
		this.homeButtonLabel = DOM.append(homeButton, $('span.sidebar-home-label'));
		this.editorDisposables.add(DOM.addDisposableListener(homeButton, 'click', () => {
			this.showWelcomePage({ resetFilters: true });
		}));
		this.updateHomeButtonHarnessPresentation();

		this.updateHomeButtonStyle();
	}

	private registerSidebarKeyboardNavigation(): void {
		const homeButton = this.homeButton;
		if (!homeButton) {
			return;
		}
		this.editorDisposables.add(DOM.addDisposableListener(homeButton, DOM.EventType.KEY_DOWN, event => {
			if (event.key !== 'ArrowDown' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || this.sectionsList.length === 0) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			this.sectionsList.setFocus([0]);
			this.sectionsList.domFocus();
		}));
		this.editorDisposables.add(DOM.addDisposableListener(this.sectionsList.getHTMLElement(), DOM.EventType.KEY_DOWN, event => {
			if (event.key !== 'ArrowUp' || event.target !== this.sectionsList.getHTMLElement() || this.sectionsList.getFocus()[0] !== 0) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			homeButton.focus();
		}));
	}

	private updateHomeButtonStyle(): void {
		if (!this.homeButtonLabel || !this.homeButton) {
			return;
		}
		this.homeButtonLabel.style.display = '';
		this.homeButton.style.flex = '1';
	}

	private updateHomeButtonHarnessPresentation(): void {
		this.updateTargetLabelPresentation();

		if (!this.homeButton || !this.homeButtonLabel) {
			return;
		}

		const label = this.welcomePage?.isDiscover
			? localize('homeButtonLabel', "Browse")
			: localize('overviewButtonLabel', "Overview");
		this.homeButton.setAttribute('aria-label', label);
		this.homeButtonLabel.textContent = label;
		this.homeButton.removeAttribute('title');
	}

	private getHomeButtonTooltip(): string {
		return this.welcomePage?.isDiscover
			? localize('discoverButtonTooltip', "Browse available customizations")
			: localize('homeButtonTooltip', "Back to overview");
	}

	private createSidebarMigrationShortcut(sidebarContent: HTMLElement): void {
		const container = this.migrationShortcutContainer = DOM.append(sidebarContent, $('.sidebar-migration-shortcut'));
		container.style.display = 'none';

		DOM.append(container, $('div.sidebar-migration-separator'));
		this.updateSidebarMigrationSeparator();

		const button = this.migrationShortcutButton = DOM.append(container, $('button.sidebar-migration-button')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', localize('customizationMigrationShortcut', "Migrations"));
		this.editorDisposables.add(this.hoverService.setupManagedHover(
			getDefaultHoverDelegate('element'),
			button,
			localize('customizationMigrationShortcutTooltip', "Review customizations that need migration"),
		));

		DOM.append(button, $('span.sidebar-migration-label')).textContent = localize('customizationMigrationShortcutLabel', "Migrations");
		this.migrationShortcutCount = DOM.append(button, $('span.sidebar-migration-count'));
		this.editorDisposables.add(DOM.addDisposableListener(button, 'click', () => {
			this.customizationMigrationTelemetryService.actionClicked('migrationOverviewClicked');
			void this.startCustomizationMigration();
		}));
	}

	private updateSidebarMigrationSeparator(): void {
		this.migrationShortcutContainer?.classList.toggle('show-separator', !this.sections.some(section => section.separatorBefore));
	}

	private createWelcomePage(parent: HTMLElement): void {
		this.welcomePage = this.editorDisposables.add(this.instantiationService.createInstance(
			AICustomizationWelcomePage,
			parent,
			this.workspaceService.welcomePageFeatures,
			{
				selectSection: (section) => this.selectSection(section),
				createCustomization: section => this.createCustomization(section),
				selectSectionWithMarketplace: (section) => this.selectSection(section, { showMarketplace: true }),
				openInstalled: target => void this.revealInstalledCustomization(target),
				openMarketplaceItem: (resource, origin) => {
					this.showMarketplaceDetail(resource, origin);
				},
				marketplaceNavigationChanged: () => this.contentNavigationGeneration++,
				closeEditor: () => {
					if (this.input) {
						this.group.closeEditor(this.input);
					}
				},
				reviewMigrations: () => {
					this.customizationMigrationTelemetryService.actionClicked('migrationOverviewClicked');
					void this.startCustomizationMigration();
				},
				prefillChat: async (query, options) => {
					try {
						if (this.workspaceService.isSessionsWindow) {
							const sessionsViewId = 'workbench.view.sessions.chat';
							if (options?.newChat) {
								await this.commandService.executeCommand('workbench.action.sessions.newChat');
							}
							const view = await this.viewsService.openView(sessionsViewId, true);
							const chatView = view as unknown as { prefillInput?(text: string): void; sendQuery?(text: string): void } | undefined;
							if (options?.isPartialQuery && chatView?.prefillInput) {
								chatView.prefillInput(query);
							} else if (chatView?.sendQuery) {
								chatView.sendQuery(query);
							}
						} else {
							if (options?.newChat) {
								await this.commandService.executeCommand('workbench.action.chat.newChat');
							}
							if (options?.generateCustomizations) {
								await this.instantiationService.invokeFunction(openCustomizationChat, 'init', undefined, query);
							} else {
								await this.commandService.executeCommand('workbench.action.chat.open', { query, isPartialQuery: options?.isPartialQuery ?? false });
							}
						}
					} catch (err) {
						onUnexpectedError(err);
					}
				},
			},
			this.getActiveHarnessLabel(),
		));
		this.welcomePage.rebuildCards(new Set(this.sections.map(s => s.id)));
		this.welcomePage.setMigrationCategories(this.getMigrationCategorySummaries());
		this.updateHomeButtonHarnessPresentation();
	}

	private runMarketplacePrompt(prompt: string): Promise<void> {
		return startCopilotChatWithPrompt(prompt, this.workspaceService.isSessionsWindow, this.commandService, this.chatWidgetService);
	}

	public createCanvas(): Promise<void> {
		return this.runMarketplacePrompt('/create-canvas ');
	}

	private createBackArrowButton(
		onClick?: () => void,
		ariaLabel = localize('backToOverview', "Back to overview"),
		tooltip = localize('backToOverviewTooltip', "Back to overview"),
	): HTMLButtonElement {
		const button = $('button.section-back-arrow-button') as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', ariaLabel);
		this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), button, tooltip));
		const icon = DOM.append(button, $('span.section-back-arrow-icon'));
		icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.arrowLeft));
		icon.setAttribute('aria-hidden', 'true');
		this.editorDisposables.add(DOM.addDisposableListener(button, 'click', () => {
			if (onClick) {
				onClick();
			} else {
				this.showWelcomePage();
			}
		}));
		return button;
	}

	private createCustomizationMigrationContent(contentInner: HTMLElement): void {
		this.migrationContentContainer = DOM.append(contentInner, $('.prompt-migration-content-container'));
		const targetWindow = DOM.getWindow(this.migrationContentContainer);
		this.migrationDashboardContainer = $('.customization-migration-dashboard-container');
		this.migrationDashboardScrollable = this.editorDisposables.add(new DomScrollableElement(this.migrationDashboardContainer, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			useShadows: false,
		}));
		const dashboardScrollableNode = this.migrationDashboardScrollable.getDomNode();
		dashboardScrollableNode.classList.add('customization-migration-dashboard-scrollable');
		this.migrationContentContainer.appendChild(dashboardScrollableNode);
		const migrationDashboardResizeObserver = this.editorDisposables.add(new DOM.DisposableResizeObserver(
			'AICustomizationManagementEditor.customizationMigrationDashboard',
			() => this.layoutMigrationDashboard(),
			targetWindow,
		));
		this.editorDisposables.add(migrationDashboardResizeObserver.observe(dashboardScrollableNode));
		this.editorDisposables.add(migrationDashboardResizeObserver.observe(this.migrationDashboardContainer));
		this.migrationDashboard = this.editorDisposables.add(this.instantiationService.createInstance(
			CustomizationMigrationDashboard,
			this.migrationDashboardContainer,
			{
				onDidChangeContent: () => this.migrationDashboardScrollable?.scanDomNode(),
				actionClicked: (action, categoryId) => this.customizationMigrationTelemetryService.actionClicked(
					action,
					categoryId ? getCustomizationMigrationCategory(categoryId).migrationType : undefined,
				),
				configureLocations: (id, storage) => {
					void this.configureCustomizationMigrationLocations(id, storage)
						.finally(() => this.migrationDashboard?.focusDestination(storage));
				},
				migrateWithAgent: () => {
					void this.startCustomizationMigrationWithAgent();
				},
				migrateCategory: (id, storage) => {
					const category = getCustomizationMigrationCategory(id);
					const candidates = this.getMigrationCandidates(category, storage)
						.filter(candidate => this.isCustomizationSelectedForMigration(candidate));
					this.customizationMigrationTelemetryService.migrationClicked(category.migrationType, candidates.length, this.migrationFlowId);
					void this.migrateSelectedCustomizations(category, candidates);
				},
				setItemSelected: (item, selected) => this.setMigrationDashboardItemSelected(item, selected),
				showItemActions: (item, storage, anchor) => this.showMigrationItemActions(item, storage, anchor),
				ignoreCategory: (id, storage) => void this.ignoreMigrationCategory(id, storage),
				restoreIgnoredCategories: () => void this.restoreIgnoredMigrationCategories(),
				restoreAgentMigration: recovery => void this.restoreAgentMigration(recovery).catch(error => {
					this.notificationService.error(localize('restoreAgentMigrationFailed', "Could not restore the original customization sources: {0}", getErrorMessage(error)));
				}),
				deleteAgentMigrationRecovery: recovery => void this.deleteAgentMigrationRecovery(recovery).catch(error => {
					this.notificationService.error(localize('deleteAgentMigrationRecoveryFailed', "Could not delete the agent migration backup: {0}", getErrorMessage(error)));
				}),
				retryCategory: () => void this.refreshCustomizationMigrationInfo(),
				openCustomization: (item, storage) => {
					void this.openMigrationCustomization(item, storage);
				},
				openGuidanceSource: item => {
					void this.openMigrationGuidanceSource(item);
				},
			},
		));
		this.renderCustomizationMigrationDashboardState();
	}

	private createContent(): void {
		const contentInner = this.contentInner = DOM.append(this.contentContainer, $('.content-inner'));

		// Welcome page (shown when no section is selected)
		this.createWelcomePage(contentInner);
		this.createMarketplaceDetail(contentInner);
		this.editorDisposables.add(Event.any(
			this.promptsService.onDidChangeCustomAgents,
			this.customizationMigrationService.onDidChangeCustomizations,
		)(() => this.refreshCustomizationMigrationInfoFromPromptChange()));
		this.editorDisposables.add(this.agentHostCustomizationService.onDidChangeCustomizations(() => this.refreshCustomizationMigrationInfoFromMcpChange()));
		this.editorDisposables.add(Event.any(this.mcpWorkbenchService.onChange, this.mcpWorkbenchService.onReset)(() => this.refreshCustomizationMigrationInfoFromMcpChange()));
		this.editorDisposables.add(autorun(reader => {
			for (const server of this.mcpService.servers.read(reader)) {
				server.enablement.read(reader);
				server.readDefinitions().read(reader);
			}
			this.refreshCustomizationMigrationInfoFromMcpChange();
		}));
		this.registerCustomizationMigrationSessionRefresh();
		this.registerCustomizationMigrationSecretRefresh();

		// Container for prompts-based content (Agents, Skills, Instructions, Prompts)
		this.promptsContentContainer = DOM.append(contentInner, $('.prompts-content-container'));
		this.listWidget = this.editorDisposables.add(this.instantiationService.createInstance(AICustomizationListWidget));
		this.promptsContentContainer.appendChild(this.listWidget.element);
		this.createCustomizationMigrationContent(contentInner);

		// Handle item selection
		this.editorDisposables.add(this.listWidget.onDidSelectItem(item => {
			this.telemetryService.publicLog2<CustomizationEditorItemSelectedEvent, CustomizationEditorItemSelectedClassification>('chatCustomizationEditor.itemSelected', {
				section: this.selectedSection ?? 'welcome',
				promptType: item.promptType,
				storage: item.source ?? 'external',
			});
			void this.openCustomizationItem(item);
		}));

		// Handle create actions - AI-guided creation
		this.editorDisposables.add(this.listWidget.onDidRequestCreate(({ type, workspaceFolder }) => {
			this.createNewItemWithAI(type, workspaceFolder);
		}));

		// Handle manual create actions - open editor directly
		this.editorDisposables.add(this.listWidget.onDidRequestCreateManual(({ type, target, rootFileName, workspaceFolder }) => {
			this.createNewItemManual(type, target, rootFileName, workspaceFolder);
		}));
		this.editorDisposables.add(this.listWidget.onDidRequestBrowse(() => {
			this.selectSection(AICustomizationManagementSection.Skills, { showMarketplace: true });
		}));
		this.editorDisposables.add(this.listWidget.onDidRequestShowPlugin(({ plugin, name }) => {
			void this.showPluginDetail(plugin?.uri, name);
		}));

		// Container for Models content (only in sessions)
		const hasSections = new Set(this.workspaceService.managementSections);
		if (hasSections.has(AICustomizationManagementSection.Models)) {
			this.modelsContentContainer = DOM.append(contentInner, $('.models-content-container'));
			const modelsBackBar = DOM.append(this.modelsContentContainer, $('.section-back-bar'));
			modelsBackBar.appendChild(this.createBackArrowButton());
			this.modelsWidget = this.editorDisposables.add(this.instantiationService.createInstance(ChatModelsWidget));
			this.modelsContentContainer.appendChild(this.modelsWidget.element);

			this.modelsFooterElement = DOM.append(this.modelsContentContainer, $('.section-footer'));
			const modelsDescription = DOM.append(this.modelsFooterElement, $('p.section-footer-description'));
			modelsDescription.textContent = localize('modelsDescription', "Browse and manage language models from different providers. Select models for use in chat, code completion, and other AI features.");
			const modelsLink = DOM.append(this.modelsFooterElement, $('a.section-footer-link')) as HTMLAnchorElement;
			modelsLink.textContent = localize('learnMoreModels', "Learn more about language models");
			modelsLink.href = 'https://code.visualstudio.com/docs/agent-customization/language-models?referrer=in-product';
			this.editorDisposables.add(DOM.addDisposableListener(modelsLink, 'click', (e) => {
				e.preventDefault();
				this.openerService.open(URI.parse(modelsLink.href));
			}));
		}

		// Container for MCP content
		if (hasSections.has(AICustomizationManagementSection.McpServers)) {
			this.mcpContentContainer = DOM.append(contentInner, $('.mcp-content-container'));
			this.mcpListWidget = this.editorDisposables.add(this.instantiationService.createInstance(McpListWidget));
			this.mcpListWidget.setMcpServerMigrationCandidates(this.getMcpServerMigrationCandidates());
			this.mcpListWidget.setShowSkillBundle(bundleId => void this.showMcpServerSkills(bundleId));
			this.mcpListWidget.setCloseCustomizationEditor(async () => {
				if (this.input) {
					await this.group.closeEditor(this.input);
				}
			});
			this.mcpContentContainer.appendChild(this.mcpListWidget.element);

			// Embedded MCP server detail view
			this.mcpDetailContainer = DOM.append(contentInner, $('.mcp-detail-container'));

			this.editorDisposables.add(this.mcpListWidget.onDidSelectServer(server => {
				this.showEmbeddedMcpDetail(server);
			}));

			this.editorDisposables.add(this.mcpListWidget.onDidUpdateServerDetail(() => this.refreshEmbeddedMcpDetail()));

			this.editorDisposables.add(this.mcpListWidget.onDidRequestShowPlugin(({ uri, name }) => {
				void this.showPluginDetail(uri, name);
			}));

			this.connectorDetailContainer = DOM.append(contentInner, $('.connector-detail-container'));
			this.createEmbeddedConnectorDetail();
			this.editorDisposables.add(this.mcpListWidget.onDidSelectConnector(connector => {
				this.showEmbeddedConnectorDetail(connector);
			}));

			this.editorDisposables.add(this.mcpListWidget.onDidRequestOpenMigrations(() => {
				void this.startCustomizationMigration(CustomizationMigrationCategoryId.McpServers);
			}));
			this.editorDisposables.add(this.mcpListWidget.onDidRequestBrowse(() => {
				this.selectSection(AICustomizationManagementSection.McpServers, { showMarketplace: true });
			}));
		}

		// Container for Plugins content
		if (hasSections.has(AICustomizationManagementSection.Plugins)) {
			this.pluginContentContainer = DOM.append(contentInner, $('.plugin-content-container'));
			this.pluginListWidget = this.editorDisposables.add(this.instantiationService.createInstance(PluginListWidget, undefined));
			this.pluginContentContainer.appendChild(this.pluginListWidget.element);
			this.pluginMarketplacesWidget = this.editorDisposables.add(this.instantiationService.createInstance(PluginMarketplacesWidget, () => {
				this.selectSectionById(AICustomizationManagementSection.Plugins);
				this.pluginListWidget?.focusManageMarketplaces();
			}));
			this.pluginContentContainer.appendChild(this.pluginMarketplacesWidget.element);
			this.pluginMarketplacesWidget.element.style.display = 'none';

			// Embedded plugin detail view
			this.pluginDetailContainer = DOM.append(contentInner, $('.plugin-detail-container'));
			this.createEmbeddedPluginDetail();

			this.editorDisposables.add(this.pluginListWidget.onDidSelectPlugin(item => {
				this.showEmbeddedPluginDetail(item);
			}));
			this.editorDisposables.add(this.pluginListWidget.onDidRequestBrowse(() => {
				this.selectSection(AICustomizationManagementSection.Plugins, { showMarketplace: true });
			}));
		}

		// Container for Tools content.
		if (hasSections.has(AICustomizationManagementSection.Tools)) {
			this.toolsContentContainer = DOM.append(contentInner, $('.tools-content-container'));
			// Tools customizations only target the agent host (Copilot CLI), in both windows.
			this.toolsListWidget = this.editorDisposables.add(this.instantiationService.createInstance(ToolsListWidget, AGENT_HOST_COPILOT_CLI_SESSION_TYPE));
			this.toolsListWidget.setCloseCustomizationEditor(() => this.closeCustomizationEditor());
			this.toolsContentContainer.appendChild(this.toolsListWidget.element);

			this.editorDisposables.add(this.toolsListWidget.onDidSelectServer(server => {
				this.showEmbeddedMcpDetail(server);
			}));
			this.editorDisposables.add(this.toolsListWidget.onDidRequestShowPlugin(({ uri, name }) => {
				void this.showPluginDetail(uri, name);
			}));
		}

		for (const section of this.workspaceService.managementSections) {
			if (!aiCustomizationManagementSectionRegistry.has(section)) {
				continue;
			}
			const container = DOM.append(contentInner, $('.contributed-section-container.tools-content-container'));
			this.contributedSectionContainers.set(section, container);
		}

		// Embedded editor container
		this.editorContentContainer = DOM.append(contentInner, $('.editor-content-container'));
		this.createEmbeddedEditor();

		// Set initial visibility based on selected section
		this.updateContentVisibility();

		// Wire up section count updates — active prompts section gets its count
		// from the list widget; all prompts sections are also refreshed from
		// the prompts service on every change event for consistency.
		this.editorDisposables.add(this.listWidget.onDidChangeItemCount(count => {
			if (this.isPromptsSection(this.selectedSection)) {
				this.updateSectionCount(this.selectedSection, count);
			}
		}));
		if (this.mcpListWidget) {
			this.editorDisposables.add(this.mcpListWidget.onDidChangeItemCount(count => {
				this.updateSectionCount(AICustomizationManagementSection.McpServers, count);
			}));
			this.mcpListWidget.fireItemCount();
		}
		if (this.pluginListWidget) {
			const pluginCount = this.itemsModel.getPluginCount();
			this.editorDisposables.add(autorun(reader => {
				this.updateSectionCount(AICustomizationManagementSection.Plugins, pluginCount.read(reader));
			}));
		}
		if (this.modelsWidget) {
			this.editorDisposables.add(this.modelsWidget.onDidChangeItemCount(count => {
				this.updateSectionCount(AICustomizationManagementSection.Models, count);
			}));
			this.modelsWidget.fireItemCount();
		}
		if (this.toolsListWidget) {
			this.editorDisposables.add(this.toolsListWidget.onDidChangeItemCount(count => {
				this.updateSectionCount(AICustomizationManagementSection.Tools, count);
			}));
			this.toolsListWidget.fireItemCount();
		}

		// Per-prompts-section autoruns: drive sidebar counts from the items model,
		// the same source the editor list widget renders from.
		for (const section of ITEMS_MODEL_SECTIONS) {
			const observable = this.itemsModel.getCount(section);
			this.editorDisposables.add(autorun(reader => {
				this.updateSectionCount(section, observable.read(reader));
			}));
		}
		this.initializeContributedSectionWidgets();

		// Load items for the initial section
		if (this.isPromptsSection(this.selectedSection)) {
			void this.listWidget.setSection(this.selectedSection);
		}

		void this.refreshCustomizationMigrationInfo();
	}

	private registerCustomizationMigrationSessionRefresh(): void {
		this.editorDisposables.add(autorun(reader => {
			this.harnessService.activeSessionResource.read(reader);
			this.workspaceService.activeProjectRoot.read(reader);
			void this.refreshCustomizationMigrationInfo();
		}));
	}

	/** Whether a stored OAuth client secret blocks an MCP server's migration, so refresh when one is set or deleted. */
	private registerCustomizationMigrationSecretRefresh(): void {
		this.editorDisposables.add(this.secretStorageService.onDidChangeSecret(key => {
			if (isMcpOAuthClientSecretStorageKey(key)) {
				this.refreshCustomizationMigrationInfoFromMcpChange();
			}
		}));
	}

	private refreshCustomizationMigrationInfoFromPromptChange(): void {
		if (!this.customizationMigrationWritesInProgress) {
			void this.refreshCustomizationMigrationInfo();
		}
	}

	private refreshCustomizationMigrationInfoFromMcpChange(): void {
		if (!this.customizationMigrationWritesInProgress) {
			void this.refreshCustomizationMigrationInfo();
		}
	}

	private async refreshCustomizationMigrationInfo(): Promise<void> {
		if (this.customizationMigrationRequest.isDisposed) {
			return;
		}
		const refreshSequence = ++this.customizationMigrationRefreshSequence;
		this.customizationMigrationRequest.clear();
		try {
			await this.customizationMigrationRefreshDelayer.trigger(() =>
				this.computeCustomizationMigrationInfo(refreshSequence, cancelOnDispose(this.customizationMigrationRequest)));
		} catch (error) {
			if (!isCancellationError(error)) {
				onUnexpectedError(error);
			}
		} finally {
			if (refreshSequence === this.customizationMigrationRefreshSequence) {
				this.customizationMigrationRequest.clear();
			}
		}
	}

	private cancelCustomizationMigrationRefresh(): void {
		this.customizationMigrationRefreshSequence++;
		this.customizationMigrationRefreshDelayer.cancel();
		this.customizationMigrationRequest.clear();
		this.customizationMigrationLoading = false;
	}

	private async computeCustomizationMigrationInfo(refreshSequence: number, token: CancellationToken): Promise<void> {
		const activeHarnessId = this.harnessService.activeHarness.get();
		const activeSessionResource = this.harnessService.activeSessionResource.get();
		const projectRoot = this.workspaceService.activeProjectRoot.get();
		const contextKey = `${activeHarnessId}\n${activeSessionResource.toString()}\n${projectRoot ? getComparisonKey(projectRoot) : ''}`;
		const contextChanged = contextKey !== this.migrationContextKey;
		if (contextChanged) {
			this.migrationContextKey = contextKey;
			this.selectedCustomizationMigrationItems.clear();
			this.selectedMcpServerMigrationItems.clear();
			this.knownMcpServerMigrationItems.clear();
			this.selectedPluginMarketplaceMigrationItems.clear();
			this.knownPluginMarketplaceMigrationItems.clear();
			this.recentlyMigratedCustomizationItems.clear();
			this.selectedCustomizationMigrationTargets.clear();
			this.explicitlySelectedCustomizationMigrationTargets.clear();
			this.customizationsByMigrationCategory.clear();
			this.guidanceMigrations = [];
			this.pluginMarketplaceMigrationDiscoveryError = undefined;
			this.mcpServerMigrationExclusions = [];
			this.customizationMigrationTargetFoldersByType.clear();
			this.customizationMigrationResultsSettled = false;
		}
		const showLoadingState = !this.customizationMigrationResultsSettled
			|| this.customizationMigrationLoadError !== undefined;
		this.customizationMigrationLoading = showLoadingState;
		this.customizationMigrationLoadError = undefined;
		if (showLoadingState) {
			this.renderCustomizationMigrationDashboardState();
		}

		if (!isAgentHostTarget(activeHarnessId)) {
			this.guidanceMigrations = [];
			await this.refreshAgentMigrationRecoveries();
			this.customizationMigrationLoading = false;
			this.setCustomizationsToMigrate(new Map(), new Map(), []);
			return;
		}

		try {
			await this.refreshAgentMigrationRecoveries();
			const enabledCategories = this.getEnabledMigrationCategories();
			if (enabledCategories.length === 0) {
				this.guidanceMigrations = [];
				this.customizationMigrationLoading = false;
				this.setCustomizationsToMigrate(new Map(), new Map(), []);
				return;
			}

			const [migrationsByCategory, guidanceMigrations] = await Promise.all([
				Promise.all(enabledCategories.map(async category => {
					let migration: Exclude<CustomizationMigration, GuidanceCustomizationMigration>;
					switch (category.migrationType) {
						case CustomizationMigrationType.McpServers:
							migration = await this.customizationMigrationService.computeMigration(activeSessionResource, CustomizationMigrationType.McpServers, token);
							break;
						case CustomizationMigrationType.PluginMarketplaces:
							migration = await this.customizationMigrationService.computeMigration(activeSessionResource, CustomizationMigrationType.PluginMarketplaces, token);
							break;
						default:
							migration = await this.customizationMigrationService.computeMigration(activeSessionResource, category.migrationType, token);
							break;
					}
					return [category.id, migration] as const;
				})),
				Promise.all(customizationMigrationGuidance.map(category =>
					this.customizationMigrationService.computeMigration(activeSessionResource, category.migrationType, token))),
			]);
			if (token.isCancellationRequested || refreshSequence !== this.customizationMigrationRefreshSequence || activeHarnessId !== this.harnessService.activeHarness.get() || !isEqual(activeSessionResource, this.harnessService.activeSessionResource.get())) {
				return;
			}

			const candidatesByCategory = new Map<CustomizationMigrationCategoryId, readonly CustomizationMigrationCandidate[]>(
				migrationsByCategory.map(([categoryId, migration]) => [categoryId, migration.candidates]),
			);
			const mcpServerMigrationExclusions = migrationsByCategory
				.flatMap(([, migration]) => migration.type === CustomizationMigrationType.McpServers ? migration.exclusions : []);
			const pluginMarketplaceMigrationDiscoveryError = migrationsByCategory
				.find(([, migration]) => migration.type === CustomizationMigrationType.PluginMarketplaces)?.[1];
			const provider = this.harnessService.findHarnessById(activeHarnessId)?.itemProvider;
			const targetTypes = new Set([...candidatesByCategory.values()].flat()
				.filter(isFileCustomizationMigrationCandidate)
				.map(getCustomizationMigrationTargetType));
			const targetFolderEntries = await Promise.all([...targetTypes].map(async targetType => {
				const folders = await provider?.provideSourceFolders?.(activeSessionResource, targetType, token);
				return [targetType, folders ?? []] as const;
			}));
			if (token.isCancellationRequested || refreshSequence !== this.customizationMigrationRefreshSequence || activeHarnessId !== this.harnessService.activeHarness.get() || !isEqual(activeSessionResource, this.harnessService.activeSessionResource.get())) {
				return;
			}
			const targetFoldersByType = new Map<PromptsType, readonly ICustomizationSourceFolder[]>(targetFolderEntries);
			this.customizationMigrationLoading = false;
			this.guidanceMigrations = guidanceMigrations;
			this.setCustomizationsToMigrate(
				candidatesByCategory,
				targetFoldersByType,
				mcpServerMigrationExclusions,
				pluginMarketplaceMigrationDiscoveryError?.type === CustomizationMigrationType.PluginMarketplaces
					? pluginMarketplaceMigrationDiscoveryError.discoveryError
					: undefined,
			);
		} catch (error) {
			if (isCancellationError(error)) {
				return;
			}
			if (!token.isCancellationRequested && refreshSequence === this.customizationMigrationRefreshSequence) {
				this.customizationMigrationLoading = false;
				this.customizationMigrationLoadError = getErrorMessage(error);
				this.renderCustomizationMigrationDashboardState();
			}
			onUnexpectedError(error);
		}
	}

	private setCustomizationsToMigrate(
		candidatesByCategory: Map<CustomizationMigrationCategoryId, readonly CustomizationMigrationCandidate[]>,
		targetFoldersByType: Map<PromptsType, readonly ICustomizationSourceFolder[]>,
		mcpServerMigrationExclusions: readonly IMcpServerCustomizationMigrationExclusion[] = this.mcpServerMigrationExclusions,
		pluginMarketplaceMigrationDiscoveryError: Error | undefined = this.pluginMarketplaceMigrationDiscoveryError,
	): void {
		const discoveredCandidateKeys = new Set([...candidatesByCategory.values()].flat().map(candidate => this.getCustomizationMigrationCandidateKey(candidate)));
		for (const key of this.recentlyMigratedCustomizationItems) {
			if (!discoveredCandidateKeys.has(key)) {
				this.recentlyMigratedCustomizationItems.delete(key);
			}
		}
		candidatesByCategory = new Map([...candidatesByCategory].map(([categoryId, candidates]) => [
			categoryId,
			candidates.filter(candidate => !this.recentlyMigratedCustomizationItems.has(this.getCustomizationMigrationCandidateKey(candidate))),
		]));
		const previousFileItems = this.createCustomizationMigrationItemMap(this.getAllMigrationCandidates().filter(isFileCustomizationMigrationCandidate));
		const selectedItems = new ResourceMap<Set<PromptsStorage>>();
		for (const customization of [...candidatesByCategory.values()].flat()) {
			if (isMcpServerCustomizationMigrationCandidate(customization)) {
				const key = getMcpServerCustomizationMigrationCandidateKey(customization);
				if (!this.knownMcpServerMigrationItems.has(key)) {
					this.knownMcpServerMigrationItems.add(key);
					this.selectedMcpServerMigrationItems.add(key);
				}
			} else if (isPluginMarketplaceCustomizationMigrationCandidate(customization)) {
				if (!this.knownPluginMarketplaceMigrationItems.has(customization.canonicalId)) {
					this.knownPluginMarketplaceMigrationItems.add(customization.canonicalId);
					this.selectedPluginMarketplaceMigrationItems.add(customization.canonicalId);
				}
			} else if (!this.hasCustomizationMigrationItem(previousFileItems, customization) || this.isCustomizationSelectedForMigration(customization)) {
				this.addCustomizationMigrationItem(selectedItems, customization);
			}
		}
		this.selectedCustomizationMigrationItems = selectedItems;
		this.customizationsByMigrationCategory = candidatesByCategory;
		this.mcpServerMigrationExclusions = mcpServerMigrationExclusions;
		this.pluginMarketplaceMigrationDiscoveryError = pluginMarketplaceMigrationDiscoveryError;
		this.customizationMigrationTargetFoldersByType = targetFoldersByType;
		this.mcpListWidget?.setMcpServerMigrationCandidates(this.getMcpServerMigrationCandidates());
		this.refreshMcpDetailMigrationState();
		this.updateHookMigrationNotice();
		this.customizationMigrationResultsSettled = true;
		this.reconcileCustomizationMigrationTargets();
		this.refreshCustomizationMigrationUi();
	}

	private reconcileCustomizationMigrationTargets(): void {
		const requiredTargets = new Map<string, { readonly type: PromptsType; readonly storage: PromptsStorage }>();
		for (const customization of this.getAllMigrationCandidates()) {
			if (!isFileCustomizationMigrationCandidate(customization)) {
				continue;
			}
			const type = getCustomizationMigrationTargetType(customization);
			const key = this.getCustomizationMigrationTargetKey(type, customization.storage);
			requiredTargets.set(key, { type, storage: customization.storage });
		}

		for (const key of this.selectedCustomizationMigrationTargets.keys()) {
			if (!requiredTargets.has(key)) {
				this.selectedCustomizationMigrationTargets.delete(key);
				this.explicitlySelectedCustomizationMigrationTargets.delete(key);
			}
		}
		for (const [key, target] of requiredTargets) {
			if (this.selectedCustomizationMigrationTargets.has(key) && this.explicitlySelectedCustomizationMigrationTargets.has(key)) {
				continue;
			}
			const folder = this.getCustomizationMigrationFolders(target.type, target.storage)[0];
			if (folder) {
				this.selectedCustomizationMigrationTargets.set(key, folder);
			} else {
				this.selectedCustomizationMigrationTargets.delete(key);
			}
		}
	}

	private getCustomizationMigrationTargetKey(type: PromptsType, storage: PromptsStorage): string {
		return `${type}:${storage}`;
	}

	private createCustomizationMigrationItemMap(customizations: readonly Pick<MigratableConfiguration, 'uri' | 'storage'>[]): ResourceMap<Set<PromptsStorage>> {
		const result = new ResourceMap<Set<PromptsStorage>>();
		for (const customization of customizations) {
			this.addCustomizationMigrationItem(result, customization);
		}
		return result;
	}

	private hasCustomizationMigrationItem(items: ResourceMap<Set<PromptsStorage>>, customization: Pick<MigratableConfiguration, 'uri' | 'storage'>): boolean {
		return items.get(customization.uri)?.has(customization.storage) === true;
	}

	private addCustomizationMigrationItem(items: ResourceMap<Set<PromptsStorage>>, customization: Pick<MigratableConfiguration, 'uri' | 'storage'>): void {
		const storages = items.get(customization.uri) ?? new Set<PromptsStorage>();
		storages.add(customization.storage);
		items.set(customization.uri, storages);
	}

	private isCustomizationSelectedForMigration(customization: CustomizationMigrationCandidate): boolean {
		if (isMcpServerCustomizationMigrationCandidate(customization)) {
			return this.selectedMcpServerMigrationItems.has(getMcpServerCustomizationMigrationCandidateKey(customization));
		}
		if (isPluginMarketplaceCustomizationMigrationCandidate(customization)) {
			return this.selectedPluginMarketplaceMigrationItems.has(customization.canonicalId);
		}
		return this.hasCustomizationMigrationItem(this.selectedCustomizationMigrationItems, customization);
	}

	private setCustomizationSelectedForMigration(customization: CustomizationMigrationCandidate, selected: boolean): void {
		if (isMcpServerCustomizationMigrationCandidate(customization)) {
			const key = getMcpServerCustomizationMigrationCandidateKey(customization);
			if (selected) {
				this.selectedMcpServerMigrationItems.add(key);
			} else {
				this.selectedMcpServerMigrationItems.delete(key);
			}
			return;
		}
		if (isPluginMarketplaceCustomizationMigrationCandidate(customization)) {
			if (selected) {
				this.selectedPluginMarketplaceMigrationItems.add(customization.canonicalId);
			} else {
				this.selectedPluginMarketplaceMigrationItems.delete(customization.canonicalId);
			}
			return;
		}
		if (selected) {
			this.addCustomizationMigrationItem(this.selectedCustomizationMigrationItems, customization);
			return;
		}
		const storages = this.selectedCustomizationMigrationItems.get(customization.uri);
		storages?.delete(customization.storage);
		if (storages?.size === 0) {
			this.selectedCustomizationMigrationItems.delete(customization.uri);
		}
	}

	private getCustomizationMigrationCandidateKey(customization: CustomizationMigrationCandidate): string {
		if (isMcpServerCustomizationMigrationCandidate(customization)) {
			return `mcp:${getMcpServerCustomizationMigrationCandidateKey(customization)}`;
		}
		if (isPluginMarketplaceCustomizationMigrationCandidate(customization)) {
			return `pluginMarketplace:${customization.canonicalId}`;
		}
		return `file:${customization.storage}:${getComparisonKey(customization.uri)}`;
	}

	private markCustomizationMigrationsCompleted(category: ICustomizationMigrationCategory, candidates: readonly CustomizationMigrationCandidate[]): void {
		const completedKeys = new Set(candidates.map(candidate => this.getCustomizationMigrationCandidateKey(candidate)));
		for (const candidate of candidates) {
			this.recentlyMigratedCustomizationItems.add(this.getCustomizationMigrationCandidateKey(candidate));
			if (isMcpServerCustomizationMigrationCandidate(candidate)) {
				const key = getMcpServerCustomizationMigrationCandidateKey(candidate);
				this.knownMcpServerMigrationItems.delete(key);
				this.selectedMcpServerMigrationItems.delete(key);
			} else if (isPluginMarketplaceCustomizationMigrationCandidate(candidate)) {
				this.knownPluginMarketplaceMigrationItems.delete(candidate.canonicalId);
				this.selectedPluginMarketplaceMigrationItems.delete(candidate.canonicalId);
			} else {
				this.setCustomizationSelectedForMigration(candidate, false);
			}
		}
		const currentCandidates = this.customizationsByMigrationCategory.get(category.id) ?? [];
		this.customizationsByMigrationCategory.set(category.id, currentCandidates.filter(candidate => !completedKeys.has(this.getCustomizationMigrationCandidateKey(candidate))));
		this.refreshCustomizationMigrationUi();
	}

	private getMigrationCandidates(category: ICustomizationMigrationCategory, storage?: PromptsStorage): readonly CustomizationMigrationCandidate[] {
		if (!this.isMigrationCategoryEnabled(category)) {
			return [];
		}
		const candidates = this.customizationsByMigrationCategory.get(category.id) ?? [];
		return storage === undefined ? candidates : candidates.filter(candidate => this.getMigrationCandidateStorage(candidate) === storage);
	}

	private getMigrationCandidateStorage(candidate: CustomizationMigrationCandidate): PromptsStorage {
		return candidate.storage;
	}

	private getMcpMigrationExclusions(storage?: PromptsStorage): readonly IMcpServerCustomizationMigrationExclusion[] {
		return storage === undefined ? this.mcpServerMigrationExclusions : this.mcpServerMigrationExclusions.filter(exclusion => exclusion.storage === storage);
	}

	private getMcpMigrationExclusionReason(exclusion: IMcpServerCustomizationMigrationExclusion): string {
		return getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers).getMcpServerExclusionReason?.(exclusion)
			|| localize('migrationNeedsManualReviewReason', "This server cannot be migrated automatically. Update it by hand in its configuration file.");
	}

	private getAllMigrationCandidates(): readonly CustomizationMigrationCandidate[] {
		return [...this.customizationsByMigrationCategory.values()].flat();
	}

	private async startCustomizationMigrationWithAgent(): Promise<void> {
		const harness = this.harnessService.getActiveDescriptor();
		if (isRemoteAgentHostTarget(harness.id)) {
			return;
		}
		const sessionResource = this.harnessService.activeSessionResource.get();
		const customizations = [...this.customizationsByMigrationCategory].flatMap(([categoryId, candidates]) => {
			const category = getCustomizationMigrationCategory(categoryId).migrationType;
			return candidates
				.filter(candidate => !this.isMigrationCategoryIgnored(categoryId, candidate.storage))
				.filter(candidate => !isPluginMarketplaceCustomizationMigrationCandidate(candidate))
				.map(customization => ({ category, customization }));
		});
		const inventoryCounts = new Map<CustomizationMigrationType, number>();
		for (const [categoryId, candidates] of this.customizationsByMigrationCategory) {
			const count = candidates.filter(candidate =>
				!this.isMigrationCategoryIgnored(categoryId, candidate.storage)
				&& !isPluginMarketplaceCustomizationMigrationCandidate(candidate)
			).length;
			if (count > 0) {
				const category = getCustomizationMigrationCategory(categoryId);
				inventoryCounts.set(category.migrationType, (inventoryCounts.get(category.migrationType) ?? 0) + count);
			}
		}
		const migrationFlowId = generateUuid();
		if (!customizations.length) {
			return;
		}

		try {
			// Hooks are migrated in place, so the agent is given no destination folders for them.
			const targetTypes = new Set(customizations
				.map(({ customization }) => customization)
				.filter(isFileCustomizationMigrationCandidate)
				.map(getCustomizationMigrationTargetType)
				.filter(type => type !== PromptsType.hook));
			const targetFolderEntries = await Promise.all([...targetTypes].map(async type => [
				type,
				await harness.itemProvider?.provideSourceFolders?.(sessionResource, type, CancellationToken.None) ?? [],
			] as const));
			if (!isEqual(sessionResource, this.harnessService.activeSessionResource.get()) || harness.id !== this.harnessService.activeHarness.get()) {
				return;
			}

			const recoveryBundleFolder = URI.joinPath(this.getCustomizationMigrationRecoveryRoot(), migrationFlowId);
			const hookScripts = await this.getHookScriptRecoverySources(customizations.map(({ customization }) => customization));
			const recovery = await prepareCustomizationMigrationRecovery(
				this.fileService,
				recoveryBundleFolder,
				migrationFlowId,
				harness,
				[
					...customizations.map(({ customization }) => isMcpServerCustomizationMigrationCandidate(customization)
						? { uri: customization.sourceUri, storage: customization.storage, type: 'mcpServer' as const }
						: {
							uri: customization.type === PromptsType.skill ? dirname(customization.uri) : customization.uri,
							storage: customization.storage,
							type: customization.type,
						}),
					...[...hookScripts].flatMap(([hookFile, scripts]) => scripts.map(uri => ({ uri, storage: hookFile.storage, type: PromptsType.hook }))),
				],
			);

			const prompt = createCustomizationMigrationAgentPrompt(harness, migrationFlowId, customizations, new Map(targetFolderEntries), new ResourceMap([...hookScripts].map(([hookFile, scripts]) => [hookFile.uri, scripts] as const)));
			if (!await this.closeCustomizationEditor()) {
				return;
			}
			await updateCustomizationMigrationRecovery(this.fileService, recovery.manifestResource, { status: 'running' });
			let migrationSessionResource: URI | undefined;
			const resultRegistration = this.customizationMigrationTelemetryService.prepareAgentMigrationResult(
				migrationFlowId,
				inventoryCounts,
				{
					onDidFinish: async status => {
						await updateCustomizationMigrationRecovery(this.fileService, recovery.manifestResource, { status });
						if (migrationSessionResource) {
							this.agentHostActiveClientService.clearSessionTools(migrationSessionResource);
						}
					},
				},
			);
			try {
				migrationSessionResource = await this.commandService.executeCommand<URI | undefined>(`workbench.action.chat.openNewSessionSidebar.${harness.id}`, {
					prompt,
					sessionToolIds: [CustomizationMigrationResultToolId],
				});
			} catch (error) {
				resultRegistration.dispose();
				await updateCustomizationMigrationRecovery(this.fileService, recovery.manifestResource, { status: 'unknown' });
				throw error;
			}
			if (migrationSessionResource) {
				await updateCustomizationMigrationRecovery(this.fileService, recovery.manifestResource, {
					sessionResource: migrationSessionResource,
				});
				this.customizationMigrationTelemetryService.bindAgentMigrationSession(migrationFlowId, migrationSessionResource);
			} else {
				resultRegistration.dispose();
				await updateCustomizationMigrationRecovery(this.fileService, recovery.manifestResource, { status: 'unknown' });
			}
		} catch (error) {
			onUnexpectedError(error);
			this.notificationService.error(localize('startAgentMigrationFailed', "Could not start the agent-guided customization migration."));
		}
	}

	/**
	 * Hook migrations rewrite the scripts a hook runs as well as its hook file, so the scripts
	 * named in each hook's commands are backed up too. Returns the scripts backed up for each hook
	 * file; the agent may edit only those in place.
	 */
	private async getHookScriptRecoverySources(customizations: readonly CustomizationMigrationCandidate[]): Promise<Map<MigratableConfiguration, readonly URI[]>> {
		const hookFiles = customizations.filter(isFileCustomizationMigrationCandidate).filter(customization => customization.type === PromptsType.hook);
		if (hookFiles.length === 0) {
			return new Map();
		}
		const userHomeUri = await this.pathService.userHome();
		const userHome = userHomeUri.scheme === Schemas.file ? userHomeUri.fsPath : userHomeUri.path;
		const activeRoot = this.workspaceService.activeProjectRoot.get();
		return new Map(await Promise.all(hookFiles.map(async hookFile => {
			// Like hook discovery, resolve commands against the workspace folder that contains the hook file.
			const workspaceRoot = this.workspaceContextService.getWorkspaceFolder(hookFile.uri)?.uri ?? activeRoot;
			const scripts = (await resolveHookCommandFiles(hookFile.uri, workspaceRoot, userHome, this.fileService))
				.filter(uri => !hookFiles.some(other => isEqual(other.uri, uri)));
			return [hookFile, scripts] as const;
		})));
	}

	private async closeCustomizationEditor(): Promise<boolean> {
		const modalEditorPart = this.editorGroupsService.activeModalEditorPart;
		if (modalEditorPart?.groups.some(group => group.id === this.group.id)) {
			return modalEditorPart.close();
		}
		return this.input ? this.group.closeEditor(this.input) : true;
	}

	private getMigrationCategorySummaries(): readonly ICustomizationMigrationCategorySummary[] {
		const harnessLabel = this.getActiveHarnessLabel();
		const summaries: ICustomizationMigrationCategorySummary[] = [];
		for (const id of homepageMigrationCategories) {
			const category = getCustomizationMigrationCategory(id);
			const candidates = this.getMigrationCandidates(category)
				.filter(candidate => !this.isMigrationCategoryIgnored(id, candidate.storage));
			if (candidates.length === 0) {
				continue;
			}
			summaries.push({
				id: category.id,
				label: category.cardLabel,
				description: category.getCardDescription(candidates, harnessLabel),
				actionLabel: category.cardActionLabel,
				actionAriaLabel: category.cardActionAriaLabel,
				count: candidates.length,
			});
		}
		for (const category of this.getAllGuidanceMigrationCategories()) {
			summaries.push({
				id: category.id,
				label: category.label,
				description: category.description,
				actionLabel: localize('migrationLearnMore', "Learn More"),
				actionAriaLabel: localize('migrationReviewGuidance', "Review migration guidance for {0}", category.label),
				count: category.count,
			});
		}
		return summaries;
	}

	private refreshCustomizationMigrationUi(): void {
		this.welcomePage?.setMigrationCategories(this.getMigrationCategorySummaries());
		this.updateSidebarMigrationShortcut();
		this.renderCustomizationMigrationDashboardState();
	}

	private updateSidebarMigrationShortcut(): void {
		if (!this.migrationShortcutContainer || !this.migrationShortcutButton || !this.migrationShortcutCount) {
			return;
		}

		const candidates = homepageMigrationCategories.flatMap(id => this.getMigrationCandidates(getCustomizationMigrationCategory(id))
			.filter(candidate => !this.isMigrationCategoryIgnored(id, candidate.storage)));
		const count = candidates.length + this.getAllGuidanceMigrationCategories().reduce((count, category) => count + category.count, 0);
		const hasPendingMigrations = this.pluginMarketplaceMigrationDiscoveryError !== undefined
			|| count > 0;
		const enabled = isAgentHostTarget(this.harnessService.activeHarness.get())
			&& homepageMigrationCategories.some(id => this.isMigrationCategoryEnabled(getCustomizationMigrationCategory(id)))
			&& hasPendingMigrations;
		this.migrationShortcutContainer.style.display = enabled ? '' : 'none';
		this.migrationShortcutCount.textContent = count > 0 ? String(count) : '';
		this.migrationShortcutButton.setAttribute(
			'aria-label',
			count === 1
				? localize('customizationMigrationShortcutAriaLabelSingle', "Migrations, 1 customization needs attention")
				: localize('customizationMigrationShortcutAriaLabel', "Migrations, {0} customizations need attention", count),
		);
		this.layoutSidebar(this.sidebarWidth, this.sidebarHeight);
	}

	private async migrateSelectedCustomizations(category: ICustomizationMigrationCategory, customizations: readonly CustomizationMigrationCandidate[]): Promise<void> {
		if (this.customizationMigrationInProgress || customizations.length === 0 || !this.isMigrationCategoryEnabled(category)) {
			return;
		}

		this.customizationMigrationInProgress = true;
		this.renderCustomizationMigrationDashboardState();
		try {
			const migrationFlowId = this.migrationFlowId;
			const sessionResource = this.harnessService.activeSessionResource.get();
			if (category.migrationType === CustomizationMigrationType.PluginMarketplaces) {
				await this.migrateSelectedPluginMarketplaces(category, customizations.filter(isPluginMarketplaceCustomizationMigrationCandidate), sessionResource, migrationFlowId);
				return;
			}
			if (category.migrationType === CustomizationMigrationType.McpServers) {
				await this.migrateSelectedMcpServers(category, customizations.filter(isMcpServerCustomizationMigrationCandidate), sessionResource, migrationFlowId);
				return;
			}
			const files = customizations.filter(isFileCustomizationMigrationCandidate);
			const settingsToClear = this.getConfiguredLocationSettingsToClear(category, files);
			const targetFolders = await this.resolveCustomizationMigrationTargetFolders(files, this.customizationMigrationTargetFoldersByType, sessionResource);
			if (!targetFolders || !this.isCustomizationMigrationSessionActive(sessionResource)) {
				return;
			}
			const confirmation = category.getConfirmation(files, this.getActiveHarnessLabel(), this.getCustomizationMigrationDestinationLabel(
				files.flatMap(file => {
					const folder = this.getEffectiveCustomizationMigrationTargetFolder(file, targetFolders);
					return folder ? [folder] : [];
				}),
			));
			const confirmed = await this.dialogService.confirm({
				type: 'question',
				message: confirmation.message,
				detail: confirmation.detail,
				primaryButton: confirmation.primaryButton,
				...(confirmation.deleteOriginalsLabel ? { checkbox: { label: confirmation.deleteOriginalsLabel, checked: true } } : {}),
			});
			if (!confirmed.confirmed || !this.isCustomizationMigrationSessionActive(sessionResource)) {
				return;
			}
			const deleteOriginalFiles = confirmed.checkboxChecked !== false;
			await this.runCustomizationMigrationWithProgress(category, files, async () => {
				const result = await this.runCustomizationMigration(files, targetFolders, deleteOriginalFiles);
				this.customizationMigrationTelemetryService.migrationCompleted(
					category.migrationType,
					files.length,
					result.migratedCount,
					result.failedCustomizationFileNames.length,
					result.failureReasons,
					migrationFlowId,
				);
				if (result.failedCustomizationFileNames.length > 0) {
					if (result.nameConflicts.length > 0) {
						this.notificationService.error(this.getCustomizationMigrationNameConflictMessage(result.nameConflicts));
					}
					const otherFailedFileNames = result.failures
						.filter(failure => failure.reasons.some(reason => reason !== FileCustomizationMigrationFailureReason.TargetAlreadyExists))
						.map(failure => failure.sourceFileName);
					if (otherFailedFileNames.length > 0) {
						const displayedFileNames = otherFailedFileNames.slice(0, 3);
						this.notificationService.error(category.getFailedMessage(displayedFileNames, otherFailedFileNames.length - displayedFileNames.length));
					}
				}
				if (result.migratedCount === 0) {
					if (result.failedCustomizationFileNames.length === 0) {
						this.notificationService.warn(category.noFilesMigratedMessage);
					}
					return;
				}
				if (result.failedCustomizationFileNames.length === 0 && result.migratedCount === files.length && settingsToClear.length > 0) {
					try {
						await this.clearConfiguredLocationSettings(settingsToClear);
					} catch (error) {
						this.notificationService.error(localize('customizationMigrationClearSettingsFailed', "Customizations were migrated, but the custom location settings could not be cleared: {0}", getErrorMessage(error)));
					}
				}
				if (deleteOriginalFiles) {
					const migratedFiles = result.migratedSources.flatMap(source => files.filter(file => file.storage === source.storage && isEqual(file.uri, source.uri)));
					this.markCustomizationMigrationsCompleted(category, migratedFiles);
					await this.refreshCustomizationMigrationInfo();
				}
				const unsupportedKeys = result.unsupportedHeaderKeys.join(', ');
				this.notificationService.info(unsupportedKeys && category.getMigratedWithReviewMessage
					? category.getMigratedWithReviewMessage(result.migratedCount, unsupportedKeys)
					: category.getMigratedMessage(result.migratedCount));
				this.showCustomizationMigrationDashboard();
			});
		} finally {
			this.customizationMigrationInProgress = false;
			this.renderCustomizationMigrationDashboardState();
		}
	}

	private async migrateSelectedMcpServers(
		category: ICustomizationMigrationCategory,
		servers: readonly IMcpServerCustomizationMigrationCandidate[],
		sessionResource: URI,
		migrationFlowId: string | undefined,
	): Promise<void> {
		if (servers.length === 0) {
			return;
		}

		const confirmation = category.getConfirmation(servers, this.getActiveHarnessLabel());
		const confirmResult = await this.dialogService.confirm({
			type: servers.some(server => (category.getCandidateWarnings?.(server, this.getActiveHarnessLabel()).length ?? 0) > 0) ? 'warning' : 'question',
			message: confirmation.message,
			detail: confirmation.detail,
			primaryButton: confirmation.primaryButton,
		});
		if (!confirmResult.confirmed || !this.isCustomizationMigrationSessionActive(sessionResource)) {
			return;
		}

		await this.runCustomizationMigrationWithProgress(category, servers, async () => {
			this.customizationMigrationWritesInProgress = true;
			let result: IMcpServerCustomizationMigrationResult;
			try {
				result = await this.customizationMigrationService.migrateMcpServers(sessionResource, servers);
			} finally {
				await timeout(0);
				this.customizationMigrationWritesInProgress = false;
			}
			this.customizationMigrationTelemetryService.migrationCompleted(
				category.migrationType,
				servers.length,
				result.migratedCount,
				result.failures.length,
				result.failures.map(failure => failure.reason),
				migrationFlowId,
			);
			const migratedServers = servers.filter(server => !result.failures.some(failure => failure.id === server.id && isEqual(failure.sourceUri, server.sourceUri)));
			if (result.migratedCount > 0) {
				this.markCustomizationMigrationsCompleted(category, migratedServers);
			}
			await this.refreshCustomizationMigrationInfo();

			for (const failure of result.failures) {
				if (failure.error) {
					onUnexpectedError(failure.error);
				}
			}
			if (result.failures.length > 0) {
				const message = category.getMcpServerFailureMessage?.(result.failures)
					?? category.getFailedMessage(result.failures.slice(0, 3).map(failure => failure.name), Math.max(0, result.failures.length - 3));
				this.notificationService.error(message);
			}
			if (result.migratedCount > 0) {
				this.notificationService.info(category.getMigratedMessage(result.migratedCount));
				this.showCustomizationMigrationDashboard();
			} else if (result.failures.length === 0) {
				this.notificationService.warn(category.noFilesMigratedMessage);
			}
		});
	}

	private async migrateSelectedPluginMarketplaces(
		category: ICustomizationMigrationCategory,
		marketplaces: readonly IPluginMarketplaceCustomizationMigrationCandidate[],
		sessionResource: URI,
		migrationFlowId: string | undefined,
	): Promise<void> {
		if (marketplaces.length === 0) {
			return;
		}

		const confirmation = category.getConfirmation(marketplaces, this.getActiveHarnessLabel());
		const confirmResult = await this.dialogService.confirm({
			type: 'question',
			message: confirmation.message,
			detail: confirmation.detail,
			primaryButton: confirmation.primaryButton,
		});
		if (!confirmResult.confirmed || !this.isCustomizationMigrationSessionActive(sessionResource)) {
			return;
		}

		await this.runCustomizationMigrationWithProgress(category, marketplaces, async () => {
			this.customizationMigrationWritesInProgress = true;
			let result: IPluginMarketplaceCustomizationMigrationResult;
			try {
				result = await this.customizationMigrationService.migratePluginMarketplaces(sessionResource, marketplaces);
			} finally {
				await timeout(0);
				this.customizationMigrationWritesInProgress = false;
			}
			this.customizationMigrationTelemetryService.migrationCompleted(
				category.migrationType,
				marketplaces.length,
				result.migratedCount,
				result.failures.length,
				result.failures.map(failure => failure.reason),
				migrationFlowId,
			);
			const migratedMarketplaces = marketplaces.filter(marketplace => !result.failures.some(failure => failure.canonicalId === marketplace.canonicalId));
			if (migratedMarketplaces.length > 0) {
				this.markCustomizationMigrationsCompleted(category, migratedMarketplaces);
			}
			await this.refreshCustomizationMigrationInfo();

			for (const failure of result.failures) {
				if (failure.error) {
					onUnexpectedError(failure.error);
				}
			}
			if (result.failures.length > 0) {
				this.notificationService.error(category.getFailedMessage(
					result.failures.slice(0, 3).map(failure => failure.name),
					Math.max(0, result.failures.length - 3),
				));
			}
			if (result.migratedCount > 0) {
				this.notificationService.info(category.getMigratedMessage(result.migratedCount));
				this.showCustomizationMigrationDashboard();
			} else if (result.failures.length === 0) {
				this.notificationService.warn(category.noFilesMigratedMessage);
			}
		});
	}

	private async runCustomizationMigrationWithProgress<T>(
		category: ICustomizationMigrationCategory,
		customizations: readonly CustomizationMigrationCandidate[],
		task: () => Promise<T>,
	): Promise<T> {
		const activeMigration = {
			categoryId: category.id,
			storage: customizations[0].storage,
		};
		this.activeCustomizationMigration = activeMigration;
		this.renderCustomizationMigrationDashboardState();
		try {
			return await this.progressService.withProgress({
				location: ProgressLocation.Notification,
				telemetry: NotificationTelemetryId.CustomizationMigration,
				title: category.getProgressTitle(customizations.length),
				cancellable: false,
			}, task);
		} finally {
			if (this.activeCustomizationMigration === activeMigration) {
				this.activeCustomizationMigration = undefined;
			}
			this.renderCustomizationMigrationDashboardState();
		}
	}

	private getConfiguredLocationSettingsToClear(category: ICustomizationMigrationCategory, customizations: readonly MigratableConfiguration[]): readonly string[] {
		if (category.id !== CustomizationMigrationCategoryId.ConfiguredLocations) {
			return [];
		}

		const selectedCustomizations = this.createCustomizationMigrationItemMap(customizations);
		const remainingCustomizations = this.getMigrationCandidates(category)
			.filter(isFileCustomizationMigrationCandidate)
			.filter(customization => !this.hasCustomizationMigrationItem(selectedCustomizations, customization));
		return this.getModifiedConfiguredLocationSettingIds(category)
			.filter(settingId =>
				customizations.some(customization => this.configuredLocationSettingAppliesTo(settingId, customization))
				&& !remainingCustomizations.some(customization => this.configuredLocationSettingAppliesTo(settingId, customization))
			);
	}

	private getModifiedConfiguredLocationSettingIds(category: ICustomizationMigrationCategory): readonly string[] {
		return category.getModifiedSettingIds?.(this.configurationService) ?? [];
	}

	private configuredLocationSettingAppliesTo(settingId: string, customization: MigratableConfiguration): boolean {
		switch (settingId) {
			case PromptsConfig.AGENTS_LOCATION_KEY:
			case PromptsConfig.MODE_LOCATION_KEY:
				return customization.type === PromptsType.agent;
			case PromptsConfig.INSTRUCTIONS_LOCATION_KEY:
				return customization.type === PromptsType.instructions;
			case PromptsConfig.SKILLS_LOCATION_KEY:
				return customization.type === PromptsType.skill;
			default:
				return false;
		}
	}

	private async clearConfiguredLocationSettings(settingIds: readonly string[]): Promise<void> {
		for (const settingId of settingIds) {
			await this.configurationService.updateValue(settingId, undefined);
		}
	}

	/**
	 * Returns the folder a single customization is migrated into. Workspace customizations
	 * of a multi-root workspace are kept inside the workspace folder they come from, instead
	 * of being moved into the target folder of the first workspace folder.
	 */
	private getEffectiveCustomizationMigrationTargetFolder(
		customization: MigratableConfiguration,
		targetFolders: CustomizationMigrationTargetFolders,
	): ICustomizationSourceFolder | undefined {
		const targetType = getCustomizationMigrationTargetType(customization);
		const targetFolder = targetFolders.get(targetType)?.get(customization.storage);
		if (!targetFolder || customization.storage !== PromptsStorage.local) {
			return targetFolder;
		}
		const availableFolders = this.getCustomizationMigrationFolders(targetType, customization.storage);
		if (!availableFolders.some(folder => isEqual(folder.uri, targetFolder.uri))) {
			// A folder picked through the file dialog is used as is.
			return targetFolder;
		}
		return resolveWorkspaceMigrationTargetFolder(customization.workspaceGroupId, targetFolder, availableFolders);
	}

	private async runCustomizationMigration(customizations: readonly MigratableConfiguration[], targetFolders: CustomizationMigrationTargetFolders, deleteOriginalFiles: boolean): Promise<IMigratedCustomizationsWithFailureReasonsResult> {
		this.customizationMigrationWritesInProgress = true;
		try {
			const failureReasons: FileCustomizationMigrationFailureReason[] = [];
			const nameConflicts: ICustomizationMigrationNameConflict[] = [];
			const failures: ICustomizationMigrationFailure[] = [];
			const result = await migrateCustomizations(
				customizations,
				targetFolders,
				this.fileService,
				(error, reasons, sourceCustomization) => {
					failureReasons.push(...reasons);
					failures.push({
						sourceUri: sourceCustomization.uri,
						sourceFileName: basename(sourceCustomization.uri),
						reasons,
					});
					const targetUri = getCustomizationMigrationConflictTarget(error);
					if (targetUri) {
						nameConflicts.push({
							sourceFileName: basename(sourceCustomization.uri),
							targetUri,
						});
					}
					onUnexpectedError(error);
				},
				{
					deleteOriginalFiles,
					resolveTargetFolder: customization => this.getEffectiveCustomizationMigrationTargetFolder(customization, targetFolders),
				},
			);
			return { ...result, failureReasons, nameConflicts, failures };
		} finally {
			await timeout(0);
			this.customizationMigrationWritesInProgress = false;
		}
	}

	private getCustomizationMigrationNameConflictMessage(conflicts: readonly ICustomizationMigrationNameConflict[]): string {
		if (conflicts.length === 1) {
			const conflict = conflicts[0];
			return localize(
				'customizationMigrationNameConflict',
				"Could not migrate {0} because a customization already exists at {1}. Rename or remove the existing customization, then try again.",
				conflict.sourceFileName,
				this.labelService.getUriLabel(conflict.targetUri, { relative: true }),
			);
		}

		const displayedConflicts = conflicts.slice(0, 3).map(conflict => localize(
			'customizationMigrationNameConflictEntry',
			"{0} to {1}",
			conflict.sourceFileName,
			this.labelService.getUriLabel(conflict.targetUri, { relative: true }),
		));
		const hiddenConflictCount = conflicts.length - displayedConflicts.length;
		const destinations = hiddenConflictCount > 0
			? localize('customizationMigrationNameConflictsWithRemainder', "{0}, and {1} more", displayedConflicts.join(', '), hiddenConflictCount)
			: displayedConflicts.join(', ');
		return localize(
			'customizationMigrationNameConflicts',
			"Could not migrate {0} files because customizations already exist at their destinations: {1}. Rename or remove the existing customizations, then try again.",
			conflicts.length,
			destinations,
		);
	}

	private renderCustomizationMigrationDashboardState(): void {
		this.updateMigrationDetailActions();
		if (!this.migrationDashboard) {
			return;
		}
		if (this.customizationMigrationLoading) {
			this.migrationDashboard.showLoading(
				localize('customizationMigrationLoading', "Loading customizations..."),
				localize('customizationMigrationLoadingDescription', "Checking the active harness and available destinations."),
			);
			return;
		}

		if (this.customizationMigrationLoadError) {
			this.migrationDashboard.showLoading(
				localize('customizationMigrationLoadError', "Customizations could not be loaded"),
				localize('customizationMigrationLoadErrorDescription', "Check the active agent connection, then try again."),
				() => void this.refreshCustomizationMigrationInfo(),
			);
			return;
		}

		this.renderCustomizationMigrationDashboard();
	}

	private renderCustomizationMigrationDashboard(): void {
		if (!this.migrationDashboard) {
			return;
		}
		this.migrationDashboard.showOverview(this.getCustomizationMigrationDashboardOverview());
		this.layoutMigrationDashboard();
	}

	private layoutMigrationDashboard(): void {
		const height = this.migrationDashboardContainer?.clientHeight ?? 0;
		if (height > 0) {
			this.migrationDashboard?.layout(height);
		}
		this.migrationDashboardScrollable?.scanDomNode();
	}

	private async openMigrationCustomization(item: ICustomizationMigrationDashboardItem, storage: PromptsStorage): Promise<void> {
		if (!item.resource) {
			return;
		}
		if (item.promptType) {
			await this.showEmbeddedEditor(
				item.resource,
				item.label,
				item.promptType,
				storage,
				storage === PromptsStorage.local,
				false,
				{ item, storage },
			);
			return;
		}
		if (!item.mcpServerId) {
			return;
		}

		const workbenchServer = this.mcpWorkbenchService.local.find(server =>
			server.name === item.label
			&& server.local !== undefined
			&& isEqual(server.local.mcpResource, item.resource)
		);
		const detail: IMcpServerDetailInput = workbenchServer
			? {
				...createWorkbenchMcpServerDetailInput(workbenchServer),
				compatibilityId: item.mcpServerId,
				source: { uri: item.resource },
			}
			: {
				id: item.mcpServerId,
				name: item.label,
				label: item.label,
				installState: McpServerInstallState.Installed,
				compatibilityId: item.mcpServerId,
				source: { uri: item.resource },
			};
		await this.showEmbeddedMcpDetail(detail, { kind: 'migration' }, { item, storage });
	}

	private async openMigrationGuidanceSource(item: ICustomizationMigrationDashboardItem): Promise<void> {
		if (item.resource) {
			await this.editorService.openEditor({
				resource: item.resource,
				options: { pinned: true },
			});
			return;
		}
		if (item.extensionId) {
			// The Agents window has no Extensions view, so it shows the extension in its Extensions section instead.
			const extensionsSection = this.sections.some(section => section.id === AICustomizationManagementSection.Extensions)
				? this.ensureContributedSectionWidget(AICustomizationManagementSection.Extensions)
				: undefined;
			if (extensionsSection?.showExtension) {
				this.selectSection(AICustomizationManagementSection.Extensions);
				extensionsSection.showExtension(item.extensionId);
				return;
			}
			await this.commandService.executeCommand(showExtensionsWithIdsCommandId, [item.extensionId]);
		}
	}

	private setMigrationDashboardItemSelected(item: ICustomizationMigrationDashboardItem, selected: boolean): void {
		const match = this.findMigrationCandidate(item);
		if (match) {
			this.setCustomizationSelectedForMigration(match.candidate, selected);
		}
	}

	private findMigrationCandidate(item: ICustomizationMigrationDashboardItem): { readonly category: ICustomizationMigrationCategory; readonly candidate: CustomizationMigrationCandidate } | undefined {
		if (!item.candidateKey) {
			return undefined;
		}
		for (const id of homepageMigrationCategories) {
			const category = getCustomizationMigrationCategory(id);
			const candidate = this.getMigrationCandidates(category).find(candidate => this.getCustomizationMigrationCandidateKey(candidate) === item.candidateKey);
			if (candidate) {
				return { category, candidate };
			}
		}
		return undefined;
	}

	private showMigrationItemActions(item: ICustomizationMigrationDashboardItem, _storage: PromptsStorage, anchor: HTMLElement): void {
		const disposables = new DisposableStore();
		const actionState = this.getMigrationItemActionState(item);
		const migrate = disposables.add(new Action(
			'customizationMigration.migrateItem',
			localize('migrateThisCustomization', "Migrate This Item..."),
			undefined,
			actionState.canMigrate,
			() => this.migrateMigrationItem(item),
		));
		const deleteAction = disposables.add(new Action(
			'customizationMigration.deleteItem',
			localize('deleteCustomization', "Delete"),
			undefined,
			actionState.canDelete,
			() => this.deleteMigrationItem(item),
		));
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [migrate, deleteAction],
			onHide: () => {
				disposables.dispose();
				if (anchor.isConnected) {
					anchor.focus();
				}
			},
		});
	}

	private getMigrationItemActionState(item: ICustomizationMigrationDashboardItem): { readonly isMigratable: boolean; readonly canMigrate: boolean; readonly canDelete: boolean } {
		const match = this.findMigrationCandidate(item);
		// Agent-only categories (hooks) have no direct migration, so their Migrate actions are hidden.
		const isMigratable = match !== undefined && !match.category.agentOnly;
		return {
			isMigratable,
			canMigrate: isMigratable && !this.customizationMigrationInProgress,
			canDelete: (match !== undefined && isFileCustomizationMigrationCandidate(match.candidate)) || this.findMigrationMcpWorkbenchServer(item) !== undefined,
		};
	}

	private async migrateMigrationItem(item: ICustomizationMigrationDashboardItem): Promise<void> {
		const match = this.findMigrationCandidate(item);
		if (!match || this.customizationMigrationInProgress) {
			return;
		}
		this.customizationMigrationTelemetryService.migrationClicked(match.category.migrationType, 1, this.migrationFlowId);
		await this.migrateSelectedCustomizations(match.category, [match.candidate]);
	}

	private async deleteMigrationItem(item: ICustomizationMigrationDashboardItem): Promise<boolean> {
		const match = this.findMigrationCandidate(item);
		if (match && isFileCustomizationMigrationCandidate(match.candidate)) {
			return this.deleteCustomizationFile(match.candidate);
		}
		const mcpServer = this.findMigrationMcpWorkbenchServer(item);
		return mcpServer ? this.deleteMigrationMcpServer(item.label, mcpServer) : false;
	}

	private findMigrationMcpWorkbenchServer(item: ICustomizationMigrationDashboardItem) {
		if (!item.mcpServerId || !item.resource) {
			return undefined;
		}
		return this.mcpWorkbenchService.local.find(server =>
			server.name === item.label
			&& server.local !== undefined
			&& isEqual(server.local.mcpResource, item.resource)
		);
	}

	private async deleteMigrationMcpServer(label: string, server: IWorkbenchMcpServer): Promise<boolean> {
		const confirmation = await this.dialogService.confirm({
			message: localize('confirmDeleteMigrationMcpServer', "Delete MCP server '{0}'?", label),
			detail: localize('confirmDeleteMigrationMcpServerDetail', "This removes the server from its current MCP configuration. This action cannot be undone."),
			primaryButton: localize('delete', "Delete"),
			type: 'warning',
		});
		if (!confirmation.confirmed) {
			return false;
		}
		await this.mcpWorkbenchService.uninstall(server);
		await this.refreshCustomizationMigrationInfo();
		return true;
	}

	private async deleteCustomizationFile(customization: MigratableConfiguration): Promise<boolean> {
		if (this.customizationMigrationInProgress) {
			return false;
		}
		const fileName = customization.name ?? basename(customization.uri);
		const confirmation = await this.dialogService.confirm({
			message: localize('confirmDeleteCustomizationFile', "Delete '{0}'?", fileName),
			detail: localize('confirmDeleteDetail', "This action cannot be undone."),
			primaryButton: localize('delete', "Delete"),
			type: 'warning',
		});
		if (!confirmation.confirmed) {
			return false;
		}
		const useTrash = this.fileService.hasCapability(customization.uri, FileSystemProviderCapabilities.Trash);
		await this.fileService.del(customization.uri, { useTrash });
		if (customization.storage === PromptsStorage.local) {
			const projectRoot = this.workspaceService.getActiveProjectRoot();
			if (projectRoot) {
				await this.workspaceService.deleteFiles(projectRoot, [customization.uri]);
			}
		}
		await this.refreshCustomizationMigrationInfo();
		return true;
	}

	private async ignoreMigrationCategory(id: CustomizationMigrationCategoryId, storage: PromptsStorage): Promise<void> {
		const scope = storage === PromptsStorage.local
			? localize('migrationWorkspaceScope', "Workspace")
			: storage === PromptsStorage.extension
				? localize('migrationExtensionsScope', "Extensions")
				: localize('migrationUserScope', "User");
		const confirmation = await this.dialogService.confirm({
			message: localize('ignoreMigrationCategoryConfirmation', "Ignore {0} ({1}) migrations?", this.getMigrationDashboardCategoryLabel(id), scope),
			detail: localize('ignoreMigrationCategoryDetail', "This migration group stays hidden until you restore it from Show Ignored Migrations."),
			primaryButton: localize('ignoreMigrationGroup', "Ignore"),
			type: 'question',
		});
		if (!confirmation.confirmed) {
			return;
		}
		const ignoredKeys = this.getIgnoredMigrationGroupKeys();
		ignoredKeys.add(this.getMigrationGroupIgnoreKey(id, storage));
		this.storeIgnoredMigrationGroupKeys(ignoredKeys);
		this.refreshCustomizationMigrationUi();
	}

	private async restoreIgnoredMigrationCategories(): Promise<void> {
		const groups = this.getIgnoredMigrationGroups();
		const selected = await this.quickInputService.pick(groups.map(group => ({
			label: group.label,
			group,
			picked: true,
		})), {
			canPickMany: true,
			placeHolder: localize('restoreIgnoredMigrationGroups', "Select migration groups to restore"),
		});
		if (!selected?.length) {
			return;
		}
		const ignoredKeys = this.getIgnoredMigrationGroupKeys();
		for (const item of selected) {
			ignoredKeys.delete(item.group.key);
		}
		this.storeIgnoredMigrationGroupKeys(ignoredKeys);
		this.refreshCustomizationMigrationUi();
	}

	public getMigrationAccessibilityContent(): string | undefined {
		if (this.viewMode !== 'migration') {
			return undefined;
		}
		if (!this.migrationDashboard || !DOM.isAncestorOfActiveElement(this.migrationDashboard.element)) {
			return undefined;
		}
		const guidanceDetail = this.migrationDashboard.getGuidanceDetailAccessibilityContent();
		if (guidanceDetail) {
			return guidanceDetail;
		}
		const overview = this.getCustomizationMigrationDashboardOverview();
		return [
			localize('migrationAccessibleTitle', "Customization migrations"),
			...overview.scopes.flatMap(scope => scope.categories.map(category => [
				localize('migrationAccessibleCategory', "{0} ({1}): {2}. {3}{4}",
					category.label,
					scope.storage === PromptsStorage.local
						? localize('migrationAccessibleWorkspace', "Workspace")
						: scope.storage === PromptsStorage.extension
							? localize('migrationAccessibleExtensions', "Extensions")
							: localize('migrationAccessibleUser', "User"),
					category.countLabel,
					category.highRisk ? localize('migrationAccessibleHighRisk', "High risk. ") : '',
					category.description),
				...(category.destinationLabel ? [localize('migrationAccessibleDestination', "Destination: {0}", category.destinationLabel)] : []),
				...(category.learnMoreUrl ? [localize('migrationAccessibleLearnMore', "Learn More: {0}", category.learnMoreUrl)] : []),
				...category.items.map(item => category.learnMoreUrl
					? localize('migrationAccessibleGuidanceItem', "{0}, source {1}. Documentation-only migration guidance.", item.label, item.sourceLabel)
					: category.agentOnly
						? localize('migrationAccessibleAgentOnlyItem', "{0}, source {1}. Migrate with the agent.", item.label, item.sourceLabel)
						: item.changesLabel
							? localize(
								'migrationAccessibleSelectableItemWithChanges',
								"{0}, {1}, source {2}. Migration changes: {3}",
								item.label,
								item.selected === false ? localize('migrationNotSelected', "not selected") : localize('migrationSelected', "selected"),
								item.sourceLabel,
								item.changesLabel,
							)
							: localize(
								'migrationAccessibleSelectableItem',
								"{0}, {1}, source {2}",
								item.label,
								item.selected === false ? localize('migrationNotSelected', "not selected") : localize('migrationSelected', "selected"),
								item.sourceLabel,
							)),
			].join('\n'))),
			...(overview.manualReviewItems?.length ? [[
				localize('migrationAccessibleManualReview', "Needs manual review"),
				...overview.manualReviewItems.map(item => localize('migrationAccessibleItemWithStatus', "{0}, needs manual review: {1}, source {2}", item.label, item.manualReviewReason ?? '', item.sourceLabel)),
			].join('\n')] : []),
			...(overview.recoveries?.length ? [[
				localize('migrationAccessibleRecovery', "Agent migration recovery"),
				...overview.recoveries.map(recovery => localize('migrationAccessibleRecoveryItem', "{0}. {1}", recovery.label, recovery.description)),
			].join('\n')] : []),
			...(overview.categoryErrors ?? []).map(error => localize(
				'migrationAccessibleCategoryError',
				"{0}. {1} Use Retry to check again.",
				error.label,
				error.description,
			)),
		].join('\n\n');
	}

	private getGuidanceMigrationCategories(storage: PromptsStorage.user | PromptsStorage.extension): ICustomizationMigrationDashboardCategory[] {
		if (!isAgentHostTarget(this.harnessService.activeHarness.get())
			|| !this.configurationService.getValue<boolean>(ChatConfiguration.ChatCustomizationsMigrationEnabled)) {
			return [];
		}
		return customizationMigrationGuidance.flatMap(category => {
			const migration = this.guidanceMigrations.find(migration => migration.type === category.migrationType);
			const items = migration?.items.filter(item => item.storage === storage) ?? [];
			if (!items.length || this.isMigrationCategoryIgnored(category.id, storage)) {
				return [];
			}
			return [{
				id: category.id,
				label: category.label,
				description: category.description,
				learnMoreUrl: category.learnMoreUrl,
				count: items.length,
				countLabel: items.length === 1
					? localize('migrationGuidanceOneItem', "1 customization")
					: localize('migrationGuidanceItems', "{0} customizations", items.length),
				items: items.map(item => ({
					id: `${category.id}:${item.id}`,
					label: item.name,
					sourceLabel: item.sourceUri ? this.labelService.getUriLabel(item.sourceUri, { relative: true }) : item.sourceLabel,
					scopeLabel: storage === PromptsStorage.extension
						? localize('migrationExtensionScope', "Extension")
						: localize('migrationUserScope', "User"),
					resource: item.sourceUri,
					extensionId: item.extensionId,
				})),
			}];
		});
	}

	private getAllGuidanceMigrationCategories(): ICustomizationMigrationDashboardCategory[] {
		return [
			...this.getGuidanceMigrationCategories(PromptsStorage.user),
			...this.getGuidanceMigrationCategories(PromptsStorage.extension),
		];
	}

	private getCustomizationMigrationDashboardOverview(): ICustomizationMigrationDashboardOverview {
		const storages = [PromptsStorage.user];
		if (this.workspaceService.activeProjectRoot.get()) {
			storages.push(PromptsStorage.local);
		}
		if (this.guidanceMigrations.some(migration => migration.items.some(item => item.storage === PromptsStorage.extension))) {
			storages.push(PromptsStorage.extension);
		}
		const scopes = storages.map(storage => {
			const categories = homepageMigrationCategories.flatMap(id => {
				if (this.isMigrationCategoryIgnored(id, storage)) {
					return [];
				}
				const candidates = this.getMigrationCandidates(getCustomizationMigrationCategory(id), storage);
				return candidates.length ? [this.getHomepageMigrationCategory(id, candidates, storage)] : [];
			});
			if (storage === PromptsStorage.user || storage === PromptsStorage.extension) {
				categories.push(...this.getGuidanceMigrationCategories(storage));
			}
			return {
				storage,
				label: this.getMigrationScopeLabel(storage),
				count: categories.reduce((count, category) => count + category.count, 0),
				hasConfigurableDestinations: categories.some(category =>
					!category.learnMoreUrl && !category.agentOnly && category.id !== CustomizationMigrationCategoryId.McpServers
					&& category.id !== CustomizationMigrationCategoryId.PluginMarketplaces
				),
				categories,
			};
		});
		return {
			scopes,
			migrationInProgress: this.activeCustomizationMigration !== undefined,
			recoveries: this.agentMigrationRecoveries.map(({ manifest }) => this.getAgentMigrationRecoveryDashboardItem(manifest)),
			supportsAgentMigration: !isRemoteAgentHostTarget(this.harnessService.activeHarness.get())
				&& this.getAllMigrationCandidates().some(candidate => !isPluginMarketplaceCustomizationMigrationCandidate(candidate)),
			categoryErrors: this.pluginMarketplaceMigrationDiscoveryError ? [{
				id: CustomizationMigrationCategoryId.PluginMarketplaces,
				label: localize('pluginMarketplaceMigrationLoadError', "Couldn't load Copilot's plugin marketplaces"),
				description: localize('pluginMarketplaceMigrationLoadErrorDescription', "Check the Copilot connection, then try again."),
			}] : undefined,
			manualReviewItems: storages.flatMap(storage => this.getMcpMigrationExclusions(storage).map(exclusion => ({
				id: `${CustomizationMigrationCategoryId.McpServers}:${storage}:exclusion:${exclusion.id}`,
				label: exclusion.name,
				scopeLabel: storage === PromptsStorage.local ? localize('migrationWorkspaceScope', "Workspace") : localize('migrationUserScope', "User"),
				sourceLabel: this.labelService.getUriLabel(exclusion.sourceUri, { relative: true }),
				resource: exclusion.sourceUri,
				mcpServerId: exclusion.id,
				storage,
				manualReviewReason: this.getMcpMigrationExclusionReason(exclusion),
			}))),
			hasIgnoredGroups: this.getIgnoredMigrationGroups().length > 0,
		};
	}

	private getCustomizationMigrationRecoveryRoot(): URI {
		return URI.joinPath(this.environmentService.workspaceStorageHome, this.workspaceContextService.getWorkspace().id, 'customizationMigrations');
	}

	private async refreshAgentMigrationRecoveries(): Promise<void> {
		const result = await listCustomizationMigrationRecoveries(this.fileService, this.getCustomizationMigrationRecoveryRoot());
		this.agentMigrationRecoveries = await Promise.all(result.recoveries.map(async recovery => {
			if (recovery.manifest.status !== 'running') {
				return recovery;
			}
			const session = recovery.manifest.sessionResource ? this.chatService.getSession(URI.parse(recovery.manifest.sessionResource)) : undefined;
			if (session?.hasActiveRequest.get()) {
				return recovery;
			}
			return {
				manifestResource: recovery.manifestResource,
				manifest: await updateCustomizationMigrationRecovery(this.fileService, recovery.manifestResource, { status: 'unknown' }),
			};
		}));
		for (const error of result.errors) {
			onUnexpectedError(error);
		}
	}

	private getAgentMigrationRecoveryDashboardItem(manifest: ICustomizationMigrationRecoveryManifest): ICustomizationMigrationDashboardRecovery {
		const statusLabel = manifest.restoredAt
			? localize('agentMigrationRecoveryRestored', "restored")
			: manifest.status === 'prepared'
				? localize('agentMigrationRecoveryPrepared', "prepared")
				: manifest.status === 'running'
					? localize('agentMigrationRecoveryRunning', "in progress")
					: manifest.status === 'completed'
						? localize('agentMigrationRecoveryCompleted', "completed")
						: manifest.status === 'cancelled'
							? localize('agentMigrationRecoveryCancelled', "cancelled")
							: localize('agentMigrationRecoveryUnknown', "outcome unknown");
		return {
			id: manifest.migrationFlowId,
			label: localize('agentMigrationRecoveryLabel', "{0} migration from {1}", manifest.harnessLabel, new Date(manifest.createdAt).toLocaleString()),
			description: manifest.sources.some(source => source.types.includes(PromptsType.hook))
				? localize('agentMigrationRecoveryDescriptionWithHooks', "{0} original sources backed up, including the scripts named in hook commands that are in the workspace or next to the hook file. Other files that hooks run or load are not backed up. Status: {1}.", manifest.sources.length, statusLabel)
				: localize('agentMigrationRecoveryDescription', "{0} original sources backed up. Status: {1}.", manifest.sources.length, statusLabel),
			canModify: manifest.status !== 'running',
		};
	}

	private async restoreAgentMigration(recovery: ICustomizationMigrationDashboardRecovery): Promise<void> {
		const record = this.agentMigrationRecoveries.find(candidate => candidate.manifest.migrationFlowId === recovery.id);
		if (!record || record.manifest.status === 'running') {
			return;
		}
		const plan = await createCustomizationMigrationRecoveryPlan(this.fileService, record.manifestResource);
		const changedSources = plan.entries.filter(entry => entry.state === 'changed');
		const sourcesToRestore = plan.entries.filter(entry => entry.state !== 'unchanged');
		if (sourcesToRestore.length === 0) {
			this.notificationService.info(localize('agentMigrationSourcesAlreadyRestored', "The original customization sources are already restored."));
			return;
		}
		const confirmation = await this.dialogService.confirm({
			message: changedSources.length
				? localize('restoreChangedAgentMigrationSources', "Restore original sources and overwrite {0} changed sources?", changedSources.length)
				: localize('restoreMissingAgentMigrationSources', "Restore {0} missing original sources?", sourcesToRestore.length),
			detail: localize(
				'restoreAgentMigrationSourcesDetail',
				"The following original sources will be restored:\n{0}\n\nDestination files created or changed by the agent are not removed.",
				sourcesToRestore.map(entry => this.labelService.getUriLabel(URI.parse(entry.source.source))).join('\n'),
			),
			primaryButton: localize('restoreSources', "Restore Sources"),
			type: changedSources.length ? 'warning' : 'question',
		});
		if (!confirmation.confirmed) {
			return;
		}
		const result = await restoreCustomizationMigrationSources(this.fileService, plan, true);
		await updateCustomizationMigrationRecovery(this.fileService, record.manifestResource, {
			status: record.manifest.status,
			restoredAt: new Date().toISOString(),
		});
		await this.refreshAgentMigrationRecoveries();
		await this.refreshCustomizationMigrationInfo();
		this.notificationService.info(localize('agentMigrationSourcesRestored', "Restored {0} original customization sources.", result.restored));
	}

	private async deleteAgentMigrationRecovery(recovery: ICustomizationMigrationDashboardRecovery): Promise<void> {
		const record = this.agentMigrationRecoveries.find(candidate => candidate.manifest.migrationFlowId === recovery.id);
		if (!record || record.manifest.status === 'running') {
			return;
		}
		const confirmation = await this.dialogService.confirm({
			message: localize('deleteAgentMigrationRecoveryConfirmation', "Delete this agent migration backup?"),
			detail: localize('deleteAgentMigrationRecoveryDetail', "The original customization sources in this backup can no longer be restored."),
			primaryButton: localize('deleteBackup', "Delete Backup"),
			type: 'warning',
		});
		if (!confirmation.confirmed) {
			return;
		}
		await this.fileService.del(dirname(record.manifestResource), { recursive: true });
		await this.refreshAgentMigrationRecoveries();
		this.renderCustomizationMigrationDashboard();
	}

	private getHomepageMigrationCategory(id: CustomizationMigrationCategoryId, candidates: readonly CustomizationMigrationCandidate[], storage: PromptsStorage): ICustomizationMigrationDashboardCategory {
		const count = candidates.length;
		const scopeLabel = storage === PromptsStorage.local ? localize('migrationWorkspaceScope', "Workspace") : localize('migrationUserScope', "User");
		const category = getCustomizationMigrationCategory(id);
		const items = candidates.map((candidate, index) => {
			const sourceUri = isMcpServerCustomizationMigrationCandidate(candidate)
				? candidate.sourceUri
				: isFileCustomizationMigrationCandidate(candidate)
					? candidate.uri
					: undefined;
			let sourceLabel: string;
			if (sourceUri) {
				sourceLabel = this.labelService.getUriLabel(sourceUri, { relative: true });
			} else if (isPluginMarketplaceCustomizationMigrationCandidate(candidate)) {
				sourceLabel = localize('pluginMarketplaceMigrationSource', "Configured in VS Code settings");
			} else {
				throw new Error(`Unsupported migration candidate: ${candidate.type}`);
			}
			const candidateKey = this.getCustomizationMigrationCandidateKey(candidate);
			return {
				id: `${id}:${storage}:candidate:${index}:${candidateKey}`,
				label: category.getCandidateLabel(candidate),
				scopeLabel,
				sourceLabel,
				changesLabel: category.getCandidateWarnings?.(candidate, this.getActiveHarnessLabel()).join('\n') || undefined,
				resource: sourceUri,
				promptType: isFileCustomizationMigrationCandidate(candidate) ? candidate.type : undefined,
				mcpServerId: isMcpServerCustomizationMigrationCandidate(candidate) ? candidate.id : undefined,
				candidateKey,
				selected: this.isCustomizationSelectedForMigration(candidate),
			};
		});
		const selectedCount = candidates.filter(candidate => this.isCustomizationSelectedForMigration(candidate)).length;
		const destination = this.getMigrationCategoryDestination(id, candidates, storage);
		const migrationInProgress = this.activeCustomizationMigration?.categoryId === id
			&& this.activeCustomizationMigration.storage === storage;
		const migrationState = {
			migrationInProgress,
			migrateDisabled: this.customizationMigrationInProgress || selectedCount === 0,
			...(migrationInProgress ? { actionLabel: localize('migrationInProgressAction', "Migrating...") } : {}),
		};
		switch (id) {
			case CustomizationMigrationCategoryId.PromptFiles:
				return {
					id, count,
					label: this.getMigrationDashboardCategoryLabel(id),
					description: category.preMigrationConsequences ?? '',
					countLabel: count === 1 ? localize('migrationChecklistOnePrompt', "1 prompt") : localize('migrationChecklistPromptsCount', "{0} prompts", count),
					highRisk: true,
					...migrationState,
					selectedCount,
					...destination,
					items,
				};
			case CustomizationMigrationCategoryId.McpServers: {
				return {
					id, count,
					label: this.getMigrationDashboardCategoryLabel(id),
					description: storage === PromptsStorage.user
						? localize('migrationChecklistUserMcpDescription', "Move eligible user servers to mcp-config.json in Copilot home.")
						: localize('migrationChecklistMcpDescription', "Move eligible workspace servers to the root .mcp.json."),
					countLabel: count === 1 ? localize('migrationChecklistOneMcpServer', "1 server") : localize('migrationChecklistMcpServers', "{0} servers", count),
					...migrationState,
					selectedCount,
					...destination,
					items,
				};
			}
			case CustomizationMigrationCategoryId.PluginMarketplaces:
				return {
					id, count,
					label: this.getMigrationDashboardCategoryLabel(id),
					description: localize('migrationChecklistPluginMarketplacesDescription', "Migrate plugin marketplaces to Copilot settings while keeping them available to the Local agent."),
					actionLabel: migrationInProgress
						? localize('migrationInProgressAction', "Migrating...")
						: localize('migratePluginMarketplaces', "Migrate..."),
					countLabel: count === 1
						? localize('migrationChecklistOnePluginMarketplace', "1 marketplace")
						: localize('migrationChecklistPluginMarketplacesCount', "{0} marketplaces", count),
					...migrationState,
					selectedCount,
					...destination,
					items,
				};
			case CustomizationMigrationCategoryId.UserData: {
				const agents = candidates.filter(candidate => candidate.type === PromptsType.agent).length;
				const instructions = candidates.filter(candidate => candidate.type === PromptsType.instructions).length;
				const counts = [];
				if (agents) {
					counts.push(agents === 1 ? localize('migrationChecklistOneAgent', "1 agent") : localize('migrationChecklistAgentsCount', "{0} agents", agents));
				}
				if (instructions) {
					counts.push(instructions === 1 ? localize('migrationChecklistOneInstruction', "1 instruction") : localize('migrationChecklistInstructionsCount', "{0} instructions", instructions));
				}
				return {
					id, count,
					label: this.getMigrationDashboardCategoryLabel(id),
					description: localize('migrationChecklistUserDataDescription', "Move agents and instructions to shared locations so they remain available to supported agent experiences."),
					countLabel: counts.join(' · '),
					...migrationState,
					selectedCount,
					...destination,
					items,
				};
			}
			case CustomizationMigrationCategoryId.ConfiguredLocations:
				return {
					id, count,
					label: this.getMigrationDashboardCategoryLabel(id),
					description: localize('migrationChecklistConfiguredLocationsDescription', "Move customizations out of locations configured in settings that the active agent no longer uses."),
					countLabel: count === 1
						? localize('migrationChecklistOneConfiguredLocationCustomization', "1 customization")
						: localize('migrationChecklistConfiguredLocationCustomizationsCount', "{0} customizations", count),
					...migrationState,
					selectedCount,
					...destination,
					items,
				};
			case CustomizationMigrationCategoryId.Hooks:
				return {
					id, count,
					label: this.getMigrationDashboardCategoryLabel(id),
					description: localize('migrationChecklistHooksDescription', "These hooks use the deprecated Local hook format and may not work in Copilot sessions. Migrate them with the agent in a local Copilot session, which updates each hook file and its scripts and asks you to review the changes."),
					countLabel: count === 1
						? localize('migrationChecklistOneHookFile', "1 hook file")
						: localize('migrationChecklistHookFilesCount', "{0} hook files", count),
					agentOnly: true,
					migrationInProgress: false,
					migrateDisabled: true,
					selectedCount: 0,
					items: items.map(item => ({ ...item, selected: false })),
				};
			default:
				throw new Error(`Unsupported migration checklist category: ${id}`);
		}
	}

	private getMigrationScopeLabel(storage: PromptsStorage): string {
		switch (storage) {
			case PromptsStorage.user:
				return localize('migrationChecklistProfile', "Your profile");
			case PromptsStorage.extension:
				return localize('migrationChecklistExtensions', "Extensions");
			default:
				return this.workspaceService.activeProjectLabel.get() || localize('migrationChecklistWorkspace', "Workspace");
		}
	}

	private getMigrationCategoryDestination(
		id: CustomizationMigrationCategoryId,
		candidates: readonly CustomizationMigrationCandidate[],
		storage: PromptsStorage,
	): Pick<ICustomizationMigrationDashboardCategory, 'destinationLabel' | 'destinationAriaLabel'> {
		if (getCustomizationMigrationCategory(id).agentOnly) {
			return {};
		}
		const destinationLabel = id === CustomizationMigrationCategoryId.McpServers
			? this.getMcpMigrationDestinationLabel(candidates.filter(isMcpServerCustomizationMigrationCandidate))
			: id === CustomizationMigrationCategoryId.PluginMarketplaces
				? '~/.copilot/settings.json'
				: this.getCustomizationMigrationDestinationLabel(candidates
					.filter(isFileCustomizationMigrationCandidate)
					.flatMap(candidate => {
						const folder = this.selectedCustomizationMigrationTargets.get(this.getCustomizationMigrationTargetKey(
							getCustomizationMigrationTargetType(candidate),
							candidate.storage,
						));
						return folder ? [{ ...folder, label: this.getCustomizationMigrationFolderLabel(folder) }] : [];
					}));
		if (!destinationLabel) {
			return {};
		}
		const scope = storage === PromptsStorage.local
			? localize('migrationWorkspaceScope', "Workspace")
			: localize('migrationUserScope', "User");
		return {
			destinationLabel,
			destinationAriaLabel: localize('changeMigrationGroupDestination', "Change destination for {0} {1} migrations, currently {2}", scope, getCustomizationMigrationCategory(id).cardLabel, destinationLabel),
		};
	}

	private getMcpMigrationDestinationLabel(candidates: readonly IMcpServerCustomizationMigrationCandidate[]): string | undefined {
		const targets = new ResourceSet(candidates.map(candidate => candidate.targetUri));
		const first = targets.values().next().value;
		if (!first) {
			return undefined;
		}
		if (targets.size === 1) {
			return this.labelService.getUriLabel(first, { relative: true });
		}
		const parent = dirname(first);
		return [...targets].every(target => isEqual(dirname(target), parent))
			? this.labelService.getUriLabel(parent, { relative: true })
			: undefined;
	}

	private getMigrationGroupIgnoreKey(id: CustomizationMigrationCategoryId, storage: PromptsStorage): string {
		return getCustomizationMigrationGroupIgnoreKey(
			this.harnessService.activeHarness.get(),
			id,
			storage,
			this.workspaceService.activeProjectRoot.get(),
		);
	}

	private getIgnoredMigrationGroupKeys(): Set<string> {
		return getIgnoredCustomizationMigrationGroupKeys(this.storageService);
	}

	private isMigrationCategoryIgnored(id: CustomizationMigrationCategoryId, storage: PromptsStorage): boolean {
		return this.getIgnoredMigrationGroupKeys().has(this.getMigrationGroupIgnoreKey(id, storage));
	}

	private getIgnoredMigrationGroups(): readonly { readonly id: CustomizationMigrationCategoryId; readonly storage: PromptsStorage; readonly key: string; readonly label: string }[] {
		const ignoredKeys = this.getIgnoredMigrationGroupKeys();
		const storages = this.workspaceService.activeProjectRoot.get()
			? [PromptsStorage.user, PromptsStorage.extension, PromptsStorage.local]
			: [PromptsStorage.user, PromptsStorage.extension];
		return storages.flatMap(storage => [...homepageMigrationCategories, ...customizationMigrationGuidance.map(category => category.id)].flatMap(id => {
			const key = this.getMigrationGroupIgnoreKey(id, storage);
			if (!ignoredKeys.has(key)) {
				return [];
			}
			const scope = storage === PromptsStorage.local
				? localize('migrationWorkspaceScope', "Workspace")
				: storage === PromptsStorage.extension
					? localize('migrationExtensionsScope', "Extensions")
					: localize('migrationUserScope', "User");
			const label = localize('ignoredMigrationGroup', "{0} ({1})", this.getMigrationDashboardCategoryLabel(id), scope);
			return [{ id, storage, key, label }];
		}));
	}

	private getMigrationDashboardCategoryLabel(id: CustomizationMigrationCategoryId): string {
		const guidance = customizationMigrationGuidance.find(category => category.id === id);
		if (guidance) {
			return guidance.label;
		}
		switch (id) {
			case CustomizationMigrationCategoryId.PromptFiles:
				return localize('migrationChecklistPrompts', "Convert Prompt to Skills");
			case CustomizationMigrationCategoryId.McpServers:
				return localize('migrationChecklistMcp', "MCP Servers");
			case CustomizationMigrationCategoryId.PluginMarketplaces:
				return localize('migrationChecklistPluginMarketplaces', "Plugin Marketplaces");
			case CustomizationMigrationCategoryId.UserData:
				return localize('migrationChecklistUserData', "User Data");
			case CustomizationMigrationCategoryId.ConfiguredLocations:
				return localize('migrationChecklistConfiguredLocations', "Custom location settings");
			case CustomizationMigrationCategoryId.Hooks:
				return localize('migrationChecklistHooks', "Local-Format Hooks");
			default:
				throw new Error(`Unknown customization migration category: ${id}`);
		}
	}

	private storeIgnoredMigrationGroupKeys(groupKeys: Set<string>): void {
		storeIgnoredCustomizationMigrationGroupKeys(this.storageService, groupKeys);
	}

	private getCustomizationMigrationDashboardDestinations(customizations: readonly MigratableConfiguration[]): readonly ICustomizationMigrationDashboardDestination[] {
		const destinations = new Map<string, ICustomizationMigrationDashboardDestination>();
		for (const customization of customizations) {
			const targetType = getCustomizationMigrationTargetType(customization);
			const key = this.getCustomizationMigrationTargetKey(targetType, customization.storage);
			if (destinations.has(key)) {
				continue;
			}
			const folder = this.selectedCustomizationMigrationTargets.get(key);
			const contextLabel = this.getCustomizationMigrationDestinationContextLabel(targetType, customization.storage);
			if (!folder) {
				const label = localize('customizationMigrationDestinationNotConfigured', "Not configured");
				destinations.set(key, {
					targetType,
					storage: customization.storage,
					contextLabel,
					label,
					ariaLabel: localize('configureCustomizationMigrationDestination', "Configure destination for {0}", contextLabel),
				});
				continue;
			}
			const folderLabel = this.getCustomizationMigrationFolderLabel(folder);
			destinations.set(key, {
				targetType,
				storage: customization.storage,
				contextLabel,
				label: folderLabel,
				ariaLabel: localize('changeCustomizationMigrationDestination', "Change destination for {0}, currently {1}", contextLabel, folderLabel),
			});
		}
		return [...destinations.values()];
	}

	private async configureCustomizationMigrationLocations(id: CustomizationMigrationCategoryId, storage: PromptsStorage): Promise<void> {
		const sessionResource = this.harnessService.activeSessionResource.get();
		const destinations = this.getCustomizationMigrationDashboardDestinations(
			this.getMigrationCandidates(getCustomizationMigrationCategory(id), storage)
				.filter(isFileCustomizationMigrationCandidate),
		);
		if (destinations.length === 0) {
			this.notificationService.info(localize('migrationNoEditableDestinations', "There are no file migration destinations to configure. Workspace MCP servers migrate to the root .mcp.json; user MCP servers migrate to mcp-config.json in Copilot home."));
			return;
		}
		if (destinations.length === 1) {
			await this.chooseCustomizationMigrationDestination(destinations[0]);
			return;
		}
		const selected = await this.quickInputService.pick(destinations.map(destination => ({
			label: destination.contextLabel,
			description: destination.label,
			destination,
		})), {
			canPickMany: false,
			placeHolder: localize('chooseMigrationLocationToCustomize', "Choose a migration location to customize"),
			matchOnDescription: true,
		});
		if (!selected || !this.isCustomizationMigrationSessionActive(sessionResource)) {
			return;
		}
		await this.chooseCustomizationMigrationDestination(selected.destination);
	}

	private getCustomizationMigrationDestinationContextLabel(targetType: PromptsType, storage: PromptsStorage): string {
		const scope = storage === PromptsStorage.local
			? localize('customizationMigrationWorkspaceScope', "Workspace")
			: localize('customizationMigrationUserScope', "User");
		switch (targetType) {
			case PromptsType.skill:
				return localize('customizationMigrationSkillsDestination', "{0} skills", scope);
			case PromptsType.agent:
				return localize('customizationMigrationAgentsDestination', "{0} agents", scope);
			default:
				return localize('customizationMigrationInstructionsDestination', "{0} instructions", scope);
		}
	}

	private async chooseCustomizationMigrationDestination(destination: ICustomizationMigrationDashboardDestination): Promise<void> {
		const sessionResource = this.harnessService.activeSessionResource.get();
		const key = this.getCustomizationMigrationTargetKey(destination.targetType, destination.storage);
		const currentFolder = this.selectedCustomizationMigrationTargets.get(key);
		const availableFolders = this.getCustomizationMigrationFolders(destination.targetType, destination.storage);
		const folders = currentFolder && !availableFolders.some(folder => isEqual(folder.uri, currentFolder.uri))
			? [...availableFolders, currentFolder]
			: availableFolders;
		const picks: IMigrationDestinationQuickPickItem[] = folders.map(folder => ({
			label: folder.label,
			description: this.getCustomizationMigrationFolderPickDescription(folder, this.getCustomizationMigrationFolderLabel(folder)),
			folder,
		}));
		const activeItem = currentFolder ? picks.find(pick => pick.folder && isEqual(pick.folder.uri, currentFolder.uri)) : undefined;
		picks.push({
			label: localize('chooseAnotherMigrationFolder', "Choose another folder..."),
			description: localize('chooseAnotherMigrationFolderDescription', "Use a custom migration destination"),
			chooseAnother: true,
		});

		const selected = await this.quickInputService.pick(picks, {
			canPickMany: false,
			placeHolder: localize('chooseMigrationDestination', "Choose a destination for {0}", destination.contextLabel),
			matchOnDescription: true,
			activeItem,
		});
		if (!selected || !this.isCustomizationMigrationSessionActive(sessionResource)) {
			return;
		}

		const folder = selected.folder;
		if (selected.chooseAnother) {
			await this.chooseCustomMigrationDestination(destination, sessionResource);
			return;
		}
		if (!folder) {
			return;
		}

		this.selectedCustomizationMigrationTargets.set(key, folder);
		this.explicitlySelectedCustomizationMigrationTargets.add(key);
		this.renderCustomizationMigrationDashboardState();
	}

	private async chooseCustomMigrationDestination(destination: ICustomizationMigrationDashboardDestination, sessionResource: URI): Promise<void> {
		const key = this.getCustomizationMigrationTargetKey(destination.targetType, destination.storage);
		const currentFolder = this.selectedCustomizationMigrationTargets.get(key);
		const folders = await this.fileDialogService.showOpenDialog({
			title: localize('chooseCustomMigrationDestination', "Choose a Custom Migration Destination"),
			openLabel: localize('selectFolder', "Select Folder"),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
			defaultUri: currentFolder?.uri,
		});
		const uri = folders?.[0];
		if (!uri || !this.isCustomizationMigrationSessionActive(sessionResource)) {
			return;
		}
		this.selectedCustomizationMigrationTargets.set(key, {
			uri,
			label: this.labelService.getUriLabel(uri, { relative: true }),
			source: destination.storage,
		});
		this.explicitlySelectedCustomizationMigrationTargets.add(key);
		this.renderCustomizationMigrationDashboardState();
	}

	private isMigrationCategoryEnabled(category: ICustomizationMigrationCategory): boolean {
		if (this.configurationService.getValue<boolean>(category.enablementSetting) !== true) {
			return false;
		}
		const modifiedSettingIds = category.getModifiedSettingIds?.(this.configurationService);
		return modifiedSettingIds === undefined || modifiedSettingIds.length > 0;
	}

	private getEnabledMigrationCategories(): readonly ICustomizationMigrationCategory[] {
		return CUSTOMIZATION_MIGRATION_CATEGORIES.filter(category => this.isMigrationCategoryEnabled(category));
	}

	private async resolveCustomizationMigrationTargetFolders(
		customizations: readonly MigratableConfiguration[],
		availableSourceFolders: ReadonlyMap<PromptsType, readonly ICustomizationSourceFolder[]>,
		sessionResource: URI,
	): Promise<CustomizationMigrationTargetFolders | undefined> {
		const requiredStorageByTargetType = new Map<PromptsType, Set<PromptsStorage>>();
		for (const customization of customizations) {
			const targetType = getCustomizationMigrationTargetType(customization);
			const storages = requiredStorageByTargetType.get(targetType) ?? new Set<PromptsStorage>();
			storages.add(customization.storage);
			requiredStorageByTargetType.set(targetType, storages);
		}

		const targetFolders = new Map<PromptsType, ReadonlyMap<PromptsStorage, ICustomizationSourceFolder>>();
		const selectedDestinationGroupIds = new Map<PromptsStorage, string>();
		for (const [targetType, requiredStorages] of requiredStorageByTargetType) {
			const availableFolders = availableSourceFolders.get(targetType) ?? [];
			if (!this.isCustomizationMigrationSessionActive(sessionResource)) {
				return undefined;
			}
			const foldersByStorage = new Map<PromptsStorage, ICustomizationSourceFolder>();
			for (const storage of requiredStorages) {
				const matchingFolders = this.getCustomizationMigrationFolders(targetType, storage, availableFolders);
				const selectedFolder = this.selectedCustomizationMigrationTargets.get(this.getCustomizationMigrationTargetKey(targetType, storage));
				if (matchingFolders.length === 0 && !selectedFolder) {
					this.showMissingMigrationTargetFolderNotification(targetType, storage, sessionResource);
					return undefined;
				}

				const selectedDestinationGroupId = selectedDestinationGroupIds.get(storage);
				const foldersAtSelectedDestination = selectedDestinationGroupId
					? matchingFolders.filter(folder => folder.destinationGroupId === selectedDestinationGroupId)
					: [];
				let targetFolder = selectedFolder;
				if (targetFolder?.destinationGroupId) {
					selectedDestinationGroupIds.set(storage, targetFolder.destinationGroupId);
				} else if (foldersAtSelectedDestination.length === 1) {
					targetFolder = foldersAtSelectedDestination[0];
				} else if (!targetFolder && matchingFolders.length === 1) {
					targetFolder = matchingFolders[0];
				} else if (!targetFolder) {
					targetFolder = await this.pickCustomizationMigrationTargetFolder(matchingFolders, targetType, requiredStorageByTargetType.size > 1);
					if (targetFolder?.destinationGroupId) {
						selectedDestinationGroupIds.set(storage, targetFolder.destinationGroupId);
					}
				}
				if (!targetFolder || !this.isCustomizationMigrationSessionActive(sessionResource)) {
					return undefined;
				}
				foldersByStorage.set(storage, targetFolder);
			}
			targetFolders.set(targetType, foldersByStorage);
		}
		return targetFolders;
	}

	private isCustomizationMigrationSessionActive(sessionResource: URI): boolean {
		return isEqual(sessionResource, this.harnessService.activeSessionResource.get());
	}

	private showMissingMigrationTargetFolderNotification(targetType: PromptsType, storage: PromptsStorage, sessionResource: URI): void {
		const targetLabel = targetType === PromptsType.skill
			? localize('migrationSkillFolderType', "skills")
			: targetType === PromptsType.agent
				? localize('migrationAgentFolderType', "agents")
				: localize('migrationInstructionsFolderType', "instructions");
		const harnessLabel = this.getActiveHarnessLabel();
		if (isUntitledChatSession(sessionResource)) {
			const message = storage === PromptsStorage.local
				? localize(
					'migrationWorkspaceTargetNeedsSession',
					"{0} needs an active session before it can report a writable {1} folder for this workspace. Start a new session, send a message, then try the migration again.",
					harnessLabel,
					targetLabel,
				)
				: localize(
					'migrationUserTargetNeedsSession',
					"{0} needs an active session before it can report a writable {1} folder for your user profile. Start a new session, send a message, then try the migration again.",
					harnessLabel,
					targetLabel,
				);
			this.notificationService.prompt(Severity.Error, message, [{
				label: localize('startNewHarnessSession', "Start new session"),
				run: () => this.openMigrationHarnessSession(sessionResource),
			}]);
			return;
		}

		const provider = this.harnessService.findHarnessById(getChatSessionType(sessionResource))?.itemProvider;
		const readiness: CustomizationSourceFolderReadiness = provider?.getSourceFolderReadiness?.(sessionResource) ?? 'ready';
		if (readiness !== 'ready') {
			const message = readiness === 'loading'
				? storage === PromptsStorage.local
					? localize('migrationWorkspaceTargetLoading', "{0} is still loading writable {1} folders for this workspace. Wait for the session to finish starting, then try again.", harnessLabel, targetLabel)
					: localize('migrationUserTargetLoading', "{0} is still loading writable {1} folders for your user profile. Wait for the session to finish starting, then try again.", harnessLabel, targetLabel)
				: storage === PromptsStorage.local
					? localize('migrationWorkspaceTargetUnavailable', "Could not load writable {0} folders from {1} for this workspace. Check the active agent connection, then try again.", targetLabel, harnessLabel)
					: localize('migrationUserTargetUnavailable', "Could not load writable {0} folders from {1} for your user profile. Check the active agent connection, then try again.", targetLabel, harnessLabel);
			this.notificationService.prompt(Severity.Error, message, [{
				label: localize('retryMigrationDestinations', "Retry"),
				run: () => this.refreshCustomizationMigrationInfo(),
			}]);
			return;
		}

		const message = storage === PromptsStorage.local
			? localize('migrationWorkspaceTargetUnsupported', "{0} does not provide a writable {1} folder for this workspace. Select a different agent target or configure a supported destination before migrating.", harnessLabel, targetLabel)
			: localize('migrationUserTargetUnsupported', "{0} does not provide a writable {1} folder for your user profile. Select a different agent target or configure a supported destination before migrating.", harnessLabel, targetLabel);
		this.notificationService.error(message);
	}

	private async openMigrationHarnessSession(sessionResource: URI): Promise<void> {
		if (!await this.closeCustomizationEditor()) {
			return;
		}
		const sessionType = getChatSessionType(sessionResource);
		if (this.workspaceService.isSessionsWindow) {
			const provider = isRemoteAgentHostSessionType(sessionType) ? undefined : parseAgentHostHarness(sessionType);
			await this.commandService.executeCommand(
				NEW_SESSION_IN_AGENTS_WINDOW_COMMAND_ID,
				...(provider ? [{ agentHostProvider: provider }] : []),
			);
			return;
		}
		await this.commandService.executeCommand(`workbench.action.chat.openNewSessionSidebar.${sessionType}`);
	}

	private async pickCustomizationMigrationTargetFolder(sourceFolders: readonly ICustomizationSourceFolder[], targetType: PromptsType, selectsMultipleTypes: boolean): Promise<ICustomizationSourceFolder | undefined> {
		const picks: IMigrationTargetQuickPickItem[] = this.sortCustomizationMigrationFolders(sourceFolders).map(folder => ({
			label: folder.label,
			description: this.getCustomizationMigrationFolderPickDescription(folder, this.labelService.getUriLabel(folder.uri, { relative: true })),
			folder,
		}));

		const selected = await this.quickInputService.pick(picks, {
			canPickMany: false,
			placeHolder: this.getMigrationTargetFolderPlaceholder(targetType, selectsMultipleTypes),
			matchOnDescription: true,
		});
		return selected?.folder;
	}

	private sortCustomizationMigrationFolders(folders: readonly ICustomizationSourceFolder[]): readonly ICustomizationSourceFolder[] {
		return [...folders].sort((first, second) =>
			Number(this.isRecommendedCustomizationMigrationFolder(second)) - Number(this.isRecommendedCustomizationMigrationFolder(first))
		);
	}

	private getCustomizationMigrationFolders(
		type: PromptsType,
		storage: PromptsStorage,
		availableFolders: readonly ICustomizationSourceFolder[] = this.customizationMigrationTargetFoldersByType.get(type) ?? [],
	): readonly ICustomizationSourceFolder[] {
		return this.sortCustomizationMigrationFolders(availableFolders.filter(folder =>
			folder.source === storage
			&& !(type === PromptsType.skill && storage === PromptsStorage.local && basename(dirname(folder.uri)).toLowerCase() === '.claude')
		));
	}

	private isRecommendedCustomizationMigrationFolder(folder: ICustomizationSourceFolder): boolean {
		const root = basename(dirname(folder.uri)).toLowerCase();
		return root === (folder.source === PromptsStorage.local ? '.github' : '.copilot');
	}

	private getCustomizationMigrationFolderPickDescription(folder: ICustomizationSourceFolder, description: string): string {
		return this.isRecommendedCustomizationMigrationFolder(folder)
			? localize('recommendedCustomizationMigrationFolder', "{0} (Recommended)", description)
			: description;
	}

	private getMigrationTargetFolderPlaceholder(targetType: PromptsType, selectsMultipleTypes: boolean): string {
		if (selectsMultipleTypes) {
			return localize('migrationPickCustomizationFolder', "Select a destination for the migrated customizations");
		}
		switch (targetType) {
			case PromptsType.skill:
				return localize('migrationPickSkillFolder', "Select a destination folder for migrated skills");
			case PromptsType.agent:
				return localize('migrationPickAgentFolder', "Select a destination folder for migrated agents");
			default:
				return localize('migrationPickInstructionsFolder', "Select a destination folder for migrated instructions");
		}
	}

	private getCustomizationMigrationFolderLabel(folder: ICustomizationSourceFolder): string {
		const useSourceLabel = folder.label.startsWith('~') || (folder.source === PromptsStorage.local && folder.label.startsWith('.'));
		let label = useSourceLabel
			? folder.label
			: this.labelService.getUriLabel(folder.uri, { relative: folder.source === PromptsStorage.local });
		const folderName = basename(folder.uri);
		const normalizedLabel = label.replaceAll('\\', '/');
		if (useSourceLabel && normalizedLabel.split('/').at(-1) !== folderName) {
			const separator = label.includes('\\') ? '\\' : '/';
			label = `${label}${separator}${folderName}`;
		}
		return label;
	}

	private getCustomizationMigrationDestinationLabel(folders: readonly ICustomizationSourceFolder[]): string | undefined {
		const seen = new ResourceSet();
		const uniqueFolders = folders.filter(folder => {
			if (seen.has(folder.uri)) {
				return false;
			}
			seen.add(folder.uri);
			return true;
		});
		if (uniqueFolders.length === 0) {
			return undefined;
		}
		const commonLabel = uniqueFolders[0].label;
		if (commonLabel && uniqueFolders.every(folder => folder.label === commonLabel)) {
			return commonLabel;
		}
		const labelParent = dirnamePath(uniqueFolders[0].label);
		if (labelParent !== '.' && uniqueFolders.every(folder => dirnamePath(folder.label) === labelParent)) {
			return labelParent;
		}
		let destination = uniqueFolders[0].uri;
		if (uniqueFolders.length > 1) {
			const commonParent = dirname(destination);
			if (!uniqueFolders.every(folder => isEqual(dirname(folder.uri), commonParent))) {
				return undefined;
			}
			destination = commonParent;
		}
		return this.labelService.getUriLabel(destination);
	}

	private isPromptsSection(section: AICustomizationManagementSection | undefined): section is AICustomizationManagementSection {
		return section === AICustomizationManagementSection.Agents ||
			section === AICustomizationManagementSection.Skills ||
			section === AICustomizationManagementSection.Instructions ||
			section === AICustomizationManagementSection.Prompts ||
			section === AICustomizationManagementSection.Hooks;
	}

	private getCurrentDetailBaseOrigin(): CustomizationDetailBaseOrigin {
		if (this.viewMode === 'migration') {
			return { kind: 'migration' };
		}
		if (this.selectedSection !== undefined) {
			return { kind: 'section', section: this.selectedSection };
		}
		return { kind: 'discover' };
	}

	private getDetailOriginLabel(origin: CustomizationDetailOrigin | undefined): string {
		if (!origin || origin.kind === 'discover') {
			return localize('backToCustomizationDiscovery', "Back to Browse");
		}
		if (origin.kind === 'migration') {
			return localize('backToCustomizationMigrations', "Back to migrations");
		}
		if (origin.kind === 'pluginDetail') {
			return localize('backToPluginDetail', "Back to plugin details");
		}
		const sectionLabel = this.allSections.find(section => section.id === origin.section)?.label;
		return sectionLabel
			? localize('backToCustomizationSection', "Back to {0}", sectionLabel)
			: localize('backToList', "Back to list");
	}

	private async restoreDetailOrigin(origin: CustomizationDetailOrigin | undefined, preserveFocus?: boolean): Promise<void> {
		if (!origin || origin.kind === 'discover') {
			this.viewMode = 'list';
			this.selectedSection = undefined;
			this.sectionContextKey.set('');
			this.storageService.remove(AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY, StorageScope.PROFILE);
			this.welcomePage?.reset(preserveFocus);
			this.updateContentVisibility();
			this.ensureSectionsListReflectsActiveSection(undefined);
			if (this.dimension) {
				this.layout(this.dimension);
			}
			if (!preserveFocus) {
				if (origin?.marketplaceOrigin) {
					this.welcomePage?.restoreMarketplaceItemFocus(origin.marketplaceOrigin);
				} else {
					this.welcomePage?.focus();
				}
			}
			return;
		}

		if (origin.kind === 'migration') {
			this.viewMode = 'migration';
			this.updateContentVisibility();
			this.renderCustomizationMigrationDashboardState();
			void this.refreshCustomizationMigrationInfo();
			if (this.dimension) {
				this.layout(this.dimension);
			}
			if (!preserveFocus) {
				this.migrationDashboard?.focus();
			}
			return;
		}

		if (origin.kind === 'pluginDetail') {
			// The active session's harness may have changed while the plugin's customization was shown.
			const item = isHarnessPluginDetailInput(origin.item) ? this.pluginListWidget?.resolveInstalledPluginDetailInput(origin.item) : this.pluginListWidget?.resolveMarketplacePluginDetailInput(origin.item);
			if (item) {
				await this.showEmbeddedPluginDetail(item, origin.origin, preserveFocus);
			} else {
				await this.restoreDetailOrigin(origin.origin, preserveFocus);
			}
			return;
		}

		this.viewMode = 'list';
		this.updateContentVisibility();
		this.selectSection(origin.section, { preserveFocus });
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (!preserveFocus) {
			if (this.isPromptsSection(origin.section)) {
				this.listWidget?.focusSearch();
			} else if (origin.section === AICustomizationManagementSection.McpServers) {
				this.mcpListWidget?.focusSearch();
			} else if (origin.section === AICustomizationManagementSection.Plugins) {
				this.pluginListWidget?.focusSearch();
			} else if (origin.section === AICustomizationManagementSection.Tools) {
				this.toolsListWidget?.focusSearch();
			}
		}
	}

	//#region Section Counts

	/**
	 * Updates the count for a specific section and re-renders the sidebar.
	 */
	private updateSectionCount(sectionId: AICustomizationManagementSection, count: number): void {
		const section = this.sections.find(s => s.id === sectionId);
		if (!section || section.count === count) {
			return;
		}
		section.count = count;
		// Re-splice the sections list to trigger re-render
		this.sectionsList.splice(0, this.sectionsList.length, this.sections);
		this.ensureSectionsListReflectsActiveSection();
	}

	/**
	 * Shows the badges that sections register on their navigation entries while the sections are visible.
	 */
	private registerSectionBadges(): void {
		const visibleBadges = observeVisibleSectionBadges({
			instantiationService: this.instantiationService,
			harnessService: this.harnessService,
			workspaceService: this.workspaceService,
			configurationService: this.configurationService,
		});
		this.editorDisposables.add(autorun(reader => {
			const badges = new Map(visibleBadges.read(reader).map(({ section, badge }) => [section, badge]));
			for (const section of this.workspaceService.managementSections) {
				this.updateSectionBadge(section, badges.get(section));
			}
		}));
	}

	/**
	 * Updates the badge of a section, which also applies when the visible sections are rebuilt, and re-renders the sidebar.
	 */
	private updateSectionBadge(sectionId: AICustomizationManagementSection, badge: string | undefined): void {
		if (badge === undefined) {
			this.sectionBadges.delete(sectionId);
		} else {
			this.sectionBadges.set(sectionId, badge);
		}
		const section = this.sections.find(s => s.id === sectionId);
		if (!section || section.badge === badge) {
			return;
		}
		section.badge = badge;
		if (this.sectionsList) {
			this.sectionsList.splice(0, this.sectionsList.length, this.sections);
			this.ensureSectionsListReflectsActiveSection();
		}
	}

	//#endregion

	/**
	 * Opens Discover with fresh filters and optionally applies a search query.
	 */
	public showDiscover(searchQuery?: string): void {
		this.showWelcomePage({ resetFilters: true });
		if (searchQuery !== undefined) {
			this.setSearchQuery(searchQuery);
		}
	}

	/**
	 * Navigates to the welcome page (no section selected).
	 */
	public showWelcomePage(options?: { resetFilters?: boolean; preserveFocus?: boolean }): void {
		this.pluginMarketplacesVisible = false;
		if (this.viewMode === 'marketplaceDetail') {
			this.goBackFromMarketplaceDetail(options?.preserveFocus);
		}
		if (this.viewMode === 'editor') {
			this.goBackToList(options?.preserveFocus);
		}
		if (this.viewMode === 'migration') {
			this.viewMode = 'list';
		}
		if (this.viewMode === 'mcpDetail') {
			this.goBackFromMcpDetail(options?.preserveFocus);
		}
		if (this.viewMode === 'connectorDetail') {
			this.goBackFromConnectorDetail(options?.preserveFocus);
		}
		if (this.viewMode === 'pluginDetail') {
			this.goBackFromPluginDetail(options?.preserveFocus);
		}
		this.selectedSection = undefined;
		this.sectionContextKey.set('');

		// Clear persisted section so welcome shows next time
		this.storageService.remove(AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY, StorageScope.PROFILE);

		if (options?.resetFilters) {
			this.welcomePage?.resetFilters();
		}
		this.welcomePage?.reset(options?.preserveFocus);
		this.updateContentVisibility();
		this.ensureSectionsListReflectsActiveSection(undefined);
		if (!options?.preserveFocus) {
			this.welcomePage?.focus();
		}
	}

	private async createCustomization(section: AICustomizationManagementSection): Promise<void> {
		this.selectSection(section);
		// Keep the section's disabled-state explanation visible instead of opening its creation flow.
		if (section === AICustomizationManagementSection.Plugins && this.configurationService.getValue(ChatConfiguration.PluginsEnabled) === false
			|| section === AICustomizationManagementSection.McpServers && this.configurationService.getValue(mcpAccessConfig) === McpAccessValue.None) {
			return;
		}
		if (section === AICustomizationManagementSection.McpServers) {
			await this.mcpListWidget?.addServer();
			return;
		}

		await this.listWidgetSectionLoad;
		if (this.selectedSection !== section) {
			return;
		}
		const actions = section === AICustomizationManagementSection.Plugins
			? this.pluginListWidget?.getAddActions() ?? []
			: this.listWidget.getCreateActions();
		const action = actions.length === 1 && actions[0].enabled !== false ? actions[0] : (await this.quickInputService.pick(
			actions.map(action => ({ label: action.label, disabled: action.enabled === false, action })),
			{ placeHolder: localize('chooseCustomizationCreationAction', "Choose how to add a customization") },
		))?.action;
		if (action && action.enabled !== false && this.selectedSection === section) {
			await action.run();
		}
	}

	private selectSection(section: AICustomizationManagementSection, options?: { showMarketplace?: boolean; marketplaceSourceId?: string; preserveFocus?: boolean }): void {
		if (this.showMarketplaceInDiscover(section, options)) {
			return;
		}
		if (this.selectedSection === section && !options?.showMarketplace) {
			this.ensureSectionsListReflectsActiveSection(section);
			return;
		}
		this.pluginMarketplacesVisible = false;

		this.telemetryService.publicLog2<CustomizationEditorSectionChangedEvent, CustomizationEditorSectionChangedClassification>('chatCustomizationEditor.sectionChanged', {
			section,
		});

		if (this.viewMode === 'marketplaceDetail') {
			this.goBackFromMarketplaceDetail(options?.preserveFocus);
		}
		if (this.viewMode === 'editor') {
			this.goBackToList(options?.preserveFocus);
		}
		if (this.viewMode === 'migration') {
			this.viewMode = 'list';
		}
		if (this.viewMode === 'mcpDetail') {
			this.goBackFromMcpDetail(options?.preserveFocus);
		}
		if (this.viewMode === 'connectorDetail') {
			this.goBackFromConnectorDetail(options?.preserveFocus);
		}
		if (this.viewMode === 'pluginDetail') {
			this.goBackFromPluginDetail(options?.preserveFocus);
		}
		this.selectedSection = section;
		this.sectionContextKey.set(section);

		// Persist selection
		this.storageService.store(AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY, section, StorageScope.PROFILE, StorageTarget.USER);

		// Update content visibility
		this.updateContentVisibility();

		// Load items for the new section (only for prompts-based sections)
		this.listWidgetSectionLoad = Promise.resolve();
		if (this.isPromptsSection(section)) {
			this.listWidgetSectionLoad = this.listWidget.setSection(section);
		}

		// Re-layout after visibility change so the newly-visible widget can
		// measure its flex-computed container height correctly. Without this,
		// a widget that was previously hidden (offsetHeight === 0) keeps its
		// stale listContainer height and clips items at the bottom.
		if (this.dimension) {
			this.layout(this.dimension);
		}

		this.ensureSectionsListReflectsActiveSection(section);

		// Activate marketplace browse mode if requested
		if (options?.showMarketplace) {
			if (section === AICustomizationManagementSection.Plugins) {
				this.pluginListWidget?.showBrowseMarketplace();
			}
		}

		// Move focus to the search input so keyboard users can immediately
		// filter without extra Tab traversal (parity with mouse-click flow).
		if (!options?.preserveFocus) {
			this.focusSectionContent(section);
		}
	}

	/**
	 * Moves focus to the search input of the given section, or into its widget for contributed sections.
	 */
	private focusSectionContent(section: AICustomizationManagementSection): void {
		if (section === AICustomizationManagementSection.McpServers) {
			this.mcpListWidget?.focusSearch();
		} else if (section === AICustomizationManagementSection.Plugins) {
			if (this.pluginMarketplacesVisible) {
				this.pluginMarketplacesWidget?.focus();
			} else {
				this.pluginListWidget?.focusSearch();
			}
		} else if (section === AICustomizationManagementSection.Models) {
			this.modelsWidget?.focusSearch();
		} else if (section === AICustomizationManagementSection.Tools) {
			this.toolsListWidget?.focusSearch();
		} else if (this.contributedSectionContainers.has(section)) {
			this.ensureContributedSectionWidget(section)?.focus?.();
		} else {
			this.listWidget?.focusSearch();
		}
	}

	private ensureSectionsListReflectsActiveSection(section: AICustomizationManagementSection | undefined = this.selectedSection): void {
		if (!this.sectionsList) {
			return;
		}

		if (section === undefined) {
			// Welcome page — deselect all
			this.sectionsList.setSelection([]);
			this.sectionsList.setFocus([]);
			return;
		}

		const index = this.sections.findIndex(s => s.id === section);
		if (index < 0) {
			return;
		}

		const selection = this.sectionsList.getSelection();
		if (selection.length !== 1 || selection[0] !== index) {
			this.sectionsList.setSelection([index]);
		}

		const focus = this.sectionsList.getFocus();
		if (focus.length !== 1 || focus[0] !== index) {
			this.sectionsList.setFocus([index]);
		}
	}

	private updateContentVisibility(): void {
		this.contentNavigationGeneration++;
		// Navigating cancels an installation that is being configured.
		this.mcpInstallPage.clear();
		const isEditorMode = this.viewMode === 'editor';
		const isMigrationMode = this.viewMode === 'migration';
		const isMarketplaceDetailMode = this.viewMode === 'marketplaceDetail';
		const isMcpDetailMode = this.viewMode === 'mcpDetail';
		const isConnectorDetailMode = this.viewMode === 'connectorDetail';
		const isPluginDetailMode = this.viewMode === 'pluginDetail';
		const isDetailMode = isMarketplaceDetailMode || isMcpDetailMode || isConnectorDetailMode || isPluginDetailMode;
		const isWelcome = this.selectedSection === undefined;
		const isPromptsSection = this.selectedSection !== undefined && this.isPromptsSection(this.selectedSection);
		const isModelsSection = this.selectedSection === AICustomizationManagementSection.Models;
		const isMcpSection = this.selectedSection === AICustomizationManagementSection.McpServers;
		const isPluginsSection = this.selectedSection === AICustomizationManagementSection.Plugins;
		const isToolsSection = this.selectedSection === AICustomizationManagementSection.Tools;

		if (this.welcomePage) {
			const welcomeVisible = isWelcome && !isEditorMode && !isMigrationMode && !isDetailMode;
			this.welcomePage.container.style.display = welcomeVisible ? '' : 'none';
			this.welcomePage.setVisible(this.isVisible() && welcomeVisible);
			this.homeButton?.classList.toggle('selected', welcomeVisible);
			if (welcomeVisible) {
				this.homeButton?.setAttribute('aria-current', 'page');
			} else {
				this.homeButton?.removeAttribute('aria-current');
			}
		}
		if (this.promptsContentContainer) {
			this.promptsContentContainer.style.display = !isEditorMode && !isMigrationMode && !isDetailMode && isPromptsSection ? '' : 'none';
		}
		if (this.migrationContentContainer) {
			this.migrationContentContainer.style.display = isMigrationMode ? '' : 'none';
		}
		if (this.migrationShortcutButton) {
			this.migrationShortcutButton.classList.toggle('selected', isMigrationMode);
			if (isMigrationMode) {
				this.migrationShortcutButton.setAttribute('aria-current', 'page');
			} else {
				this.migrationShortcutButton.removeAttribute('aria-current');
			}
		}
		if (this.modelsContentContainer) {
			this.modelsContentContainer.style.display = !isEditorMode && !isMigrationMode && !isDetailMode && isModelsSection ? '' : 'none';
		}
		if (this.mcpContentContainer) {
			this.mcpContentContainer.style.display = !isEditorMode && !isMigrationMode && !isDetailMode && isMcpSection ? '' : 'none';
		}
		this.mcpListWidget?.setVisible(!isEditorMode && !isMigrationMode && !isDetailMode && isMcpSection);
		if (this.mcpDetailContainer) {
			this.mcpDetailContainer.style.display = isMcpDetailMode ? '' : 'none';
		}
		if (this.connectorDetailContainer) {
			this.connectorDetailContainer.style.display = isConnectorDetailMode ? '' : 'none';
		}
		if (this.marketplaceDetailContainer) {
			this.marketplaceDetailContainer.style.display = isMarketplaceDetailMode ? '' : 'none';
		}
		if (this.pluginContentContainer) {
			this.pluginContentContainer.style.display = !isEditorMode && !isMigrationMode && !isDetailMode && isPluginsSection ? '' : 'none';
		}
		const pluginsVisible = !isEditorMode && !isMigrationMode && !isDetailMode && isPluginsSection;
		if (this.pluginListWidget) {
			this.pluginListWidget.element.style.display = pluginsVisible && !this.pluginMarketplacesVisible ? '' : 'none';
			this.pluginListWidget.setVisible(pluginsVisible && !this.pluginMarketplacesVisible);
		}
		this.pluginMarketplacesWidget?.setVisible(pluginsVisible && this.pluginMarketplacesVisible);
		if (this.pluginDetailContainer) {
			this.pluginDetailContainer.style.display = isPluginDetailMode ? '' : 'none';
		}
		if (this.toolsContentContainer) {
			this.toolsContentContainer.style.display = !isEditorMode && !isMigrationMode && !isDetailMode && isToolsSection ? '' : 'none';
		}
		for (const [section, container] of this.contributedSectionContainers) {
			const visible = !isEditorMode && !isMigrationMode && !isDetailMode && this.selectedSection === section && this.isContributedSectionEnabled(section);
			container.style.display = visible ? '' : 'none';
			if (visible) {
				this.ensureContributedSectionWidget(section);
			}
			this.contributedSectionWidgets.get(section)?.setVisible?.(visible && this.isVisible());
		}
		if (this.editorContentContainer) {
			this.editorContentContainer.style.display = isEditorMode ? '' : 'none';
		}

		// Render and layout models widget when switching to it
		if (isModelsSection && this.modelsWidget) {
			this.modelsWidget.render();
			if (this.dimension) {
				this.layout(this.dimension);
			}
		}
	}

	private ensureContributedSectionWidget(section: AICustomizationManagementSection): IAICustomizationManagementSectionWidget | undefined {
		if (!this.isContributedSectionEnabled(section)) {
			return undefined;
		}
		const existing = this.contributedSectionWidgets.get(section);
		if (existing) {
			return existing;
		}
		const contribution = aiCustomizationManagementSectionRegistry.get(section, this.harnessService.activeHarness.get());
		const container = this.contributedSectionContainers.get(section);
		if (!contribution || !container) {
			return undefined;
		}
		const widget = contribution.create(this.instantiationService, container, this.group);
		this.contributedSectionWidgets.set(section, widget);
		widget.setCloseCustomizationEditor?.(() => this.closeCustomizationEditor());
		const disposables = new DisposableStore();
		disposables.add(widget);
		this.contributedSectionWidgetDisposables.set(section, disposables);
		this.editorDisposables.add(disposables);
		if (widget.onDidChangeItemCount) {
			disposables.add(widget.onDidChangeItemCount(count => this.updateSectionCount(section, count)));
		}
		widget.fireItemCount?.();
		widget.setVisible?.(this.isVisible() && this.viewMode === 'list' && this.selectedSection === section);
		if (this.dimension) {
			widget.layout?.(this.dimension);
		}
		return widget;
	}

	private disposeContributedSectionWidget(section: AICustomizationManagementSection): void {
		const disposables = this.contributedSectionWidgetDisposables.get(section);
		if (disposables) {
			this.editorDisposables.delete(disposables);
			this.contributedSectionWidgetDisposables.delete(section);
		}
		this.contributedSectionWidgets.delete(section);
		this.contributedSectionContainers.get(section)?.replaceChildren();
	}

	private initializeContributedSectionWidgets(): void {
		for (const section of this.workspaceService.managementSections) {
			const contribution = aiCustomizationManagementSectionRegistry.get(section, this.harnessService.activeHarness.get());
			if (contribution?.initializeOnEditorOpen) {
				this.ensureContributedSectionWidget(section);
			}
		}
	}

	getActiveSectionWidget(): IAICustomizationManagementSectionWidget | undefined {
		return this.viewMode === 'list' && this.selectedSection !== undefined && this.isContributedSectionEnabled(this.selectedSection)
			? this.contributedSectionWidgets.get(this.selectedSection)
			: undefined;
	}

	getWelcomePage(): AICustomizationWelcomePage | undefined {
		return (this.viewMode === 'list' || this.viewMode === 'marketplaceDetail' || this.marketplaceDetailOrigin !== undefined) && this.selectedSection === undefined ? this.welcomePage : undefined;
	}

	isCustomizationDiscoveryDetailVisible(): boolean {
		return this.viewMode === 'marketplaceDetail' || this.marketplaceDetailOrigin !== undefined;
	}

	getCustomizationDiscoveryAccessibilityContent(): string {
		const contributedContent = this.selectedSection
			? this.contributedSectionWidgets.get(this.selectedSection)?.getAccessibilityContent?.()
			: undefined;
		if (contributedContent !== undefined) {
			return contributedContent;
		}
		return this.isCustomizationDiscoveryDetailVisible()
			? this.embeddedMarketplaceDetail?.getAccessibilityContent() ?? ''
			: this.welcomePage?.getAccessibilityContent() ?? '';
	}

	/**
	 * Creates a new customization using the AI-guided flow.
	 */
	private async createNewItemWithAI(type: PromptsType, workspaceFolder?: URI): Promise<void> {
		this.telemetryService.publicLog2<CustomizationEditorCreateItemEvent, CustomizationEditorCreateItemClassification>('chatCustomizationEditor.createItem', {
			section: this.selectedSection ?? 'welcome',
			promptType: type,
			creationMode: 'ai',
			target: 'workspace',
		});
		if (this.input) {
			this.group.closeEditor(this.input);
		}
		await this.workspaceService.generateCustomization(type, workspaceFolder);
	}

	/**
	 * Creates a new prompt file and opens it in the embedded editor.
	 */
	private async createNewItemManual(type: PromptsType, target: 'local' | 'user' | 'workspace-root', rootFileName?: string, workspaceFolder?: URI): Promise<void> {
		this.telemetryService.publicLog2<CustomizationEditorCreateItemEvent, CustomizationEditorCreateItemClassification>('chatCustomizationEditor.createItem', {
			section: this.selectedSection ?? 'welcome',
			promptType: type,
			creationMode: 'manual',
			target: target === 'workspace-root' ? 'workspace' : target,
		});

		// Handle workspace-root files (e.g. AGENTS.md or CLAUDE.md at project root).
		// rootFileName is passed from rootFileShortcuts; falls back to
		// the section override's rootFile, then AGENTS.md as the default.
		if (target === 'workspace-root') {
			const projectRoot = workspaceFolder ?? this.workspaceService.getActiveProjectRoot();
			if (!projectRoot) {
				return;
			}
			const override = this.selectedSection ? this.harnessService.getActiveDescriptor().sectionOverrides?.get(this.selectedSection) : undefined;
			const fileName = rootFileName ?? override?.rootFile ?? AGENT_MD_FILENAME;
			const fileUri = URI.joinPath(projectRoot, fileName);
			if (await this.fileService.exists(fileUri)) {
				// File already exists — just open it
				await this.showEmbeddedEditor(fileUri, fileName, PromptsType.instructions, PromptsStorage.local, true);
			} else {
				await this.fileService.createFile(fileUri);
				await this.showEmbeddedEditor(fileUri, fileName, PromptsType.instructions, PromptsStorage.local, true);
			}
			this.listWidget.refresh();
			return;
		}

		if (type === PromptsType.hook) {
			const preferredStorage = target === 'user' ? PromptsStorage.user : PromptsStorage.local;
			const isWorkspace = preferredStorage === PromptsStorage.local;
			await this.instantiationService.invokeFunction(createCopilotHook, {
				storage: preferredStorage,
				projectRoot: workspaceFolder ?? this.workspaceService.getActiveProjectRoot(),
				openEditor: async (resource, selection) => {
					await this.showEmbeddedEditor(resource, basename(resource), PromptsType.hook, preferredStorage, isWorkspace);
					if (selection) {
						const range = new Range(selection.startLineNumber, selection.startColumn, selection.endLineNumber ?? selection.startLineNumber, selection.endColumn ?? selection.startColumn);
						this.embeddedEditor?.setSelection(range);
						this.embeddedEditor?.revealRangeInCenter(range);
					}
				},
			});
			this.listWidget.refresh();
			return;
		}
		const sessionResource = this.harnessService.activeSessionResource.get();
		const picker = this.instantiationService.createInstance(CustomizationLocationPicker);
		const targetDir = await picker.resolveTargetDirectoryWithPicker(
			sessionResource,
			type,
			target,
			workspaceFolder,
		);
		if (targetDir === null) {
			return; // User cancelled the picker
		}

		if (targetDir === undefined) {
			// targetDir may be undefined when no matching folder exists for the
			// requested storage type (e.g. skills have no user-storage folder).
			await this.instantiationService.invokeFunction(showNoFoldersDialog, type);
			return;
		}

		// When the active harness overrides the file extension (e.g. Claude
		// rules use .md instead of .instructions.md), pass it through so the
		// name picker and file creation use the correct extension.
		const override = this.selectedSection ? this.harnessService.getActiveDescriptor().sectionOverrides?.get(this.selectedSection) : undefined;

		const options: INewPromptOptions = {
			targetFolder: targetDir,
			targetStorage: target === AICustomizationSources.user ? PromptsStorage.user : PromptsStorage.local,
			fileExtension: override?.fileExtension,
			openFile: async (uri) => {
				const isWorkspace = target === AICustomizationSources.local;
				await this.showEmbeddedEditor(uri, basename(uri), type, target, isWorkspace);
				return this.embeddedEditor;
			},
		};

		let commandId: string;
		switch (type) {
			case PromptsType.prompt: commandId = NEW_PROMPT_COMMAND_ID; break;
			case PromptsType.instructions: commandId = NEW_INSTRUCTIONS_COMMAND_ID; break;
			case PromptsType.agent: commandId = NEW_AGENT_COMMAND_ID; break;
			case PromptsType.skill: commandId = NEW_SKILL_COMMAND_ID; break;
			default: return;
		}

		await this.commandService.executeCommand(commandId, options);
		this.listWidget.refresh();
	}

	override updateStyles(): void {
		// The modal provides its own panel chrome, so the split view separator
		// is intentionally hidden here regardless of theme.
		this.splitView?.style({ separatorBorder: Color.transparent });
	}

	override async setInput(input: AICustomizationManagementEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		// On (re)open, clear any override so the root comes from the default source
		this.workspaceService.clearOverrideProjectRoot();

		this.inEditorContextKey.set(true);
		this.sectionContextKey.set(this.selectedSection ?? '');

		input.setSaveHandler(() => this.handleSave());

		if (isCustomizationMarketplaceValueFromDefault(this.configurationService)) {
			logSettingExperimentTrigger(this.telemetryService, CustomizationMarketplaceConfiguration.MarketplaceEnabled);
		}
		this.telemetryService.publicLog2<CustomizationEditorOpenedEvent, CustomizationEditorOpenedClassification>('chatCustomizationEditor.opened', {
			section: this.selectedSection ?? 'welcome',
		});

		await super.setInput(input, options, context, token);
		const targetLabels = this.workspaceService.activeTargetLabels?.get();
		input.setTargetLabels(
			targetLabels?.harness ?? this.getActiveHarnessLabel(),
			targetLabels?.workspace ?? this.workspaceService.activeProjectLabel.get(),
			targetLabels?.environment,
		);
		if (!token.isCancellationRequested) {
			this.initializeContributedSectionWidgets();
			if (this.selectedSection && this.isContributedSectionEnabled(this.selectedSection)) {
				this.ensureContributedSectionWidget(this.selectedSection);
			}
			this.welcomePage?.setVisible(this.isVisible() && this.viewMode === 'list' && this.selectedSection === undefined);
			for (const [section, widget] of this.contributedSectionWidgets) {
				widget.setVisible?.(this.isVisible() && this.viewMode === 'list' && this.selectedSection === section && this.isContributedSectionEnabled(section));
			}
			void this.refreshCustomizationMigrationInfo();
		}

		if (this.dimension) {
			this.layout(this.dimension);
		}
	}

	override clearInput(): void {
		const input = this.input;
		if (input instanceof AICustomizationManagementEditorInput) {
			input.setSaveHandler(undefined);
			input.setDirty(false);
		}

		this.inEditorContextKey.set(false);
		if (this.viewMode === 'marketplaceDetail') {
			this.goBackFromMarketplaceDetail();
		}
		if (this.viewMode === 'editor') {
			this.goBackToList();
		}
		if (this.viewMode === 'migration') {
			this.viewMode = 'list';
		}
		if (this.viewMode === 'mcpDetail') {
			this.goBackFromMcpDetail();
		}
		if (this.viewMode === 'connectorDetail') {
			this.goBackFromConnectorDetail();
		}
		if (this.viewMode === 'pluginDetail') {
			this.goBackFromPluginDetail();
		}
		// Clear transient folder override on close
		this.workspaceService.clearOverrideProjectRoot();
		this.cancelCustomizationMigrationRefresh();
		this.disposeBuiltinEditingSessions();
		this.welcomePage?.setVisible(false);
		this.pluginMarketplacesVisible = false;
		this.pluginMarketplacesWidget?.setVisible(false);
		for (const [section, widget] of [...this.contributedSectionWidgets]) {
			widget.setVisible?.(false);
			this.disposeContributedSectionWidget(section);
		}
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			// Installations started here ask for their configuration here.
			this.mcpInstallPresenter.value = this.installationConfigurationService.registerPresenter({
				collect: (request, token) => this.collectMcpServerInstallConfiguration(request, token),
			});
		} else {
			this.mcpInstallPresenter.clear();
			this.mcpInstallPage.clear();
		}
		this.welcomePage?.setVisible(visible && this.viewMode === 'list' && this.selectedSection === undefined);
		this.pluginMarketplacesWidget?.setVisible(visible && this.pluginMarketplacesVisible && this.viewMode === 'list' && this.selectedSection === AICustomizationManagementSection.Plugins);
		for (const [section, widget] of this.contributedSectionWidgets) {
			widget.setVisible?.(visible && this.viewMode === 'list' && this.selectedSection === section && this.isContributedSectionEnabled(section));
		}
		if (visible && this.dimension) {
			this.layout(this.dimension);
		}
	}

	override layout(dimension: DOM.Dimension): void {
		this.dimension = dimension;

		if (this.container && this.splitView) {
			this.splitViewContainer.style.height = `${dimension.height}px`;
			this.splitView.layout(dimension.width, dimension.height);
		}
		for (const widget of this.contributedSectionWidgets.values()) {
			widget.layout?.(dimension);
		}
		this.welcomePage?.layout(dimension);
		if (this.migrationContentContainer) {
			const migrationWidth = this.migrationContentContainer.offsetWidth || dimension.width;
			this.migrationContentContainer.classList.toggle('narrow-layout', migrationWidth < 500);
		}
		this.layoutMigrationDashboard();
		if (this.marketplaceDetailContainer) {
			const width = this.marketplaceDetailContainer.offsetWidth || dimension.width;
			this.marketplaceDetailContainer.classList.toggle('narrow', width < 600);
		}
		this.scheduleDetailScrollableScan(this.marketplaceDetailScrollable, this.marketplaceDetailScrollUpdate);
		this.scheduleDetailScrollableScan(this.mcpDetailScrollable, this.mcpDetailScrollUpdate);
		this.scheduleDetailScrollableScan(this.pluginDetailScrollable, this.pluginDetailScrollUpdate);
		this.scheduleDetailScrollableScan(this.connectorDetailScrollable, this.connectorDetailScrollUpdate);
	}

	override focus(): void {
		super.focus();
		const installForm = this.mcpInstallPage.value?.form;
		if (installForm) {
			installForm.focus();
			return;
		}
		if (this.focusDetailPage()) {
			return;
		}
		if (this.viewMode === 'migration') {
			this.migrationDashboard?.focus();
			return;
		}
		if (this.selectedSection === undefined) {
			this.welcomePage?.focus();
			return;
		}
		this.focusSectionContent(this.selectedSection);
	}

	/**
	 * Moves focus into the visible detail page, if any. Showing a detail hides the element that had
	 * focus, so focus must land inside the page to keep the modal's Escape handling, Tab order, and
	 * screen reader context. Prefers the page's enabled primary action, then a visible editor, then
	 * the back button. Focus arrives programmatically, so the back button's tooltip is suppressed.
	 * @returns Whether a detail page is visible.
	 */
	private focusDetailPage(): boolean {
		const page = this.getVisibleDetailPage();
		if (!page) {
			return false;
		}
		const primaryAction = page.primaryAction;
		if (isFocusablePrimaryAction(primaryAction)) {
			primaryAction.focus();
			return true;
		}
		if (page.focusEditor()) {
			return true;
		}
		page.backButton?.focus();
		page.backHover?.hide();
		return true;
	}

	private getVisibleDetailPage(): { readonly primaryAction: Button | undefined; readonly backButton: HTMLElement | undefined; readonly backHover: IManagedHover | undefined; focusEditor(): boolean } | undefined {
		switch (this.viewMode) {
			case 'editor':
				return {
					primaryAction: this.editorMigrationDetailActions?.migrate,
					backButton: this.editorActionButton,
					backHover: this.editorActionButtonHover,
					focusEditor: () => {
						if (!this.embeddedEditor || this.embeddedEditorContainer?.style.display === 'none') {
							return false;
						}
						this.embeddedEditor.focus();
						return true;
					},
				};
			case 'mcpDetail':
				return {
					primaryAction: this.mcpMigrationDetailActions?.migrate,
					backButton: this.mcpDetailBackButton,
					backHover: this.mcpDetailBackHover,
					focusEditor: () => this.embeddedMcpDetail?.focusDefinitionEditor() ?? false,
				};
			case 'marketplaceDetail':
				return { primaryAction: this.embeddedMarketplaceDetail?.primaryAction, backButton: this.marketplaceDetailBackButton, backHover: this.marketplaceDetailBackHover, focusEditor: () => false };
			case 'connectorDetail':
				return { primaryAction: this.embeddedConnectorDetail?.primaryAction, backButton: this.connectorDetailBackButton, backHover: this.connectorDetailBackHover, focusEditor: () => false };
			case 'pluginDetail':
				return { primaryAction: this.embeddedPluginDetail?.primaryAction, backButton: this.pluginDetailBackButton, backHover: this.pluginDetailBackHover, focusEditor: () => false };
			default:
				return undefined;
		}
	}

	/**
	 * Selects a specific section programmatically.
	 */
	public selectSectionById(sectionId: AICustomizationManagementSection, options?: { showMarketplace?: boolean; marketplaceSourceId?: string; preserveFocus?: boolean }): boolean {
		this.pluginMarketplacesVisible = false;
		if (this.showMarketplaceInDiscover(sectionId, options)) {
			return true;
		}
		const index = this.sections.findIndex(s => s.id === sectionId);
		if (index >= 0) {
			// Directly update state and UI, bypassing the early-return guard in selectSection
			// to handle the case where the editor just opened with a persisted section that
			// matches the requested one (content might not be loaded yet).
			if (this.viewMode === 'marketplaceDetail') {
				this.goBackFromMarketplaceDetail(options?.preserveFocus);
			}
			if (this.viewMode === 'editor') {
				this.goBackToList(options?.preserveFocus);
			}
			if (this.viewMode === 'migration') {
				this.viewMode = 'list';
			}
			if (this.viewMode === 'mcpDetail') {
				this.goBackFromMcpDetail(options?.preserveFocus);
			}
			if (this.viewMode === 'connectorDetail') {
				this.goBackFromConnectorDetail(options?.preserveFocus);
			}
			if (this.viewMode === 'pluginDetail') {
				this.goBackFromPluginDetail(options?.preserveFocus);
			}
			this.selectedSection = sectionId;
			this.sectionContextKey.set(sectionId);
			this.storageService.store(AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY, sectionId, StorageScope.PROFILE, StorageTarget.USER);
			this.updateContentVisibility();
			if (this.isPromptsSection(sectionId)) {
				this.listWidgetSectionLoad = this.listWidget.setSection(sectionId);
			}
			// Re-layout after visibility change so the newly-visible widget
			// can measure its flex-computed container height correctly.
			if (this.dimension) {
				this.layout(this.dimension);
			}
			this.ensureSectionsListReflectsActiveSection(sectionId);

			// Activate marketplace browse mode if requested
			if (options?.showMarketplace) {
				if (sectionId === AICustomizationManagementSection.Plugins) {
					this.pluginListWidget?.showBrowseMarketplace();
				}
			}

			// Showing the section hides whatever had focus before (such as the welcome
			// page search), so move focus into the section to keep the modal's Escape
			// handling, Tab order, and screen reader context.
			if (!options?.preserveFocus) {
				this.focusSectionContent(sectionId);
			}
			return true;
		}
		return false;
	}

	public showPluginMarketplaces(): void {
		if (!this.selectSectionById(AICustomizationManagementSection.Plugins, { preserveFocus: true })) {
			return;
		}
		this.pluginMarketplacesVisible = true;
		this.updateContentVisibility();
		if (this.dimension) {
			this.layout(this.dimension);
		}
		this.pluginMarketplacesWidget?.focus();
	}

	public getPluginMarketplacesWidget(): PluginMarketplacesWidget | undefined {
		return this.pluginMarketplacesVisible && this.viewMode === 'list' && this.selectedSection === AICustomizationManagementSection.Plugins
			? this.pluginMarketplacesWidget : undefined;
	}

	private showMarketplaceInDiscover(section: AICustomizationManagementSection, options?: { showMarketplace?: boolean; marketplaceSourceId?: string; preserveFocus?: boolean }): boolean {
		if (!options?.showMarketplace ||
			!isCustomizationDiscoveryAvailable(this.configurationService, this.marketplaceService)) {
			return false;
		}
		const type = section === AICustomizationManagementSection.Skills ? 'skill'
			: section === AICustomizationManagementSection.Plugins ? 'plugin'
				: section === AICustomizationManagementSection.McpServers ? 'mcp'
					: undefined;
		if (!type) {
			return false;
		}
		this.showWelcomePage({ preserveFocus: options.preserveFocus });
		this.welcomePage?.showMarketplace(`@type:${type}`, options.marketplaceSourceId, options.preserveFocus);
		return true;
	}

	private prepareCustomizationMigrationView(): void {
		if (this.viewMode === 'marketplaceDetail') {
			this.goBackFromMarketplaceDetail();
		}
		if (this.viewMode === 'editor') {
			this.goBackToList();
		}
		if (this.viewMode === 'mcpDetail') {
			this.goBackFromMcpDetail();
		}
		if (this.viewMode === 'connectorDetail') {
			this.goBackFromConnectorDetail();
		}
		if (this.viewMode === 'pluginDetail') {
			this.goBackFromPluginDetail();
		}
		this.selectedSection = undefined;
		this.sectionContextKey.set('');
		this.viewMode = 'migration';
		this.ensureSectionsListReflectsActiveSection(undefined);
	}

	public showCustomizationMigrationDashboard(): void {
		this.customizationMigrationTelemetryService.pageShown();
		this.prepareCustomizationMigrationView();
		this.renderCustomizationMigrationDashboardState();
		this.updateContentVisibility();
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (this.migrationContentContainer) {
			DOM.getWindow(this.migrationContentContainer).requestAnimationFrame(() => this.migrationDashboard?.focus());
		}
	}

	public async startCustomizationMigration(categoryId?: CustomizationMigrationCategoryId, migrationFlowId?: string): Promise<void> {
		this.migrationFlowId = migrationFlowId;
		if (categoryId && !customizationMigrationGuidance.some(category => category.id === categoryId)
			&& !this.isMigrationCategoryEnabled(getCustomizationMigrationCategory(categoryId))) {
			return;
		}
		await this.refreshCustomizationMigrationInfo();
		this.showCustomizationMigrationDashboard();
	}

	/**
	 * Refreshes the list widget.
	 */
	public refreshList(): void {
		this.listWidget.refresh();
	}

	/** Opens Skills filtered to the MCP server's host-published bundle identity. */
	public async showMcpServerSkills(bundleId: string): Promise<void> {
		if (!this.selectSectionById(AICustomizationManagementSection.Skills)) {
			return;
		}
		const navigationGeneration = this.contentNavigationGeneration;
		const sessionResource = this.harnessService.activeSessionResource.get();
		await this.listWidgetSectionLoad;
		if (navigationGeneration === this.contentNavigationGeneration && this.selectedSection === AICustomizationManagementSection.Skills && isEqual(sessionResource, this.harnessService.activeSessionResource.get())) {
			this.listWidget.showSkillBundle(bundleId);
		}
	}

	public setSearchQuery(query: string, preserveFocus?: boolean): void {
		if (this.selectedSection === undefined) {
			this.welcomePage?.setSearchQuery(query, preserveFocus);
		} else if (this.selectedSection === AICustomizationManagementSection.McpServers) {
			this.mcpListWidget?.setSearchQuery(query);
		} else if (this.selectedSection === AICustomizationManagementSection.Plugins) {
			this.pluginListWidget?.setSearchQuery(query);
		} else if (this.selectedSection === AICustomizationManagementSection.Models) {
			this.modelsWidget?.search(query);
		} else if (this.selectedSection === AICustomizationManagementSection.Tools) {
			this.toolsListWidget?.setSearchQuery(query);
		} else if (this.contributedSectionContainers.has(this.selectedSection)) {
			this.ensureContributedSectionWidget(this.selectedSection)?.setSearchQuery?.(query);
		} else {
			this.listWidget.setSearchQuery(query);
		}
	}

	/**
	 * Reveals and selects the item backed by `uri` in the current section,
	 * retrying while the list loads.
	 */
	public async revealCustomizationByUri(uri: URI): Promise<void> {
		const isPlugin = this.selectedSection === AICustomizationManagementSection.Plugins;
		if (!isPlugin && !this.isPromptsSection(this.selectedSection)) {
			return;
		}
		for (let attempt = 0; attempt < 10; attempt++) {
			const revealed = isPlugin
				? await this.pluginListWidget?.revealAndSelectItemByUri(uri)
				: this.listWidget.revealAndSelectFirstItemByUri([uri]);
			if (revealed) {
				return;
			}
			if (attempt === 0 && !isPlugin) {
				this.listWidget.clearSearch();
			}
			await timeout(100);
		}
	}

	public async revealInstalledCustomization(target: IInstalledCustomizationTarget): Promise<void> {
		this.selectSection(target.section);
		await this.listWidgetSectionLoad;
		if (this.isPromptsSection(target.section) && target.uri) {
			await this.revealCustomizationByUri(target.uri);
			return;
		}

		for (let attempt = 0; attempt < 10; attempt++) {
			const revealed = target.section === AICustomizationManagementSection.Plugins && target.uri
				? await this.pluginListWidget?.revealAndSelectItemByUri(target.uri)
				: target.section === AICustomizationManagementSection.McpServers
					? this.mcpListWidget?.revealAndSelectServer(target.mcpServerId, target.name, target.mcpConnectorName)
					: true;
			if (revealed !== false) {
				return;
			}
			await timeout(100);
		}
	}

	/**
	 * Shows the detail of a connector.
	 * @param connect Whether to start connecting it, as its Connect button does.
	 */
	public async showCopilotConnectorDetail(connectorName: string, connectorDisplayName?: string, connect?: boolean): Promise<CopilotConnectorDetailOpenResult> {
		const navigationGeneration = this.contentNavigationGeneration;
		const input = this.input;
		const connectors = await this.copilotConnectorsService.getConnectors(CancellationToken.None);
		if (!isCurrentConnectorDetailNavigation(navigationGeneration, this.contentNavigationGeneration, input, this.input)) {
			return CopilotConnectorDetailOpenResult.Superseded;
		}
		const connector = connectors.find(candidate => candidate.name === connectorName)
			?? (connectorDisplayName ? connectors.find(candidate => candidate.displayName === connectorDisplayName) : undefined);
		if (!connector) {
			return CopilotConnectorDetailOpenResult.NotFound;
		}
		this.selectSectionById(AICustomizationManagementSection.McpServers);
		this.showEmbeddedConnectorDetail(connector);
		if (connect) {
			this.embeddedConnectorDetail?.connect();
		}
		return CopilotConnectorDetailOpenResult.Opened;
	}

	public async showMcpMarketplaceDetail(name: string, registryUrl?: string, preserveFocus?: boolean): Promise<void> {
		this.selectSectionById(AICustomizationManagementSection.McpServers, { showMarketplace: true, preserveFocus });
		const navigationGeneration = this.contentNavigationGeneration;
		const input = this.input;
		const isCurrent = () => isCurrentConnectorDetailNavigation(navigationGeneration, this.contentNavigationGeneration, input, this.input);
		const sources = getVisibleCustomizationMarketplaceSources(this.configurationService, this.marketplaceService.sources);
		const githubRegistry = !registryUrl || URI.parse(registryUrl).authority === 'api.mcp.github.com';
		const sourceIds = (githubRegistry
			? [CustomizationMarketplaceSources.AgentFinderPublicFeed.id, CustomizationMarketplaceSources.McpGallery.id]
			: [CustomizationMarketplaceSources.McpGallery.id])
			.filter(id => sources.some(source => source.id === id));

		for (const sourceId of sourceIds) {
			const isSourceVisible = () => getVisibleCustomizationMarketplaceSources(this.configurationService, this.marketplaceService.sources).some(source => source.id === sourceId);
			let cursor: ICustomizationMarketplaceCursor | undefined;
			do {
				if (!isSourceVisible()) {
					break;
				}
				let page: ICustomizationMarketplacePage;
				try {
					page = await this.marketplaceService.query({
						query: name,
						mediaType: CustomizationMarketplaceMediaType.McpServer,
						sourceIds: [sourceId],
						cursor,
					}, CancellationToken.None);
				} catch (error) {
					if (!isCurrent()) {
						return;
					}
					if (!isCancellationError(error)) {
						this.notificationService.warn(localize('mcpLinkLookupFailed', "Could not search for the linked MCP server: {0}", getErrorMessage(error)));
					}
					break;
				}
				if (!isCurrent()) {
					return;
				}
				if (!isSourceVisible()) {
					break;
				}
				if (page.sourceErrors?.length) {
					this.notificationService.warn(localize('mcpLinkSourceError', "Could not search for the linked MCP server: {0}", page.sourceErrors.map(error => error.message).join('\n')));
				}
				const resource = page.items.find(item => {
					if (item.mediaType !== CustomizationMarketplaceMediaType.McpServer) {
						return false;
					}
					const installation = item.installation;
					if (sourceId === CustomizationMarketplaceSources.McpGallery.id) {
						return installation?.kind === 'mcpGallery' && installation.name === name
							&& (!registryUrl || normalizeMcpGalleryUrl(installation.registryUrl) === normalizeMcpGalleryUrl(registryUrl));
					}
					return (getGitHubMcpRegistryResourceIdentity(item.identifier)
						?? getGitHubMcpRegistryIdentity(installation?.kind === 'providerCatalog' ? installation.itemUrl : undefined)) === name;
				});
				if (resource) {
					this.showMarketplaceDetail(resource, { resourceKey: getCustomizationMarketplaceResourceKey(resource), mode: 'browse' }, preserveFocus);
					return;
				}
				// Catalog searches can return broad matches; do not exhaust the feed before trying the registry.
				cursor = sourceId === CustomizationMarketplaceSources.McpGallery.id ? page.nextCursor : undefined;
			} while (cursor);
		}
		if (isCurrent()) {
			this.setSearchQuery(`@type:mcp ${name}`, preserveFocus);
			this.notificationService.info(localize('mcpLinkNotFound', "The MCP server '{0}' is not available in the enabled marketplace sources. You can browse MCP servers in Customizations.", name));
		}
	}

	/**
	 * Scrolls the active list widget so the last item is visible.
	 */
	public revealLastItem(): void {
		if (this.selectedSection === AICustomizationManagementSection.McpServers) {
			this.mcpListWidget?.revealLastItem();
		} else if (this.selectedSection === AICustomizationManagementSection.Plugins) {
			this.pluginListWidget?.revealLastItem();
		} else {
			this.listWidget.revealLastItem();
		}
	}

	/**
	 * Generates a debug report for the current section.
	 */
	public async generateDebugReport(): Promise<string> {
		return this.listWidget.generateDebugReport();
	}

	//#region Embedded Editor

	private createEmbeddedEditor(): void {
		if (!this.editorContentContainer) {
			return;
		}

		const editorHeader = DOM.append(this.editorContentContainer, $('.editor-header'));

		this.editorActionButton = DOM.append(editorHeader, $('button.editor-back-button'));
		this.editorActionButton.setAttribute('aria-label', localize('backToList', "Back to list"));
		this.editorActionButtonHover = this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.editorActionButton, localize('backToListTooltip', "Back to list")));
		this.editorActionButtonIcon = DOM.append(this.editorActionButton, $(`.codicon.codicon-${Codicon.arrowLeft.id}.editor-action-button-icon`));
		this.editorActionButtonIcon.setAttribute('aria-hidden', 'true');
		this.editorDisposables.add(DOM.addDisposableListener(this.editorActionButton, 'click', () => {
			void this.handleEditorActionButton().catch(error => {
				console.error('Failed to handle editor back action:', error);
				this.notificationService.error(localize('editorActionButtonFailed', "Failed to finish the prompt action."));
			});
		}));

		this.editorItemIconElement = DOM.append(editorHeader, $('.editor-item-icon'));
		const itemInfo = DOM.append(editorHeader, $('.editor-item-info'));
		this.editorItemNameElement = DOM.append(itemInfo, $('.editor-item-name'));
		this.editorItemDescriptionElement = DOM.append(itemInfo, $('.editor-item-description'));
		this.editorItemPathElement = DOM.append(itemInfo, $('a.editor-item-path')) as HTMLAnchorElement;
		this.editorDisposables.add(DOM.addDisposableListener(this.editorItemPathElement, DOM.EventType.CLICK, event => {
			if (!this.currentCustomizationDetail || !this.currentEditingUri) {
				return;
			}
			event.preventDefault();
			void this.openCurrentCustomizationFile();
		}));

		this.editorMigrationDetailActions = this.createMigrationDetailActions(editorHeader);

		this.editorModeButton = DOM.append(editorHeader, $('button.editor-mode-button'));
		this.editorModeButton.type = 'button';
		this.editorModeButton.setAttribute('aria-pressed', 'false');
		this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.editorModeButton, () => this.getEditorModeButtonTooltip()));
		this.editorDisposables.add(DOM.addDisposableListener(this.editorModeButton, 'click', () => {
			this.toggleEditorDisplayMode();
		}));

		this.editorSaveIndicator = DOM.append(editorHeader, $('.editor-save-indicator'));

		this.editorMigrationDetailWarning = DOM.append(this.editorContentContainer, $('section.mcp-detail-diagnostic-card.migration.warning.migration-detail-warning'));
		const migrationWarningHeader = DOM.append(this.editorMigrationDetailWarning, $('.mcp-detail-diagnostic-header'));
		const migrationWarningIcon = DOM.append(migrationWarningHeader, $('.mcp-detail-diagnostic-icon'));
		migrationWarningIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.warning));
		migrationWarningIcon.setAttribute('aria-hidden', 'true');
		DOM.append(migrationWarningHeader, $('.mcp-detail-diagnostic-summary', {}, localize('promptMigrationWarningSummary', "Prompt-to-skill conversion changes")));
		const migrationWarningDetails = DOM.append(this.editorMigrationDetailWarning, $('.mcp-detail-diagnostic-details'));
		DOM.append(migrationWarningDetails, $('p.mcp-detail-diagnostic-message', {},
			getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles).preMigrationConsequences ?? ''));

		this.editorHookMigrationNotice = DOM.append(this.editorContentContainer, $('section.mcp-detail-diagnostic-card.migration.warning.migration-detail-warning.hook-migration-notice'));
		const hookNoticeHeader = DOM.append(this.editorHookMigrationNotice, $('.mcp-detail-diagnostic-header'));
		const hookNoticeIcon = DOM.append(hookNoticeHeader, $('.mcp-detail-diagnostic-icon'));
		hookNoticeIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.warning));
		hookNoticeIcon.setAttribute('aria-hidden', 'true');
		DOM.append(hookNoticeHeader, $('.mcp-detail-diagnostic-summary', {}, localize('hookMigrationNoticeSummary', "Migrate Hook")));
		const hookNoticeDetails = DOM.append(this.editorHookMigrationNotice, $('.mcp-detail-diagnostic-details'));
		this.editorHookMigrationNoticeMessage = DOM.append(hookNoticeDetails, $('p.mcp-detail-migration-description'));
		this.editorHookMigrationNoticeLink = DOM.append(hookNoticeDetails, $('a.mcp-detail-migration-link')) as HTMLAnchorElement;
		this.editorHookMigrationNoticeLink.href = '#';
		this.editorHookMigrationNoticeLink.textContent = localize('hookReviewMigrations', "Review Migrations...");
		this.editorDisposables.add(DOM.addDisposableListener(this.editorHookMigrationNoticeLink, DOM.EventType.CLICK, event => {
			event.preventDefault();
			void this.startCustomizationMigration(CustomizationMigrationCategoryId.Hooks);
		}));

		this.editorPreviewContainer = DOM.append(this.editorContentContainer, $('.editor-preview-container'));
		this.editorPreviewScrollContainer = DOM.append(this.editorPreviewContainer, $('.editor-preview-scroll-container'));
		this.editorPreviewScrollContainer.setAttribute('role', 'region');
		this.editorPreviewScrollContainer.setAttribute('aria-label', localize('customizationPreviewAriaLabel', "Customization preview"));

		this.editorPreviewIssuesContainer = DOM.append(this.editorPreviewScrollContainer, $('.editor-preview-issues'));

		this.editorPreviewFrontMatterSection = DOM.append(this.editorPreviewScrollContainer, $('.editor-preview-section.editor-preview-frontmatter-section'));
		this.editorPreviewFrontMatterTitle = DOM.append(this.editorPreviewFrontMatterSection, $('h2.editor-preview-section-title'));
		this.editorPreviewFrontMatterTitle.textContent = localize('previewDetailsTitle', "Details");
		this.editorPreviewFrontMatterContainer = DOM.append(this.editorPreviewFrontMatterSection, $('.editor-preview-frontmatter-list'));

		this.editorPreviewBodySection = DOM.append(this.editorPreviewScrollContainer, $('.editor-preview-section.editor-preview-body-section'));
		this.editorPreviewBodyTitle = DOM.append(this.editorPreviewBodySection, $('h2.editor-preview-section-title'));
		this.editorPreviewBodyTitle.textContent = localize('previewInstructionsTitle', "Instructions");
		this.editorPreviewBodyContainer = DOM.append(this.editorPreviewBodySection, $('.editor-preview-body-content'));

		this.embeddedEditorContainer = DOM.append(this.editorContentContainer, $('.embedded-editor-container'));
		const overflowWidgetsDomNode = DOM.append(this.editorContentContainer, $('.embedded-editor-overflow-widgets.monaco-editor'));
		this.editorDisposables.add(toDisposable(() => overflowWidgetsDomNode.remove()));

		this.embeddedEditor = this.editorDisposables.add(this.instantiationService.createInstance(
			CodeEditorWidget,
			this.embeddedEditorContainer,
			{
				...getSimpleEditorOptions(this.configurationService),
				readOnly: false,
				minimap: { enabled: false },
				lineNumbers: 'on' as const,
				wordWrap: 'on' as const,
				scrollBeyondLastLine: false,
				automaticLayout: false,
				folding: true,
				renderLineHighlight: 'all' as const,
				scrollbar: { vertical: 'auto' as const, horizontal: 'auto' as const },
				overflowWidgetsDomNode,
			},
			{ isSimpleWidget: false }
		));

		this.updateEditorDisplayMode();
	}

	private async openCustomizationItem(item: IAICustomizationListItem, origin: CustomizationDetailOrigin = this.getCurrentDetailBaseOrigin()): Promise<void> {
		if (origin.kind !== 'pluginDetail' && item.promptType === PromptsType.skill && item.pluginUri) {
			const plugin = this.pluginListWidget?.getInstalledPluginDetailInput(item.pluginUri);
			if (plugin) {
				await this.showEmbeddedPluginDetail(plugin, origin);
				return;
			}
			// The harness doesn't report the skill's plugin, for example one VS Code provides to an Agent Host session.
		}

		const source = item.source;
		const isWorkspaceFile = source === AICustomizationSources.local;
		const isReadOnly = !source || source === AICustomizationSources.extension || source === AICustomizationSources.plugin || source === AICustomizationSources.builtin;
		await this.showCustomizationDetail(item.uri, item.name, item.promptType, source ?? AICustomizationSources.builtin, isWorkspaceFile, isReadOnly, origin, item.marketplace, item.localFormatHook ? item.statusMessage : undefined);
	}

	private async showCustomizationDetail(uri: URI, displayName: string, promptType: PromptsType, source: AICustomizationSource, isWorkspaceFile: boolean, isReadOnly: boolean, origin: CustomizationDetailOrigin, marketplace?: IAICustomizationListItem['marketplace'], localFormatHookMessage?: string): Promise<void> {
		if (!hasReadableCustomizationContent(uri)) {
			return;
		}

		this.customizationDetailOrigin = origin;
		this.currentLocalFormatHookMessage = localFormatHookMessage;
		this.prepareCustomizationView(uri, displayName, promptType, source, isWorkspaceFile, isReadOnly, true, marketplace);

		try {
			if (!await this.loadCustomizationEditorModel(uri, promptType, source, isReadOnly)) {
				return;
			}
			if (this.dimension) {
				this.layout(this.dimension);
			}
			this.focusDetailPage();
		} catch (error) {
			console.error('Failed to load customization details:', error);
			if (isEqual(this.currentEditingUri, uri)) {
				this.goBackToList();
			}
		}
	}

	private async showEmbeddedEditor(uri: URI, displayName: string, promptType: PromptsType, source: AICustomizationSource, isWorkspaceFile = false, isReadOnly = false, migrationDetail?: IMigrationDetailContext): Promise<void> {
		if (!hasReadableCustomizationContent(uri)) {
			return;
		}

		this.currentMigrationDetail = migrationDetail;
		this.currentLocalFormatHookMessage = undefined;
		this.prepareCustomizationView(uri, displayName, promptType, source, isWorkspaceFile, isReadOnly, false);

		try {
			if (!await this.loadCustomizationEditorModel(uri, promptType, source, isReadOnly)) {
				return;
			}

			if (this.dimension) {
				this.layout(this.dimension);
			}
			this.focusDetailPage();
		} catch (error) {
			console.error('Failed to load model for embedded editor:', error);
			if (isEqual(this.currentEditingUri, uri)) {
				this.goBackToList();
			}
		}
	}

	private async loadCustomizationEditorModel(uri: URI, promptType: PromptsType, source: AICustomizationSource, isReadOnly: boolean): Promise<boolean> {
		if (source === AICustomizationSources.builtin && (promptType === PromptsType.prompt || promptType === PromptsType.skill)) {
			const session = await this.getOrCreateBuiltinEditingSession(uri);
			if (!isEqual(this.currentEditingUri, uri)) {
				return false;
			}

			this.embeddedEditor!.setModel(session.model);
			this.embeddedEditor!.updateOptions({ readOnly: false });
			this._editorContentChanged = session.model.getValue() !== session.originalContent;
			this.renderCurrentEditorPreview();
			this.updateEditorActionButton();
			this.editorModelChangeDisposables.add(session.model.onDidChangeContent(() => {
				this._editorContentChanged = session.model.getValue() !== session.originalContent;
				this.scheduleCurrentEditorPreviewRender();
				this.updateEditorActionButton();
			}));
			return true;
		}

		const ref = await this.textModelService.createModelReference(uri);
		if (!isEqual(this.currentEditingUri, uri)) {
			ref.dispose();
			return false;
		}

		this.currentModelRef = ref;
		this.embeddedEditor!.setModel(ref.object.textEditorModel);
		this.embeddedEditor!.updateOptions({ readOnly: isReadOnly });
		this._editorContentChanged = !isReadOnly && this.workingCopyService.isDirty(uri);
		this.renderCurrentEditorPreview();
		this.editorModelChangeDisposables.add(ref.object.textEditorModel.onDidChangeContent(() => {
			this.scheduleCurrentEditorPreviewRender();
			if (!isReadOnly) {
				this._editorContentChanged = true;
				this.resetEditorSaveIndicator();
			}
		}));
		if (!isReadOnly) {
			this.registerWorkingCopySaveListener(uri);
		}
		return true;
	}

	private prepareCustomizationView(uri: URI, displayName: string, promptType: PromptsType, source: AICustomizationSource, isWorkspaceFile: boolean, isReadOnly: boolean, customizationDetail: boolean, marketplace?: IAICustomizationListItem['marketplace']): void {
		this.editorReturnViewMode = this.viewMode === 'migration' ? 'migration' : 'list';
		this.currentModelRef?.dispose();
		this.currentModelRef = undefined;
		this.editorModelChangeDisposables.clear();
		this.editorPreviewDisposables.clear();
		this.editorPreviewRenderScheduler.cancel();
		this.currentEditingUri = uri;
		this.currentEditingProjectRoot = isWorkspaceFile ? this.workspaceService.getActiveProjectRoot() : undefined;
		this.currentEditingSource = source;
		this.currentEditingPromptType = promptType;
		this.currentEditingReadOnly = isReadOnly;
		this.editorDisplayMode = !customizationDetail && this.isStructuredPreviewSupported(promptType) ? 'preview' : 'raw';
		this.currentCustomizationDetail = customizationDetail;
		this.viewMode = 'editor';
		this.editorContentContainer?.classList.toggle('customization-detail-mode', customizationDetail);
		this.updateMigrationDetailWarning();

		this.editorItemMarketplaceIcon = marketplace?.resource.icon;
		this.renderEditorItemIcon();
		this.editorItemNameElement.textContent = displayName;
		this.editorItemDescriptionElement.textContent = '';
		this.editorItemDescriptionElement.style.display = 'none';
		this.editorItemPathElement.textContent = basename(uri);
		this.editorItemPathElement.classList.toggle('source-link', customizationDetail);
		if (customizationDetail) {
			this.editorItemPathElement.href = '#';
			this.editorItemPathElement.setAttribute('aria-label', localize('openCustomizationSourceAriaLabel', "Open {0} in the editor", basename(uri)));
		} else {
			this.editorItemPathElement.removeAttribute('href');
			this.editorItemPathElement.removeAttribute('aria-label');
		}
		this._editorContentChanged = false;
		this._editorHasUncommittedSave = false;
		this.resetEditorSaveIndicator();
		this.updateEditorActionButton();
		this.updateEditorDisplayMode();
		this.updateMigrationDetailActions();
		this.updateContentVisibility();
	}

	private async openCurrentCustomizationFile(): Promise<void> {
		if (!this.currentEditingUri) {
			return;
		}
		await this.editorService.openEditor({
			resource: this.currentEditingUri,
			options: { pinned: true },
		});
	}

	private goBackToList(preserveFocus?: boolean): void {
		const returnViewMode = this.editorReturnViewMode;
		const detailOrigin = this.currentCustomizationDetail ? this.customizationDetailOrigin : undefined;
		this.editorReturnViewMode = 'list';
		this.customizationDetailOrigin = undefined;
		this.currentMigrationDetail = undefined;
		this.currentLocalFormatHookMessage = undefined;
		this.updateMigrationDetailWarning();
		const fileUri = this.currentEditingUri;
		const backgroundSaveRequest = this.createExistingCustomizationSaveRequest();
		if (backgroundSaveRequest) {
			this.telemetryService.publicLog2<CustomizationEditorSaveItemEvent, CustomizationEditorSaveItemClassification>('chatCustomizationEditor.saveItem', {
				promptType: this.currentEditingPromptType ?? '',
				storage: String(this.currentEditingSource ?? ''),
				saveTarget: 'existing',
			});
		}
		if (fileUri && this.currentEditingSource === AICustomizationSources.builtin) {
			this.disposeBuiltinEditingSession(fileUri);
		}

		this.currentModelRef?.dispose();
		this.currentModelRef = undefined;
		this.currentEditingUri = undefined;
		this.currentEditingProjectRoot = undefined;
		this.currentEditingSource = undefined;
		this.currentEditingPromptType = undefined;
		this.currentEditingReadOnly = false;
		this.currentCustomizationDetail = false;
		this.editorItemMarketplaceIcon = undefined;
		this.editorItemIconDisposables.clear();
		this.editorItemIconElement.style.display = 'none';
		this.editorContentContainer?.classList.remove('customization-detail-mode');
		this.editorDisplayMode = 'preview';
		this._editorContentChanged = false;
		this._editorHasUncommittedSave = false;
		this.editorModelChangeDisposables.clear();
		this.editorPreviewRenderScheduler.cancel();
		this.clearEditorPreview();
		this.resetEditorSaveIndicator();
		this.updateEditorActionButton();
		this.updateEditorDisplayMode();
		this.updateMigrationDetailActions();
		this.embeddedEditor?.setModel(null);
		if (detailOrigin) {
			void this.restoreDetailOrigin(detailOrigin, preserveFocus);
		} else {
			this.viewMode = returnViewMode;
			this.updateContentVisibility();
			if (returnViewMode === 'migration') {
				this.renderCustomizationMigrationDashboardState();
				void this.refreshCustomizationMigrationInfo();
			} else {
				// Refresh the list to pick up newly created/edited files
				void this.listWidget?.refresh();
			}

			if (this.dimension) {
				this.layout(this.dimension);
			}
			if (!preserveFocus) {
				if (returnViewMode === 'migration') {
					this.migrationDashboard?.focus();
				} else {
					this.listWidget?.focusSearch();
				}
			}
		}

		if (backgroundSaveRequest) {
			const saveRequest = backgroundSaveRequest;
			void this.saveExistingCustomization(saveRequest).catch(error => {
				console.error('Failed to save customization changes on exit:', error);
				this.notificationService.warn(localize('saveCustomizationOnExitFailed', "Could not save changes to {0}.", basename(saveRequest.fileUri)));
			});
		}
	}

	private renderEditorItemIcon(): void {
		if (!this.editorItemIconElement) {
			return;
		}
		const icon = this.editorItemMarketplaceIcon;
		this.editorItemIconDisposables.clear();
		this.editorItemIconElement.style.display = icon ? 'flex' : 'none';
		if (icon) {
			renderCustomizationMarketplaceIcon(this.editorItemIconElement, skillIcon, icon, this.themeService.getColorTheme().type, this.editorItemIconDisposables);
		}
	}

	//#endregion

	private async getOrCreateBuiltinEditingSession(uri: URI): Promise<{ model: ITextModel; originalContent: string }> {
		const key = uri.toString();
		const existing = this.builtinEditingSessions.get(key);
		if (existing && !existing.model.isDisposed()) {
			return existing;
		}

		const ref = await this.textModelService.createModelReference(uri);
		try {
			const session = {
				model: this.modelService.createModel(
					createTextBufferFactoryFromSnapshot(ref.object.textEditorModel.createSnapshot()),
					{ languageId: ref.object.textEditorModel.getLanguageId(), onDidChange: Event.None },
					URI.from({ scheme: 'ai-customization-builtin', path: uri.path, query: generateUuid() }),
					false
				),
				originalContent: ref.object.textEditorModel.getValue(),
			};
			this.builtinEditingSessions.set(key, session);
			return session;
		} finally {
			ref.dispose();
		}
	}

	private createBuiltinPromptSaveRequest(target: ISaveTargetQuickPickItem): IBuiltinPromptSaveRequest | undefined {
		const sourceUri = this.currentEditingUri;
		const promptType = this.currentEditingPromptType;
		if (!sourceUri || this.currentEditingSource !== AICustomizationSources.builtin || (promptType !== PromptsType.prompt && promptType !== PromptsType.skill) || !target.folder || target.target === 'cancel') {
			return;
		}

		const session = this.builtinEditingSessions.get(sourceUri.toString());
		if (!session || !this._editorContentChanged) {
			return;
		}

		return {
			target: target.target,
			folder: target.folder,
			sourceUri,
			content: session.model.getValue(),
			promptType,
			projectRoot: target.target === 'workspace' ? this.workspaceService.getActiveProjectRoot() : undefined,
		};
	}

	private createExistingCustomizationSaveRequest(): IExistingCustomizationSaveRequest | undefined {
		if ((!this._editorContentChanged && !this._editorHasUncommittedSave) || this.currentEditingSource === AICustomizationSources.builtin || !this.currentEditingUri) {
			return undefined;
		}

		const model = this.currentModelRef?.object.textEditorModel;
		if (!model) {
			return undefined;
		}

		return {
			fileUri: this.currentEditingUri,
			content: model.getValue(),
			projectRoot: this.currentEditingProjectRoot,
		};
	}

	private async saveBuiltinPromptCopy(request: IBuiltinPromptSaveRequest): Promise<void> {
		let targetUri: URI;
		if (request.promptType === PromptsType.skill) {
			// Skills use {skillName}/SKILL.md directory structure
			const skillFolderName = basename(dirname(request.sourceUri));
			targetUri = URI.joinPath(request.folder, skillFolderName, basename(request.sourceUri));
		} else {
			targetUri = URI.joinPath(request.folder, basename(request.sourceUri));
		}
		await this.fileService.createFolder(dirname(targetUri));
		await this.fileService.writeFile(targetUri, VSBuffer.fromString(request.content));
		if (request.target === 'workspace' && request.projectRoot) {
			await this.workspaceService.commitFiles(request.projectRoot, [targetUri]);
		}
	}

	private async saveExistingCustomization(request: IExistingCustomizationSaveRequest): Promise<void> {
		await this.fileService.writeFile(request.fileUri, VSBuffer.fromString(request.content));
		await this.commitCustomization(request.projectRoot, request.fileUri);
	}

	/** Serializes commits so an explicit save and leaving the editor cannot commit concurrently. Resolves to `false` when the commit failed. */
	private async commitCustomization(projectRoot: URI | undefined, fileUri: URI): Promise<boolean> {
		if (!projectRoot) {
			return true;
		}
		return this.customizationCommitSequencer.queue(() => this.workspaceService.commitFiles(projectRoot, [fileUri]));
	}

	private async pickBuiltinPromptSaveTarget(): Promise<ISaveTargetQuickPickItem | undefined> {
		const items: ISaveTargetQuickPickItem[] = [];
		const promptType = this.currentEditingPromptType ?? PromptsType.prompt;

		const workspaceFolder = resolveWorkspaceTargetDirectory(this.workspaceService, promptType);
		if (workspaceFolder) {
			items.push({
				label: localize('workspaceSaveTarget', "Workspace"),
				description: this.labelService.getUriLabel(workspaceFolder, { relative: true }),
				target: 'workspace',
				folder: workspaceFolder,
			});
		}

		const userFolder = await resolveUserTargetDirectory(this.promptsService, promptType);
		if (userFolder) {
			items.push({
				label: localize('userSaveTarget', "User"),
				description: this.labelService.getUriLabel(userFolder, { relative: true }),
				target: 'user',
				folder: userFolder,
			});
		}

		items.push({
			label: localize('cancelSaveTarget', "Cancel"),
			target: 'cancel',
		});

		return this.quickInputService.pick(items, {
			canPickMany: false,
			placeHolder: localize('saveBuiltinCopyPlaceholder', "Select Workspace, User, or Cancel"),
			matchOnDescription: true,
		});
	}

	private async handleEditorActionButton(): Promise<void> {
		if (this.currentCustomizationDetail) {
			this.goBackToList();
			return;
		}
		if (this.editorActionButtonInProgress) {
			return;
		}

		this.editorActionButtonInProgress = true;
		this.updateEditorActionButton();

		let backgroundSaveRequest: IBuiltinPromptSaveRequest | undefined;
		try {
			if (this.shouldShowBuiltinSaveAction()) {
				const selection = await this.pickBuiltinPromptSaveTarget();
				if (!selection || selection.target === 'cancel') {
					return;
				}

				backgroundSaveRequest = this.createBuiltinPromptSaveRequest(selection);
				if (backgroundSaveRequest) {
					this.telemetryService.publicLog2<CustomizationEditorSaveItemEvent, CustomizationEditorSaveItemClassification>('chatCustomizationEditor.saveItem', {
						promptType: this.currentEditingPromptType ?? '',
						storage: String(this.currentEditingSource ?? ''),
						saveTarget: selection.target,
					});
				}
			}

			this.goBackToList();
			if (backgroundSaveRequest) {
				const saveRequest = backgroundSaveRequest;
				void this.saveBuiltinPromptCopy(saveRequest).then(() => {
					void this.listWidget?.refresh();
				}, error => {
					console.error('Failed to save built-in override:', error);
					this.notificationService.warn(saveRequest.target === 'workspace'
						? localize('saveBuiltinCopyFailedWorkspace', "Could not save the override to the workspace.")
						: localize('saveBuiltinCopyFailedUser', "Could not save the override to your user folder."));
				});
			}
		} finally {
			this.editorActionButtonInProgress = false;
			this.updateEditorActionButton();
		}
	}

	private updateEditorActionButton(): void {
		this.updateInputDirtyState();

		if (!this.editorActionButton || !this.editorActionButtonIcon) {
			return;
		}

		const shouldShowBuiltinSaveAction = this.shouldShowBuiltinSaveAction();
		this.editorActionButtonIcon.className = `codicon codicon-${shouldShowBuiltinSaveAction ? Codicon.save.id : Codicon.arrowLeft.id} editor-action-button-icon`;
		this.editorActionButton.disabled = this.editorActionButtonInProgress;
		this.editorActionButton.setAttribute('aria-label', shouldShowBuiltinSaveAction
			? localize('saveBuiltinCopyAndChooseLocation', "Save override")
			: this.editorReturnViewMode === 'migration'
				? localize('backToCustomizationMigrations', "Back to migrations")
				: this.currentCustomizationDetail
					? this.getDetailOriginLabel(this.customizationDetailOrigin)
					: localize('backToList', "Back to list"));
		this.editorActionButton.title = shouldShowBuiltinSaveAction
			? localize('saveBuiltinCopyAndChooseLocationTooltip', "Save override (choose Workspace, User, or Cancel)")
			: this.editorReturnViewMode === 'migration'
				? localize('backToCustomizationMigrations', "Back to migrations")
				: this.currentCustomizationDetail
					? this.getDetailOriginLabel(this.customizationDetailOrigin)
					: localize('backToList', "Back to list");
	}

	private shouldShowBuiltinSaveAction(): boolean {
		return this._editorContentChanged
			&& this.currentEditingSource === AICustomizationSources.builtin
			&& (this.currentEditingPromptType === PromptsType.prompt || this.currentEditingPromptType === PromptsType.skill);
	}

	private updateInputDirtyState(): void {
		const input = this.input;
		if (input instanceof AICustomizationManagementEditorInput) {
			input.setDirty(this.shouldShowBuiltinSaveAction());
		}
	}

	private async handleSave(): Promise<boolean> {
		return this.shouldShowBuiltinSaveAction() ? this.handleBuiltinSave() : this.saveCurrentCustomization();
	}

	/**
	 * Explicit save of the customization open in the embedded editor. The embedded editor is not
	 * handled by the generic save command, so the file is saved and committed here.
	 */
	private async saveCurrentCustomization(): Promise<boolean> {
		const fileUri = this.currentEditingUri;
		if (this.viewMode !== 'editor' || !fileUri || this.currentEditingReadOnly || this.currentEditingSource === AICustomizationSources.builtin) {
			return false;
		}

		try {
			for (const workingCopy of this.workingCopyService.getAll(fileUri) ?? []) {
				if (workingCopy.isDirty() && !await workingCopy.save({ reason: SaveReason.EXPLICIT })) {
					// The edit was not written (error, conflict or cancellation), so committing would only commit the previous content
					return false;
				}
			}
			if (this.currentEditingProjectRoot) {
				this._editorHasUncommittedSave = false;
				let committed = false;
				try {
					committed = await this.commitCustomization(this.currentEditingProjectRoot, fileUri);
				} finally {
					// The file is saved but not committed, so leaving the editor must retry the commit
					if (!committed) {
						this._editorHasUncommittedSave = true;
					}
				}
			}
			return true;
		} catch (error) {
			onUnexpectedError(error);
			this.notificationService.warn(localize('saveCustomizationFailed', "Could not save changes to {0}.", basename(fileUri)));
			return false;
		}
	}

	private async handleBuiltinSave(): Promise<boolean> {
		if (!this.shouldShowBuiltinSaveAction()) {
			return false;
		}

		const target = await this.pickBuiltinPromptSaveTarget();
		if (!target || target.target === 'cancel') {
			return false;
		}

		const saveRequest = this.createBuiltinPromptSaveRequest(target);
		if (!saveRequest) {
			return false;
		}

		try {
			await this.saveBuiltinPromptCopy(saveRequest);
			this.telemetryService.publicLog2<CustomizationEditorSaveItemEvent, CustomizationEditorSaveItemClassification>('chatCustomizationEditor.saveItem', {
				promptType: this.currentEditingPromptType ?? '',
				storage: String(this.currentEditingSource ?? ''),
				saveTarget: target.target,
			});

			this._editorContentChanged = false;
			this.updateEditorActionButton();

			return true;
		} catch (error) {
			console.error('Failed to save built-in override:', error);
			this.notificationService.warn(target.target === 'workspace'
				? localize('saveBuiltinCopyFailedWorkspace', "Could not save the override to the workspace.")
				: localize('saveBuiltinCopyFailedUser', "Could not save the override to your user folder."));
			return false;
		}
	}

	private resetEditorSaveIndicator(): void {
		this.editorSaveIndicator.className = 'editor-save-indicator';
		this.editorSaveIndicator.title = '';
		this.editorSaveIndicator.removeAttribute('aria-label');
	}

	private isStructuredPreviewSupported(promptType: PromptsType | undefined): boolean {
		if (this.configurationService.getValue<boolean>(ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled) !== true) {
			return false;
		}
		return promptType === PromptsType.agent
			|| promptType === PromptsType.skill
			|| promptType === PromptsType.instructions
			|| promptType === PromptsType.prompt;
	}

	private onStructuredPreviewSettingChanged(): void {
		if (this.viewMode !== 'editor') {
			return;
		}
		if (this.currentCustomizationDetail) {
			this.renderCurrentEditorPreview();
			this.updateEditorDisplayMode();
			return;
		}
		const supportsStructuredPreview = this.isStructuredPreviewSupported(this.currentEditingPromptType);
		if (!supportsStructuredPreview) {
			this.editorDisplayMode = 'raw';
			this.editorPreviewRenderScheduler.cancel();
			this.clearEditorPreview();
		} else if (this.editorDisplayMode === 'preview') {
			this.editorPreviewRenderScheduler.schedule();
		}
		this.updateEditorDisplayMode();
		if (this.dimension) {
			this.layout(this.dimension);
		}
	}

	private getCurrentEditingModel(): ITextModel | undefined {
		if (!this.currentEditingUri) {
			return undefined;
		}

		if (this.currentEditingSource === AICustomizationSources.builtin) {
			return this.builtinEditingSessions.get(this.currentEditingUri.toString())?.model ?? this.currentModelRef?.object.textEditorModel;
		}

		return this.currentModelRef?.object.textEditorModel;
	}

	private toggleEditorDisplayMode(): void {
		if (!this.canToggleEditorDisplayMode()) {
			return;
		}

		this.editorDisplayMode = this.editorDisplayMode === 'preview' ? 'raw' : 'preview';
		if (this.editorDisplayMode === 'preview') {
			this.editorPreviewRenderScheduler.cancel();
			this.renderCurrentEditorPreview();
		}

		this.updateEditorDisplayMode();
		if (this.dimension) {
			this.layout(this.dimension);
		}

		if (this.editorDisplayMode === 'raw') {
			this.embeddedEditor?.focus();
		} else {
			this.editorModeButton?.focus();
		}
	}

	private updateEditorDisplayMode(): void {
		const supportsPreview = !this.currentCustomizationDetail && this.isStructuredPreviewSupported(this.currentEditingPromptType);
		const showPreview = supportsPreview && this.editorDisplayMode === 'preview';

		if (this.editorModeButton) {
			this.editorModeButton.style.display = this.canToggleEditorDisplayMode() ? '' : 'none';
			this.editorModeButton.textContent = this.getEditorModeButtonLabel();
			this.editorModeButton.setAttribute('aria-label', this.getEditorModeButtonTooltip());
			this.editorModeButton.setAttribute('aria-pressed', String(this.editorDisplayMode === 'raw'));
			this.editorModeButton.title = this.getEditorModeButtonTooltip();
		}

		if (this.editorPreviewContainer) {
			this.editorPreviewContainer.style.display = showPreview ? '' : 'none';
		}

		if (this.embeddedEditorContainer) {
			this.embeddedEditorContainer.style.display = showPreview ? 'none' : '';
		}
	}

	private getEditorModeButtonLabel(): string {
		if (!this.canToggleEditorDisplayMode()) {
			return '';
		}

		if (this.editorDisplayMode === 'raw') {
			return localize('editorPreviewButtonLabel', "Preview");
		}

		return this.canEditCurrentRaw()
			? this.currentEditingPromptType === PromptsType.skill
				? localize('editorEditSkillButtonLabel', "Edit Source")
				: localize('editorEditRawButtonLabel', "Edit")
			: localize('editorViewRawButtonLabel', "View Raw");
	}

	private getEditorModeButtonTooltip(): string {
		if (!this.canToggleEditorDisplayMode()) {
			return '';
		}

		if (this.editorDisplayMode === 'raw') {
			return localize('editorPreviewButtonTooltip', "Show structured preview");
		}

		return this.canEditCurrentRaw()
			? this.currentEditingPromptType === PromptsType.skill
				? localize('editorEditSkillButtonTooltip', "Edit this skill directly in the source editor")
				: localize('editorEditRawButtonTooltip', "Edit the raw markdown file")
			: localize('editorViewRawButtonTooltip', "Show the raw markdown file");
	}

	private canEditCurrentRaw(): boolean {
		const promptType = this.currentEditingPromptType;
		if (!promptType) {
			return false;
		}

		return (this.currentEditingSource === AICustomizationSources.builtin && (promptType === PromptsType.prompt || promptType === PromptsType.skill))
			|| !this.currentEditingReadOnly;
	}

	private canToggleEditorDisplayMode(): boolean {
		return !this.currentCustomizationDetail && this.isStructuredPreviewSupported(this.currentEditingPromptType);
	}

	private registerWorkingCopySaveListener(uri: URI): void {
		this.editorModelChangeDisposables.add(this.workingCopyService.onDidSave(e => {
			if (isEqual(e.workingCopy.resource, uri)) {
				this._editorContentChanged = this.workingCopyService.isDirty(uri);
				this.editorSaveIndicator.className = 'editor-save-indicator visible saved';
				this.editorSaveIndicator.classList.add(...ThemeIcon.asClassNameArray(Codicon.check));
				this.editorSaveIndicator.title = localize('saved', "Saved");
				this.editorSaveIndicator.setAttribute('aria-label', localize('saved', "Saved"));
				status(localize('saved', "Saved"));

				// Auto save clears the dirty state, so remember that this save still has to be committed
				this._editorHasUncommittedSave = true;
			}
		}));
	}

	private scheduleCurrentEditorPreviewRender(): void {
		if (this.editorDisplayMode !== 'preview' && !this.currentCustomizationDetail) {
			return;
		}

		this.editorPreviewRenderScheduler.schedule();
	}

	private renderCurrentEditorPreview(): void {
		const model = this.getCurrentEditingModel();
		const promptType = this.currentEditingPromptType;
		if (!model || !promptType) {
			this.clearEditorPreview();
			return;
		}

		const parsedPromptFile = this.promptsService.getParsedPromptFile(model);
		if (this.currentCustomizationDetail) {
			const description = parsedPromptFile.header?.description?.trim();
			this.editorItemDescriptionElement.textContent = description ?? '';
			this.editorItemDescriptionElement.style.display = description ? '' : 'none';
		}
		if (this.editorDisplayMode !== 'preview' || !this.isStructuredPreviewSupported(promptType)) {
			this.clearEditorPreview();
			return;
		}

		this.renderEditorPreview(parsedPromptFile, promptType);
	}

	private renderEditorPreview(parsedPromptFile: ParsedPromptFile, promptType: PromptsType): void {
		if (!this.editorPreviewIssuesContainer || !this.editorPreviewFrontMatterSection || !this.editorPreviewFrontMatterTitle || !this.editorPreviewFrontMatterContainer || !this.editorPreviewBodySection || !this.editorPreviewBodyTitle || !this.editorPreviewBodyContainer) {
			return;
		}

		this.editorPreviewDisposables.clear();
		DOM.clearNode(this.editorPreviewIssuesContainer);
		DOM.clearNode(this.editorPreviewFrontMatterContainer);
		DOM.clearNode(this.editorPreviewBodyContainer);

		const target = getTarget(promptType, parsedPromptFile.header ?? parsedPromptFile.uri);
		const description = parsedPromptFile.header?.description?.trim();
		this.editorItemDescriptionElement.textContent = description ?? '';
		this.editorItemDescriptionElement.style.display = description ? '' : 'none';
		this.renderPreviewIssues(parsedPromptFile);
		const hasDetails = this.renderPreviewFrontMatter(parsedPromptFile, promptType, target);
		const hasInstructions = this.renderPreviewBody(parsedPromptFile);
		this.editorPreviewBodyTitle.textContent = this.currentCustomizationDetail
			? localize('customizationDetailPreviewTitle', "Preview")
			: localize('previewInstructionsTitle', "Instructions");
		this.editorPreviewFrontMatterSection.style.display = hasDetails ? '' : 'none';
		this.editorPreviewBodySection.style.display = hasInstructions ? '' : 'none';
		const showSectionTitles = !this.currentCustomizationDetail || !!description;
		this.editorPreviewFrontMatterTitle.style.display = hasDetails && showSectionTitles ? '' : 'none';
		this.editorPreviewBodyTitle.style.display = hasInstructions && showSectionTitles ? '' : 'none';
	}

	private renderPreviewIssues(parsedPromptFile: ParsedPromptFile): void {
		if (!this.editorPreviewIssuesContainer || !parsedPromptFile.header?.errors.length) {
			return;
		}

		const issuesContainer = DOM.append(this.editorPreviewIssuesContainer, $('.editor-preview-issues-box'));
		DOM.append(issuesContainer, $('div.editor-preview-issues-title')).textContent = localize('previewHeaderIssuesTitle', "Header issues detected");
		DOM.append(issuesContainer, $('div.editor-preview-issues-description')).textContent = localize('previewHeaderIssuesDescription', "Switch to raw view to fix invalid or unsupported metadata entries.");
		const list = DOM.append(issuesContainer, $('ul.editor-preview-issues-list'));
		for (const error of parsedPromptFile.header.errors) {
			DOM.append(list, $('li.editor-preview-issues-item')).textContent = error.message;
		}
	}

	private renderPreviewFrontMatter(parsedPromptFile: ParsedPromptFile, promptType: PromptsType, target: Target): boolean {
		if (!this.editorPreviewFrontMatterContainer) {
			return false;
		}

		const attributes = (parsedPromptFile.header?.attributes ?? []).filter(attribute =>
			!this.currentCustomizationDetail
			|| (attribute.key !== PromptHeaderAttributes.name && attribute.key !== PromptHeaderAttributes.description));
		if (!attributes.length) {
			if (!this.currentCustomizationDetail) {
				DOM.append(this.editorPreviewFrontMatterContainer, $('div.editor-preview-empty-state')).textContent = localize('previewNoFrontMatter', "No metadata found in this file.");
			}
			return !this.currentCustomizationDetail;
		}

		for (const attribute of attributes) {
			this.renderPreviewAttribute(attribute, promptType, target);
		}
		return true;
	}

	private renderPreviewAttribute(attribute: IHeaderAttribute, promptType: PromptsType, target: Target): void {
		if (!this.editorPreviewFrontMatterContainer) {
			return;
		}

		const row = DOM.append(this.editorPreviewFrontMatterContainer, $('.editor-preview-row'));
		const header = DOM.append(row, $('.editor-preview-row-header'));
		DOM.append(header, $('div.editor-preview-row-key')).textContent = attribute.key;

		const helpButton = DOM.append(header, $('button.editor-preview-row-help')) as HTMLButtonElement;
		helpButton.type = 'button';
		helpButton.setAttribute('aria-label', localize('previewFieldHelpAriaLabel', "Show help for '{0}'", attribute.key));
		const helpIcon = DOM.append(helpButton, $('span.editor-preview-row-help-icon'));
		helpIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.info));
		helpIcon.setAttribute('aria-hidden', 'true');

		const description = getAttributeDefinition(attribute.key, promptType, target)?.description ?? localize('previewUnknownFieldDescription', "Custom metadata field `{0}`.", attribute.key);
		const helpHover = this.editorPreviewDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), helpButton, {
			markdown: new MarkdownString(description),
			markdownNotSupportedFallback: description,
		}));
		this.editorPreviewDisposables.add(DOM.addDisposableListener(helpButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			helpHover.show(true);
		}));

		const valueElement = DOM.append(row, $('div.editor-preview-row-value'));
		const valueText = this.stringifyPreviewValue(attribute.value);
		valueElement.textContent = valueText;
		valueElement.classList.toggle('multiline', valueText.includes('\n'));
	}

	private renderPreviewBody(parsedPromptFile: ParsedPromptFile): boolean {
		if (!this.editorPreviewBodyContainer) {
			return false;
		}

		const bodyContent = parsedPromptFile.body?.getContent() ?? '';
		if (!bodyContent.trim()) {
			if (!this.currentCustomizationDetail) {
				DOM.append(this.editorPreviewBodyContainer, $('div.editor-preview-empty-state')).textContent = localize('previewNoBody', "No markdown body found in this file.");
			}
			return !this.currentCustomizationDetail;
		}

		const markdown = new MarkdownString(bodyContent, { supportThemeIcons: true });
		markdown.baseUri = parsedPromptFile.uri;
		const renderedMarkdown = this.editorPreviewDisposables.add(this.markdownRendererService.render(markdown));
		this.editorPreviewBodyContainer.appendChild(renderedMarkdown.element);
		return true;
	}

	private stringifyPreviewValue(value: IValue): string {
		switch (value.type) {
			case 'scalar':
				return value.value;
			case 'sequence':
				if (value.items.every(item => item.type === 'scalar')) {
					return value.items.map(item => item.value).join('\n');
				}
				return JSON.stringify(this.toPreviewObject(value), null, 2);
			case 'map':
				return JSON.stringify(this.toPreviewObject(value), null, 2);
		}
	}

	private toPreviewObject(value: IValue): unknown {
		switch (value.type) {
			case 'scalar':
				return value.value;
			case 'sequence':
				return value.items.map(item => this.toPreviewObject(item));
			case 'map': {
				const entries: Record<string, unknown> = {};
				for (const property of value.properties) {
					entries[property.key.value] = this.toPreviewObject(property.value);
				}
				return entries;
			}
		}
	}

	private clearEditorPreview(): void {
		this.editorPreviewRenderScheduler.cancel();
		this.editorPreviewDisposables.clear();
		if (this.editorPreviewIssuesContainer) {
			DOM.clearNode(this.editorPreviewIssuesContainer);
		}
		if (this.editorPreviewFrontMatterContainer) {
			DOM.clearNode(this.editorPreviewFrontMatterContainer);
		}
		if (this.editorPreviewBodyContainer) {
			DOM.clearNode(this.editorPreviewBodyContainer);
		}
	}

	private disposeBuiltinEditingSessions(): void {
		for (const session of this.builtinEditingSessions.values()) {
			session.model.dispose();
		}
		this.builtinEditingSessions.clear();
	}

	private disposeBuiltinEditingSession(uri: URI): void {
		const key = uri.toString();
		const session = this.builtinEditingSessions.get(key);
		if (!session) {
			return;
		}

		session.model.dispose();
		this.builtinEditingSessions.delete(key);
	}

	//#region Marketplace Detail

	private scheduleDetailScrollableScan(scrollable: DomScrollableElement | undefined, pendingUpdate: MutableDisposable<IDisposable>): void {
		if (!scrollable) {
			return;
		}
		scrollable.scanDomNode();
		const scrollableNode = scrollable.getDomNode();
		pendingUpdate.value = DOM.scheduleAtNextAnimationFrame(DOM.getWindow(scrollableNode), () => scrollable.scanDomNode());
	}

	private createMarketplaceDetail(parent: HTMLElement): void {
		this.marketplaceDetailContainer = DOM.append(parent, $('.marketplace-detail-container'));
		const detailBody = $('.marketplace-detail-editor-container');
		this.marketplaceDetailScrollable = this.editorDisposables.add(new DomScrollableElement(detailBody, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Visible,
			useShadows: false,
		}));
		const scrollableNode = this.marketplaceDetailScrollable.getDomNode();
		scrollableNode.classList.add('marketplace-detail-scrollable');
		this.marketplaceDetailContainer.appendChild(scrollableNode);
		this.embeddedMarketplaceDetail = this.editorDisposables.add(this.instantiationService.createInstance(EmbeddedMarketplaceDetail, detailBody, {
			getSourceLabel: sourceId => this.marketplaceService.sources.find(source => source.id === sourceId)?.displayName ?? sourceId,
			install: resource => this.marketplaceInstallService.install(resource),
			runPrompt: prompt => this.runMarketplacePrompt(prompt),
			openExternal: resource => this.openMarketplaceExternal(resource),
		}));
		const resizeObserver = this.editorDisposables.add(new DOM.DisposableResizeObserver(
			'AICustomizationManagementEditor.marketplaceDetailScrollable',
			() => this.scheduleDetailScrollableScan(this.marketplaceDetailScrollable, this.marketplaceDetailScrollUpdate),
			DOM.getWindow(scrollableNode),
		));
		this.editorDisposables.add(resizeObserver.observe(scrollableNode));
		this.editorDisposables.add(this.embeddedMarketplaceDetail.onDidChangeContent(() => {
			this.scheduleDetailScrollableScan(this.marketplaceDetailScrollable, this.marketplaceDetailScrollUpdate);
		}));
		const backButton = DOM.append(this.embeddedMarketplaceDetail.leadingSlot, $('button.editor-back-button')) as HTMLButtonElement;
		this.marketplaceDetailBackButton = backButton;
		backButton.type = 'button';
		backButton.setAttribute('aria-label', localize('backToCustomizationDiscovery', "Back to Browse"));
		this.marketplaceDetailBackHover = this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), backButton, localize('backToCustomizationDiscoveryTooltip', "Back to Browse")));
		const backIcon = DOM.append(backButton, $(`.codicon.codicon-${Codicon.arrowLeft.id}.editor-action-button-icon`));
		backIcon.setAttribute('aria-hidden', 'true');
		this.editorDisposables.add(DOM.addDisposableListener(backButton, DOM.EventType.CLICK, () => this.goBackFromMarketplaceDetail()));
		const marketplaceHeader = this.embeddedMarketplaceDetail.headerElement;
		this.editorDisposables.add(DOM.addDisposableListener(detailBody, DOM.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.keyCode === KeyCode.Escape && !event.defaultPrevented) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				this.goBackFromMarketplaceDetail();
				return;
			}
			const isArrowKey = keyboardEvent.keyCode === KeyCode.UpArrow || keyboardEvent.keyCode === KeyCode.DownArrow;
			if (event.defaultPrevented || (isArrowKey && !isHeaderControl(marketplaceHeader, event.target)) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
				return;
			}
			const scrollable = this.marketplaceDetailScrollable;
			if (!scrollable) {
				return;
			}
			const { scrollTop } = scrollable.getScrollPosition();
			const { height, scrollHeight } = scrollable.getScrollDimensions();
			let nextScrollTop: number;
			switch (keyboardEvent.keyCode) {
				case KeyCode.UpArrow:
					nextScrollTop = scrollTop - 40;
					break;
				case KeyCode.DownArrow:
					nextScrollTop = scrollTop + 40;
					break;
				case KeyCode.PageUp:
					nextScrollTop = scrollTop - height;
					break;
				case KeyCode.PageDown:
					nextScrollTop = scrollTop + height;
					break;
				case KeyCode.Home:
					nextScrollTop = 0;
					break;
				case KeyCode.End:
					nextScrollTop = scrollHeight;
					break;
				default:
					return;
			}
			scrollable.setScrollPosition({ scrollTop: nextScrollTop });
			keyboardEvent.preventDefault();
			keyboardEvent.stopPropagation();
		}));
	}

	private showMarketplaceDetail(resource: ICustomizationMarketplaceResource, origin: ICustomizationMarketplaceOrigin, preserveFocus?: boolean): void {
		this.showGenericMarketplaceDetail(resource, origin, preserveFocus);
	}

	private ensureMarketplaceDetailInstallState(): void {
		if (this.viewMode !== 'pluginDetail' || !this.marketplaceDetailResource || !this.marketplaceDetailOrigin) {
			return;
		}
		if (this.marketplaceInstallService.getInstallState(this.marketplaceDetailResource).kind !== 'unavailable') {
			return;
		}
		this.embeddedPluginDetail?.clearInput();
		this.showGenericMarketplaceDetail(this.marketplaceDetailResource, this.marketplaceDetailOrigin);
	}

	private showGenericMarketplaceDetail(resource: ICustomizationMarketplaceResource, origin: ICustomizationMarketplaceOrigin, preserveFocus?: boolean): void {
		this.marketplaceDetailResource = resource;
		this.marketplaceDetailOrigin = origin;
		this.viewMode = 'marketplaceDetail';
		this.embeddedMarketplaceDetail?.setInput(resource);
		this.updateContentVisibility();
		this.marketplaceDetailScrollable?.setScrollPosition({ scrollTop: 0 });
		this.marketplaceDetailScrollable?.scanDomNode();
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (!preserveFocus) {
			this.focusDetailPage();
		}
	}

	private goBackFromMarketplaceDetail(preserveFocus?: boolean): void {
		const origin = this.marketplaceDetailOrigin;
		this.marketplaceDetailOrigin = undefined;
		this.marketplaceDetailResource = undefined;
		this.embeddedMarketplaceDetail?.clearInput();
		this.viewMode = 'list';
		this.updateContentVisibility();
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (!preserveFocus) {
			if (origin) {
				this.welcomePage?.restoreMarketplaceItemFocus(origin);
			} else {
				this.welcomePage?.focus();
			}
		}
	}

	private async openMarketplaceExternal(resource: URI | string): Promise<void> {
		try {
			await this.openerService.open(resource, { openExternal: true, allowCommands: false, allowContributedOpeners: false });
		} catch (error) {
			this.notificationService.error(localize('marketplaceDetail.openError', "Could not open the customization resource. {0}", getErrorMessage(error)));
		}
	}

	//#endregion

	//#region MCP Server Install Form

	/**
	 * Shows the form that configures an MCP server installation over the current page, which is
	 * back as it was once the form closes. Resolves with the submitted answers, or with `undefined`
	 * when the form is cancelled or the user navigates elsewhere.
	 */
	private collectMcpServerInstallConfiguration(request: IAgentCustomizationInstallationConfigurationRequest, token: CancellationToken): Promise<IAgentCustomizationInstallationAnswers | undefined> {
		// A newer installation replaces one that is still being configured.
		this.mcpInstallPage.clear();
		if (token.isCancellationRequested) {
			return Promise.resolve(undefined);
		}
		return new Promise(resolve => {
			const returnFocus = DOM.getActiveElement();
			const store = new DisposableStore();
			const content = this.contentInner;
			const container = DOM.append(content, $('.mcp-install-container'));
			const form = store.add(this.instantiationService.createInstance(McpServerInstallForm, container, request));
			// Hides the current page without changing it.
			content.classList.add('configuring-installation');
			store.add(toDisposable(() => {
				container.remove();
				content.classList.remove('configuring-installation');
				// Has no effect once the form was submitted.
				resolve(undefined);
			}));
			store.add(form.onDidSubmit(answers => {
				resolve(answers);
				this.closeMcpServerInstallPage();
			}));
			store.add(form.onDidCancel(() => this.closeMcpServerInstallPage()));
			store.add(token.onCancellationRequested(() => this.closeMcpServerInstallPage()));
			this.mcpInstallPage.value = { form, returnFocus, dispose: () => store.dispose() };
			form.focus();
		});
	}

	/** Closes the install form and returns focus to where the installation was started. */
	private closeMcpServerInstallPage(): void {
		const returnFocus = this.mcpInstallPage.value?.returnFocus;
		this.mcpInstallPage.clear();
		// The page below may have missed a layout while it was hidden.
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (DOM.isHTMLElement(returnFocus) && returnFocus.offsetParent) {
			returnFocus.focus();
		} else {
			this.focus();
		}
	}

	//#endregion

	//#region Embedded MCP Server Detail

	private createEmbeddedMcpDetail(): void {
		if (!this.mcpDetailContainer) {
			return;
		}

		const detailBody = $('.mcp-detail-editor-container');
		this.mcpDetailScrollable = this.editorDisposables.add(new DomScrollableElement(detailBody, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			useShadows: false,
		}));
		const scrollableNode = this.mcpDetailScrollable.getDomNode();
		scrollableNode.classList.add('mcp-detail-editor-scrollable');
		this.mcpDetailContainer.appendChild(scrollableNode);
		const resizeObserver = this.editorDisposables.add(new DOM.DisposableResizeObserver(
			'AICustomizationManagementEditor.mcpDetailScrollable',
			() => this.scheduleDetailScrollableScan(this.mcpDetailScrollable, this.mcpDetailScrollUpdate),
			DOM.getWindow(scrollableNode),
		));
		this.editorDisposables.add(resizeObserver.observe(scrollableNode));

		this.embeddedMcpDetail = this.editorDisposables.add(this.instantiationService.createInstance(EmbeddedMcpServerDetail, detailBody, {
			openMigrationPage: () => void this.startCustomizationMigration(CustomizationMigrationCategoryId.McpServers),
		}));
		const firstTitleAction = this.embeddedMcpDetail.titleActions.firstChild;
		this.mcpMigrationDetailActions = this.createMigrationDetailActions(this.embeddedMcpDetail.titleActions);
		if (firstTitleAction) {
			this.embeddedMcpDetail.titleActions.insertBefore(this.mcpMigrationDetailActions.delete.element, firstTitleAction);
			this.embeddedMcpDetail.titleActions.insertBefore(this.mcpMigrationDetailActions.migrate.element, firstTitleAction);
		}
		this.editorDisposables.add(this.embeddedMcpDetail.onDidChangeContent(() => {
			this.scheduleDetailScrollableScan(this.mcpDetailScrollable, this.mcpDetailScrollUpdate);
		}));

		// Back button rendered into the detail's leading slot
		const backButton = DOM.append(this.embeddedMcpDetail.leadingSlot, $<HTMLButtonElement>('button.editor-back-button'));
		this.mcpDetailBackButton = backButton;
		backButton.setAttribute('type', 'button');
		backButton.setAttribute('aria-label', localize('backToCustomizationDiscovery', "Back to Browse"));
		this.mcpDetailBackHover = this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), backButton, localize('backToCustomizationDiscoveryTooltip', "Back to Browse")));
		const backIconEl = DOM.append(backButton, $(`.codicon.codicon-${Codicon.arrowLeft.id}.editor-action-button-icon`));
		backIconEl.setAttribute('aria-hidden', 'true');
		this.editorDisposables.add(DOM.addDisposableListener(backButton, 'click', () => {
			this.goBackFromMcpDetail();
		}));
	}

	private async showEmbeddedMcpDetail(server: IMcpServerDetailInput, origin: CustomizationDetailBaseOrigin = this.getCurrentDetailBaseOrigin(), migrationDetail?: IMigrationDetailContext): Promise<void> {
		if (!this.embeddedMcpDetail) {
			this.createEmbeddedMcpDetail();
		}
		if (!this.embeddedMcpDetail) {
			return;
		}

		this.mcpDetailOrigin = origin;
		this.currentMigrationDetail = migrationDetail;
		this.viewMode = 'mcpDetail';
		this.mcpDetailInput = server;
		this.updateContentVisibility();

		this.mcpDetailDisposables.clear();
		this.embeddedMcpDetail.setInput(server);
		this.mcpDetailScrollable?.setScrollPosition({ scrollTop: 0 });
		this.mcpDetailScrollable?.scanDomNode();
		const label = this.getDetailOriginLabel(origin);
		this.mcpDetailBackButton?.setAttribute('aria-label', label);
		this.mcpDetailBackHover?.update(label);
		this.refreshMcpDetailMigrationState();
		this.updateMigrationDetailActions();
		void this.refreshCustomizationMigrationInfo();

		if (this.dimension) {
			this.layout(this.dimension);
		}
		this.focusDetailPage();
	}

	private goBackFromMcpDetail(preserveFocus?: boolean): void {
		const origin = this.mcpDetailOrigin;
		this.mcpDetailOrigin = undefined;
		this.currentMigrationDetail = undefined;
		this.mcpDetailDisposables.clear();
		this.mcpDetailInput = undefined;
		this.embeddedMcpDetail?.clearInput();
		this.updateMigrationDetailActions();
		void this.restoreDetailOrigin(origin, preserveFocus);
	}

	/** Keeps an open MCP detail in sync when the agent host reports new metadata for its server. */
	private refreshEmbeddedMcpDetail(): void {
		const current = this.mcpDetailInput;
		if (!current || !this.embeddedMcpDetail || this.viewMode !== 'mcpDetail') {
			return;
		}
		const updated = this.mcpListWidget?.getUpdatedServerDetail(current.id);
		if (!updated) {
			return;
		}
		this.mcpDetailInput = updated;
		this.embeddedMcpDetail.updateInput(updated);
	}

	private refreshMcpDetailMigrationState(): void {
		if (!this.mcpDetailInput || !this.embeddedMcpDetail || this.viewMode !== 'mcpDetail') {
			return;
		}
		this.embeddedMcpDetail.setMigratable(isMcpServerDetailMigratable(this.mcpDetailInput, this.getMcpServerMigrationCandidates()));
		const exclusion = findMcpServerDetailMigrationEntry(this.mcpDetailInput, this.getMcpMigrationExclusions());
		this.embeddedMcpDetail.setManualReviewReason(exclusion ? this.getMcpMigrationExclusionReason(exclusion) : undefined);
	}

	private getMcpServerMigrationCandidates(): readonly IMcpServerCustomizationMigrationCandidate[] {
		return (this.customizationsByMigrationCategory.get(CustomizationMigrationCategoryId.McpServers) ?? [])
			.filter(isMcpServerCustomizationMigrationCandidate);
	}

	private createMigrationDetailActions(parent: HTMLElement): IMigrationDetailActions {
		const deleteAction = this.editorDisposables.add(new Button(parent, {
			...defaultButtonStyles,
			secondary: true,
			buttonSecondaryBackground: 'transparent',
			buttonSecondaryForeground: 'var(--vscode-foreground)',
			buttonSecondaryHoverBackground: 'var(--vscode-toolbar-hoverBackground)',
			buttonSecondaryBorder: 'transparent',
			ariaLabel: localize('deleteCustomizationActionAriaLabel', "Delete customization"),
		}));
		deleteAction.element.classList.add('migration-detail-action');
		deleteAction.label = localize('delete', "Delete");
		this.editorDisposables.add(deleteAction.onDidClick(() => {
			void this.deleteCurrentMigrationDetail().catch(error => this.notificationService.error(
				localize('deleteCustomizationFailed', "Could not delete the customization: {0}", getErrorMessage(error))
			));
		}));

		const migrate = this.editorDisposables.add(new Button(parent, {
			...defaultButtonStyles,
			ariaLabel: localize('migrateCustomization', "Migrate customization"),
		}));
		migrate.element.classList.add('migration-detail-action');
		migrate.label = localize('migrate', "Migrate...");
		this.editorDisposables.add(migrate.onDidClick(() => {
			void this.migrateCurrentMigrationDetail().catch(error => this.notificationService.error(
				localize('migrateCustomizationFailed', "Could not migrate the customization: {0}", getErrorMessage(error))
			));
		}));

		const actions = { migrate, delete: deleteAction };
		this.updateMigrationDetailActionButtons(actions, undefined);
		return actions;
	}

	private updateMigrationDetailActions(): void {
		this.updateMigrationDetailActionButtons(this.editorMigrationDetailActions, this.viewMode === 'editor' ? this.currentMigrationDetail : undefined);
		this.updateMigrationDetailActionButtons(this.mcpMigrationDetailActions, this.viewMode === 'mcpDetail' ? this.currentMigrationDetail : undefined);
	}

	private updateMigrationDetailWarning(): void {
		if (this.editorMigrationDetailWarning) {
			this.editorMigrationDetailWarning.style.display = this.currentMigrationDetail?.item.promptType === PromptsType.prompt ? '' : 'none';
		}
		this.updateHookMigrationNotice();
	}

	/**
	 * Shows why the open hook file may not work in Copilot sessions. A file that Migrate with Agent can
	 * migrate here links to the migration page, unless the user came from it; other Local-format hooks,
	 * such as plugin hooks, show the list's explanation.
	 */
	private updateHookMigrationNotice(): void {
		if (!this.editorHookMigrationNotice || !this.editorHookMigrationNoticeMessage || !this.editorHookMigrationNoticeLink) {
			return;
		}
		const uri = this.viewMode === 'editor' && this.currentEditingPromptType === PromptsType.hook ? this.currentEditingUri : undefined;
		const isCandidate = !!uri && (this.customizationsByMigrationCategory.get(CustomizationMigrationCategoryId.Hooks) ?? [])
			.some(candidate => isFileCustomizationMigrationCandidate(candidate) && isEqual(candidate.uri, uri));
		const message = isCandidate ? getLocalFormatHookMessage() : uri ? this.currentLocalFormatHookMessage : undefined;
		const wasVisible = this.editorHookMigrationNotice.style.display !== 'none';
		this.editorHookMigrationNotice.style.display = message ? '' : 'none';
		this.editorHookMigrationNoticeMessage.textContent = message ?? '';
		this.editorHookMigrationNoticeLink.style.display = isCandidate && !this.currentMigrationDetail ? '' : 'none';
		if (wasVisible !== !!message && this.dimension) {
			this.layout(this.dimension);
		}
	}

	private updateMigrationDetailActionButtons(actions: IMigrationDetailActions | undefined, detail: IMigrationDetailContext | undefined): void {
		if (!actions) {
			return;
		}
		actions.delete.element.style.display = detail ? '' : 'none';
		if (!detail) {
			actions.migrate.element.style.display = 'none';
			return;
		}
		const actionState = this.getMigrationItemActionState(detail.item);
		actions.migrate.element.style.display = actionState.isMigratable ? '' : 'none';
		actions.migrate.enabled = actionState.canMigrate;
		actions.delete.enabled = actionState.canDelete;
		actions.migrate.element.setAttribute('aria-label', localize('migrateNamedCustomization', "Migrate {0}", detail.item.label));
		actions.delete.element.setAttribute('aria-label', localize('deleteNamedCustomization', "Delete {0}", detail.item.label));
	}

	private async migrateCurrentMigrationDetail(): Promise<void> {
		const detail = this.currentMigrationDetail;
		if (!detail) {
			return;
		}
		const saveRequest = this.viewMode === 'editor' ? this.createExistingCustomizationSaveRequest() : undefined;
		if (saveRequest) {
			await this.saveExistingCustomization(saveRequest);
			this._editorContentChanged = false;
			this._editorHasUncommittedSave = false;
			this.resetEditorSaveIndicator();
		}
		await this.migrateMigrationItem(detail.item);
	}

	private async deleteCurrentMigrationDetail(): Promise<void> {
		const detail = this.currentMigrationDetail;
		if (!detail || !await this.deleteMigrationItem(detail.item) || this.currentMigrationDetail !== detail) {
			return;
		}
		this._editorContentChanged = false;
		this._editorHasUncommittedSave = false;
		this.showCustomizationMigrationDashboard();
	}

	//#endregion

	//#region Embedded Connector Detail

	private createEmbeddedConnectorDetail(): void {
		if (!this.connectorDetailContainer) {
			return;
		}
		const detailBody = $('.connector-detail-editor-container');
		const scrollable = this.connectorDetailScrollable = this.editorDisposables.add(new DomScrollableElement(detailBody, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Visible,
			useShadows: false,
		}));
		const scrollableNode = scrollable.getDomNode();
		scrollableNode.classList.add('connector-detail-editor-scrollable');
		this.connectorDetailContainer.appendChild(scrollableNode);
		// Focusing an offscreen link can scroll the DOM without moving the custom thumb.
		this.editorDisposables.add(DOM.addDisposableListener(detailBody, DOM.EventType.SCROLL, () => scrollable.scanDomNode()));
		const resizeObserver = this.editorDisposables.add(new DOM.DisposableResizeObserver(
			'AICustomizationManagementEditor.connectorDetailScrollable',
			() => this.scheduleDetailScrollableScan(this.connectorDetailScrollable, this.connectorDetailScrollUpdate),
			DOM.getWindow(scrollableNode),
		));
		this.editorDisposables.add(resizeObserver.observe(scrollableNode));

		this.embeddedConnectorDetail = this.editorDisposables.add(this.instantiationService.createInstance(
			EmbeddedConnectorDetail,
			detailBody,
			() => this.goBackFromConnectorDetail(),
		));
		this.editorDisposables.add(this.embeddedConnectorDetail.onDidChangeContent(() => {
			this.scheduleDetailScrollableScan(this.connectorDetailScrollable, this.connectorDetailScrollUpdate);
		}));
		const connectorHeader = this.embeddedConnectorDetail.headerElement;
		this.editorDisposables.add(DOM.addDisposableListener(detailBody, DOM.EventType.KEY_DOWN, event => {
			this.scrollDetailWithKeyboard(new StandardKeyboardEvent(event), this.connectorDetailScrollable, connectorHeader);
		}));
		const backButton = DOM.append(this.embeddedConnectorDetail.leadingSlot, $<HTMLButtonElement>('button.editor-back-button'));
		this.connectorDetailBackButton = backButton;
		backButton.type = 'button';
		backButton.setAttribute('aria-label', localize('backToMcpServersList', "Back to MCP servers"));
		this.connectorDetailBackHover = this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), backButton, localize('backToMcpServersListTooltip', "Back to MCP servers")));
		const backIcon = DOM.append(backButton, $(`.codicon.codicon-${Codicon.arrowLeft.id}`));
		backIcon.setAttribute('aria-hidden', 'true');
		this.editorDisposables.add(DOM.addDisposableListener(backButton, 'click', () => this.goBackFromConnectorDetail()));
	}

	private showEmbeddedConnectorDetail(connector: ICopilotConnector): void {
		if (!this.embeddedConnectorDetail) {
			return;
		}
		this.viewMode = 'connectorDetail';
		this.updateContentVisibility();
		this.embeddedConnectorDetail.setInput(connector);
		this.connectorDetailScrollable?.setScrollPosition({ scrollTop: 0 });
		this.connectorDetailScrollable?.scanDomNode();
		if (this.dimension) {
			this.layout(this.dimension);
		}
		this.focusDetailPage();
	}

	private goBackFromConnectorDetail(preserveFocus?: boolean): void {
		this.embeddedConnectorDetail?.clearInput();
		this.viewMode = 'list';
		this.updateContentVisibility();
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (!preserveFocus) {
			this.mcpListWidget?.focusSearch();
		}
	}

	//#endregion

	//#region Embedded Plugin Detail

	private createEmbeddedPluginDetail(): void {
		if (!this.pluginDetailContainer) {
			return;
		}

		const detailBody = $('.plugin-detail-editor-container');
		this.pluginDetailScrollable = this.editorDisposables.add(new DomScrollableElement(detailBody, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Visible,
			useShadows: false,
		}));
		const scrollableNode = this.pluginDetailScrollable.getDomNode();
		scrollableNode.classList.add('plugin-detail-editor-scrollable');
		this.pluginDetailContainer.appendChild(scrollableNode);
		const resizeObserver = this.editorDisposables.add(new DOM.DisposableResizeObserver(
			'AICustomizationManagementEditor.pluginDetailScrollable',
			() => this.scheduleDetailScrollableScan(this.pluginDetailScrollable, this.pluginDetailScrollUpdate),
			DOM.getWindow(scrollableNode),
		));
		this.editorDisposables.add(resizeObserver.observe(scrollableNode));

		this.embeddedPluginDetail = this.editorDisposables.add(this.instantiationService.createInstance(EmbeddedAgentPluginDetail, detailBody));
		this.editorDisposables.add(this.embeddedPluginDetail.onDidChangeContent(() => {
			this.scheduleDetailScrollableScan(this.pluginDetailScrollable, this.pluginDetailScrollUpdate);
		}));
		this.editorDisposables.add(this.embeddedPluginDetail.onDidRequestOpenSkill(uri => {
			this.openSkillFromPluginDetail(uri);
		}));
		this.editorDisposables.add(this.embeddedPluginDetail.onDidRequestOpenAgent(uri => {
			this.openPromptsItemFromPluginDetail(AICustomizationManagementSection.Agents, uri);
		}));
		this.editorDisposables.add(this.embeddedPluginDetail.onDidRequestOpenSection(section => {
			this.openSectionFromPluginDetail(section);
		}));
		this.editorDisposables.add(this.embeddedPluginDetail.onDidUninstall(() => {
			this.goBackFromPluginDetail();
		}));
		this.editorDisposables.add(this.embeddedPluginDetail.onDidBecomeUnavailable(() => {
			if (this.viewMode === 'pluginDetail') {
				// The user didn't navigate, for example they switched to another chat, so focus only moves if it was on the page.
				this.goBackFromPluginDetail(!!this.embeddedPluginDetail && !DOM.isAncestorOfActiveElement(this.embeddedPluginDetail.element));
			}
		}));

		// Back button rendered into the detail's leading slot
		const backButton = DOM.append(this.embeddedPluginDetail.leadingSlot, $<HTMLButtonElement>('button.editor-back-button'));
		this.pluginDetailBackButton = backButton;
		backButton.setAttribute('type', 'button');
		backButton.setAttribute('aria-label', localize('backToCustomizationDiscovery', "Back to Browse"));
		this.pluginDetailBackHover = this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), backButton, localize('backToCustomizationDiscoveryTooltip', "Back to Browse")));
		const backIconEl = DOM.append(backButton, $(`.codicon.codicon-${Codicon.arrowLeft.id}`));
		backIconEl.setAttribute('aria-hidden', 'true');
		this.editorDisposables.add(DOM.addDisposableListener(backButton, 'click', () => {
			this.goBackFromPluginDetail();
		}));
		const pluginHeader = this.embeddedPluginDetail.headerElement;
		this.editorDisposables.add(DOM.addDisposableListener(detailBody, DOM.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.keyCode === KeyCode.Escape && !event.defaultPrevented) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				this.goBackFromPluginDetail();
				return;
			}
			this.scrollDetailWithKeyboard(keyboardEvent, this.pluginDetailScrollable, pluginHeader);
		}));
	}

	/** Scrolls a detail page's custom scrollable with arrow (from header controls), page, Home and End keys. */
	private scrollDetailWithKeyboard(keyboardEvent: StandardKeyboardEvent, scrollable: DomScrollableElement | undefined, header: HTMLElement): void {
		const event = keyboardEvent.browserEvent;
		const isArrowKey = keyboardEvent.keyCode === KeyCode.UpArrow || keyboardEvent.keyCode === KeyCode.DownArrow;
		if (event.defaultPrevented || (isArrowKey && !isHeaderControl(header, event.target)) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
			return;
		}
		if (!scrollable) {
			return;
		}
		const { scrollTop } = scrollable.getScrollPosition();
		const { height, scrollHeight } = scrollable.getScrollDimensions();
		let nextScrollTop: number;
		switch (keyboardEvent.keyCode) {
			case KeyCode.UpArrow:
				nextScrollTop = scrollTop - 40;
				break;
			case KeyCode.DownArrow:
				nextScrollTop = scrollTop + 40;
				break;
			case KeyCode.PageUp:
				nextScrollTop = scrollTop - height;
				break;
			case KeyCode.PageDown:
				nextScrollTop = scrollTop + height;
				break;
			case KeyCode.Home:
				nextScrollTop = 0;
				break;
			case KeyCode.End:
				nextScrollTop = scrollHeight;
				break;
			default:
				return;
		}

		scrollable.setScrollPosition({ scrollTop: nextScrollTop });
		keyboardEvent.preventDefault();
		keyboardEvent.stopPropagation();
	}

	private async showEmbeddedPluginDetail(item: PluginDetailInput, origin: CustomizationDetailBaseOrigin = this.getCurrentDetailBaseOrigin(), preserveFocus?: boolean): Promise<void> {
		if (!this.embeddedPluginDetail) {
			return;
		}

		this.pluginDetailInput = item;
		this.pluginDetailOrigin = origin;
		this.viewMode = 'pluginDetail';
		this.updatePluginDetailBackButton();
		this.updateContentVisibility();

		this.pluginDetailDisposables.clear();
		this.embeddedPluginDetail.setInput(item);
		this.pluginDetailScrollable?.scanDomNode();

		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (!preserveFocus) {
			this.focusDetailPage();
		}
	}

	private updatePluginDetailBackButton(): void {
		const label = this.getDetailOriginLabel(this.pluginDetailOrigin);
		this.pluginDetailBackButton?.setAttribute('aria-label', label);
		this.pluginDetailBackHover?.update(label);
	}

	private async openSkillFromPluginDetail(uri: URI): Promise<void> {
		await this.openPromptsItemFromPluginDetail(AICustomizationManagementSection.Skills, uri);
	}

	private async openPromptsItemFromPluginDetail(section: AICustomizationManagementSection, uri: URI): Promise<void> {
		const pluginItem = this.pluginDetailInput;
		const pluginOrigin = this.pluginDetailOrigin;
		if (!pluginItem || !pluginOrigin) {
			return;
		}
		this.viewMode = 'list';
		this.selectedSection = section;
		this.sectionContextKey.set(section);
		this.storageService.store(AI_CUSTOMIZATION_MANAGEMENT_SELECTED_SECTION_KEY, section, StorageScope.PROFILE, StorageTarget.USER);
		this.updateContentVisibility();
		// Sync the sidebar before awaiting: count updates re-splice it and re-fire its
		// selection, which would otherwise navigate back to the stale section.
		this.ensureSectionsListReflectsActiveSection(section);
		const navigationGeneration = this.contentNavigationGeneration;
		await this.listWidget.setSection(section);
		const modelSection = ITEMS_MODEL_SECTIONS.find(s => s === section);
		if (modelSection) {
			await this.itemsModel.whenSectionLoaded(modelSection);
			if (!isCurrentPluginContributionNavigation(navigationGeneration, this.contentNavigationGeneration, section, this.selectedSection, this.viewMode === 'list')) {
				return;
			}
			const pluginUri = isHarnessPluginDetailInput(pluginItem) ? pluginItem.plugin.contentUri : undefined;
			const items = this.itemsModel.getItems(modelSection).get().filter(item => pluginUri && item.pluginUri && isEqual(item.pluginUri, pluginUri));
			const resolvedUri = section === AICustomizationManagementSection.Skills
				? resolvePluginSkillUri(uri, items)
				: uri;
			const item = resolvedUri ? items.find(item => isEqual(item.uri, resolvedUri)) : undefined;
			if (item) {
				void this.openCustomizationItem(item, { kind: 'pluginDetail', item: pluginItem, origin: pluginOrigin });
			}
		}
		this.ensureSectionsListReflectsActiveSection(section);
		if (this.dimension) {
			this.layout(this.dimension);
		}
	}

	private openSectionFromPluginDetail(section: AICustomizationManagementSection): void {
		this.pluginDetailDisposables.clear();
		this.embeddedPluginDetail?.clearInput();
		this.pluginDetailInput = undefined;
		this.pluginDetailOrigin = undefined;
		this.viewMode = 'list';
		this.updateContentVisibility();
		this.selectSectionById(section);
	}

	/**
	 * Public method to show the detail of the plugin the active harness reports installed at `pluginUri` from any
	 * section (e.g. from "Show Plugin" context menu). Saves the current section so the back button returns the user to
	 * it. When the harness reports no such plugin, such as a plugin VS Code provides to an Agent Host session, searches
	 * the Plugins section for `name` instead.
	 */
	public async showPluginDetail(pluginUri: URI | undefined, name: string): Promise<void> {
		const plugin = pluginUri && this.pluginListWidget?.getInstalledPluginDetailInput(pluginUri);
		if (plugin) {
			await this.showEmbeddedPluginDetail(plugin);
			return;
		}
		this.selectSection(AICustomizationManagementSection.Plugins);
		this.pluginListWidget?.setSearchQuery(name);
	}

	private goBackFromPluginDetail(preserveFocus?: boolean): void {
		const origin = this.pluginDetailOrigin;
		this.pluginDetailDisposables.clear();
		this.embeddedPluginDetail?.clearInput();
		this.pluginDetailInput = undefined;
		this.pluginDetailOrigin = undefined;
		this.marketplaceDetailOrigin = undefined;
		this.marketplaceDetailResource = undefined;
		this.embeddedMarketplaceDetail?.clearInput();
		void this.restoreDetailOrigin(origin, preserveFocus);
	}

	//#endregion

}
