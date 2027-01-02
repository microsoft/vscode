/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { applyEdits, removeProperty } from '../../../../../base/common/jsonEdit.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { basename, dirname, isEqualOrParent } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { getCodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Categories } from '../../../../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { hasReadableCustomizationContent } from '../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../../platform/files/common/files.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { CustomizationMarketplaceSources } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { isPhoneLayout } from '../../../../browser/parts/sessions/mobileLayout.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IsPhoneLayoutContext } from '../../../../common/contextkeys.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { AICustomizationSources, getCustomizationMigrationHintDismissedStorageKey, IAICustomizationMarketplaceOpenTarget, IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { IActiveChatSessionService } from '../../common/activeChatSessionService.js';
import { ICustomizationMarketplaceInstallService } from '../../common/customizationMarketplaceInstallService.js';
import { createConnectorUpgradeMcpSource, createConnectorUpgradePluginSource, findConnectorUpgradeTarget, getCurrentConnectorUpgradePlugin, getCurrentConnectorUpgradeServer, getMatchingInstalledMcpServers, getMatchingInstalledPlugins, isMatchingConnectorPlugin, upgradeSourcesToConnector } from '../../common/connectorUpgrade.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { IAgentPluginService } from '../../common/plugins/agentPluginService.js';
import { PromptsType } from '../../common/promptSyntax/promptTypes.js';
import { IPromptsService, PromptsStorage } from '../../common/promptSyntax/service/promptsService.js';
import { ICustomizationMigrationHint } from '../../common/promptSyntax/service/customizationMigrationService.js';
import { ICustomizationMigrationTelemetryService } from '../../common/promptSyntax/service/customizationMigrationTelemetryService.js';
import { CHAT_CATEGORY } from '../actions/chatActions.js';
import { IChatWidgetService } from '../chat.js';
import { getPluginManagedByOrganizationMessage, isPluginRequiredByPolicy, removePluginWithMarketplaceOwnership } from '../agentPluginActions.js';
import { IMcpWorkbenchService } from '../../../mcp/common/mcpTypes.js';
import { ICopilotConnectorsService, toCopilotConnectorMarketplaceEntry } from './copilotConnectorsService.js';
import {
	AI_CUSTOMIZATION_ITEM_DISABLED_KEY,
	AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY,
	AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY,
	AI_CUSTOMIZATION_ITEM_STORAGE_KEY,
	AI_CUSTOMIZATION_ITEM_TYPE_KEY,
	AI_CUSTOMIZATION_ITEM_URI_KEY,
	AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID,
	AI_CUSTOMIZATION_MANAGEMENT_EDITOR_INPUT_ID,
	AICustomizationManagementOpenEditorTarget,
	AICustomizationManagementCommands,
	AICustomizationManagementItemMenuId,
	AICustomizationManagementSyntheticItemMenuId,
	AICustomizationManagementSection,
	AICustomizationSource,
	DELETE_AI_CUSTOMIZATION_ID,
	resolveAICustomizationManagementOpenEditorTarget,
	assertAICustomizationManagementSupported,
} from './aiCustomizationManagement.js';
import { AICustomizationManagementEditor, CopilotConnectorDetailOpenResult } from './aiCustomizationManagementEditor.js';
import { AICustomizationManagementEditorInput } from './aiCustomizationManagementEditorInput.js';
import { CUSTOM_AGENT_HOOK_ITEM_KEY_PREFIX } from './aiCustomizationItemSource.js';
import './customizationMarketplace.contribution.js';
import './customizationMigrationAccessibility.js';
import './chatCustomizations.contribution.js';
import { CustomizationMigrationResultToolContribution } from './customizationMigrationResultTool.js';

//#region Telemetry

type CustomizationEditorDeleteItemEvent = {
	promptType: string;
	storage: string;
};

type CustomizationEditorDeleteItemClassification = {
	promptType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of customization being deleted.' };
	storage: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The storage location of the deleted item.' };
	owner: 'joshspicer';
	comment: 'Tracks item deletion in the Agent Customizations editor.';
};

//#endregion

//#region Editor Registration

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		AICustomizationManagementEditor,
		AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID,
		localize('aiCustomizationManagementEditor', "Agent Customizations Editor")
	),
	[
		// Note: Using the class directly since we use a singleton pattern
		new SyncDescriptor(AICustomizationManagementEditorInput as unknown as { new(): AICustomizationManagementEditorInput })
	]
);

//#endregion

//#region Editor Serializer

export class AICustomizationManagementEditorInputSerializer implements IEditorSerializer {

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
	) { }

	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof AICustomizationManagementEditorInput;
	}

	serialize(input: AICustomizationManagementEditorInput): string {
		return '';
	}

	deserialize(instantiationService: IInstantiationService): AICustomizationManagementEditorInput | undefined {
		if (isPhoneLayout(this.layoutService)) {
			return undefined;
		}
		return AICustomizationManagementEditorInput.getOrCreate();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
	AI_CUSTOMIZATION_MANAGEMENT_EDITOR_INPUT_ID,
	AICustomizationManagementEditorInputSerializer
);

//#endregion

//#region Context Menu Actions

/**
 * Type for context passed to actions from list context menus.
 * Handles both direct URI arguments and serialized context objects.
 */
type AICustomizationContext = {
	uri: URI | string;
	name?: string;
	promptType?: PromptsType;
	source?: AICustomizationSource;
	storage?: PromptsStorage;
	skipMarketplaceUninstall?: boolean;
	[key: string]: unknown;
} | URI | string;

/**
 * Extracts a URI from various context formats.
 */
function extractURI(context: AICustomizationContext): URI {
	if (URI.isUri(context)) {
		return context;
	}
	if (typeof context === 'string') {
		return URI.parse(context);
	}
	if (URI.isUri(context.uri)) {
		return context.uri;
	}
	return URI.parse(context.uri as string);
}

/**
 * Extracts storage type from context.
 */
function extractSource(context: AICustomizationContext): AICustomizationSource | undefined {
	if (URI.isUri(context) || typeof context === 'string') {
		return undefined;
	}
	// The item list passes `source`; the discovery page passes `storage`.
	return context.source ?? context.storage;
}

/**
 * Extracts prompt type from context.
 */
function extractPromptType(context: AICustomizationContext): PromptsType | undefined {
	if (URI.isUri(context) || typeof context === 'string') {
		return undefined;
	}
	return context.promptType;
}

/**
 * Extracts the parent plugin URI from context, if present.
 */
function extractPluginUri(context: AICustomizationContext): URI | undefined {
	if (URI.isUri(context) || typeof context === 'string') {
		return undefined;
	}
	const raw = context.pluginUri;
	if (!raw) {
		return undefined;
	}
	return URI.isUri(raw) ? raw : typeof raw === 'string' ? URI.parse(raw) : undefined;
}


/**
 * Extracts the item ID from context (used for identifying individual hooks within a file).
 */
function extractItemId(context: AICustomizationContext): string | undefined {
	if (URI.isUri(context) || typeof context === 'string') {
		return undefined;
	}
	return typeof context.itemId === 'string' ? context.itemId : undefined;
}

function shouldSkipMarketplaceUninstall(context: AICustomizationContext): boolean {
	return !URI.isUri(context) && typeof context !== 'string' && context.skipMarketplaceUninstall === true;
}

/**
 * Parses a hook item ID to extract the original hook type ID and array index.
 * Hook item IDs have the format: `fileUri#originalId[index]`
 * Returns undefined if the ID does not match this format.
 */
function parseHookItemId(itemId: string): { originalId: string; index: number } | undefined {
	const hashIndex = itemId.lastIndexOf('#');
	if (hashIndex < 0) {
		return undefined;
	}
	const fragment = itemId.substring(hashIndex + 1);
	const match = /^([^[]+)\[(\d+)\]$/.exec(fragment);
	if (!match) {
		return undefined;
	}
	return { originalId: match[1], index: parseInt(match[2], 10) };
}

// Open file action
const OPEN_AI_CUSTOMIZATION_MGMT_FILE_ID = 'aiCustomizationManagement.openFile';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: OPEN_AI_CUSTOMIZATION_MGMT_FILE_ID,
			title: localize2('open', "Open"),
			icon: Codicon.goToFile,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		if (!hasReadableCustomizationContent(extractURI(context))) {
			return;
		}
		const editorService = accessor.get(IEditorService);
		const source = extractSource(context);

		const editorPane = await editorService.openEditor({
			resource: extractURI(context)
		});

		const codeEditor = getCodeEditor(editorPane?.getControl());
		if (codeEditor && (source === AICustomizationSources.extension || source === AICustomizationSources.plugin)) {
			codeEditor.updateOptions({
				readOnly: true,
				readOnlyMessage: new MarkdownString(localize('readonlyPluginFile', "This file is provided by a plugin or extension and cannot be edited.")),
			});
		}
	}
});


// Run prompt action
const RUN_PROMPT_MGMT_ID = 'aiCustomizationManagement.runPrompt';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: RUN_PROMPT_MGMT_ID,
			title: localize2('runPrompt', "Run Prompt"),
			icon: Codicon.play,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		const commandService = accessor.get(ICommandService);
		await commandService.executeCommand('workbench.action.chat.run.prompt.current', extractURI(context));
	}
});

// Reveal in Finder/Explorer action
const REVEAL_IN_OS_LABEL = isWindows
	? localize2('revealInWindows', "Reveal in File Explorer")
	: isMacintosh
		? localize2('revealInMac', "Reveal in Finder")
		: localize2('openContainer', "Open Containing Folder");

const REVEAL_AI_CUSTOMIZATION_IN_OS_ID = 'aiCustomizationManagement.revealInOS';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: REVEAL_AI_CUSTOMIZATION_IN_OS_ID,
			title: REVEAL_IN_OS_LABEL,
			icon: Codicon.folderOpened,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		const commandService = accessor.get(ICommandService);
		const uri = extractURI(context);
		// Use existing reveal command
		await commandService.executeCommand('revealFileInOS', uri);
	}
});

// Delete action
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: DELETE_AI_CUSTOMIZATION_ID,
			title: localize2('delete', "Delete"),
			icon: Codicon.trash,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		if (!hasReadableCustomizationContent(extractURI(context))) {
			return;
		}
		const fileService = accessor.get(IFileService);
		const dialogService = accessor.get(IDialogService);
		const telemetryService = accessor.get(ITelemetryService);
		const workspaceService = accessor.get(IAICustomizationWorkspaceService);
		const editorService = accessor.get(IEditorService);

		const uri = extractURI(context);
		const source = extractSource(context);
		const promptType = extractPromptType(context);
		const itemId = extractItemId(context);
		const isSkill = promptType === PromptsType.skill;
		const isHook = promptType === PromptsType.hook;
		if (isSkill && !shouldSkipMarketplaceUninstall(context)) {
			const marketplaceInstallService = accessor.get(ICustomizationMarketplaceInstallService);
			const marketplace = marketplaceInstallService.installations.get().findByTarget({ kind: 'skill', uri });
			if (marketplace) {
				await marketplaceInstallService.uninstall(marketplace.resource);
				return;
			}
		}
		// For skills, use the parent folder name since skills are structured as <skillname>/SKILL.md.
		const fileName = isSkill ? basename(dirname(uri)) : basename(uri);

		// Plugin-provided files: offer to uninstall the plugin
		if (source === AICustomizationSources.plugin) {
			const agentPluginService = accessor.get(IAgentPluginService);
			const plugin = agentPluginService.plugins.get().find(p => isEqualOrParent(uri, p.uri));
			if (plugin && isPluginRequiredByPolicy(plugin)) {
				await dialogService.info(getPluginManagedByOrganizationMessage());
			} else if (plugin) {
				const result = await dialogService.confirm({
					message: localize('cannotDeletePluginItem', "This item is provided by the plugin '{0}'", plugin.label),
					detail: localize('cannotDeletePluginItemDetail', "Individual components from a plugin cannot be removed separately. Would you like to uninstall the entire plugin?"),
					primaryButton: localize('uninstallPlugin', "Uninstall Plugin"),
					type: 'question',
				});
				if (result.confirmed) {
					await plugin.remove?.();
				}
			}
			return;
		}

		// Extension and built-in files cannot be deleted
		if (source === AICustomizationSources.extension || source === AICustomizationSources.builtin) {
			await dialogService.info(
				localize('cannotDeleteExtension', "Cannot Delete Extension File"),
				localize('cannotDeleteExtensionDetail', "Files provided by extensions cannot be deleted. You can disable the extension if you no longer want to use this customization.")
			);
			return;
		}

		// Confirm deletion
		if (isHook && itemId?.startsWith(CUSTOM_AGENT_HOOK_ITEM_KEY_PREFIX)) {
			await dialogService.info(
				localize('cannotDeleteCustomAgentHook', "Cannot Delete Custom Agent Hook"),
				localize('cannotDeleteCustomAgentHookDetail', "This hook is declared in the custom agent file '{0}'. Open the file and remove it from the 'hooks' header.", fileName)
			);
			return;
		}
		const hookInfo = isHook && itemId ? parseHookItemId(itemId) : undefined;
		const hookName = typeof context !== 'string' && !URI.isUri(context) ? context.name : undefined;
		const message = isSkill
			? localize('confirmDeleteSkill', "Are you sure you want to delete skill '{0}' and its folder?", fileName)
			: hookInfo && hookName
				? localize('confirmDeleteHook', "Are you sure you want to delete the '{0}' hook?", hookName)
				: localize('confirmDelete', "Are you sure you want to delete '{0}'?", fileName);
		const confirmation = await dialogService.confirm({
			message,
			detail: localize('confirmDeleteDetail', "This action cannot be undone."),
			primaryButton: localize('delete', "Delete"),
			type: 'warning',
		});

		if (confirmation.confirmed) {
			try {
				telemetryService.publicLog2<CustomizationEditorDeleteItemEvent, CustomizationEditorDeleteItemClassification>('chatCustomizationEditor.deleteItem', {
					promptType: promptType ?? '',
					storage: source ?? '',
				});
			} catch {
				// Telemetry must not block deletion
			}

			// For hooks with a specific hook ID, remove only that entry from the file.
			// Uses JSONC edits to preserve user comments and formatting.
			if (hookInfo) {
				try {
					const content = await fileService.readFile(uri);
					const text = content.value.toString();
					const edits = removeProperty(text, ['hooks', hookInfo.originalId, hookInfo.index], { tabSize: 1, insertSpaces: false });
					if (edits.length > 0) {
						const updated = applyEdits(text, edits);
						await fileService.writeFile(uri, VSBuffer.fromString(updated));
						if (source === AICustomizationSources.local) {
							const projectRoot = workspaceService.getActiveProjectRoot();
							if (projectRoot) {
								await workspaceService.commitFiles(projectRoot, [uri]);
							}
						}
					}
				} catch {
					await dialogService.error(
						localize('deleteHookItemFailed', "Unable to delete this hook entry because the file contents have changed."),
						localize('deleteHookItemFailedDetail', "Refresh the view and try again."),
					);
				}
				return;
			}

			// For skills, delete the parent folder (e.g. .github/skills/my-skill/)
			// since each skill is a folder containing SKILL.md.
			const deleteTarget = isSkill ? dirname(uri) : uri;
			const useTrash = fileService.hasCapability(deleteTarget, FileSystemProviderCapabilities.Trash);
			await fileService.del(deleteTarget, { useTrash, recursive: isSkill });

			// Commit the deletion to git (sessions: main repo + worktree)
			if (source === AICustomizationSources.local) {
				const projectRoot = workspaceService.getActiveProjectRoot();
				if (projectRoot) {
					await workspaceService.deleteFiles(projectRoot, [deleteTarget]);
				}
			}

			// Refresh the list to remove the deleted item immediately
			// (provider's onDidChange may not fire if it doesn't watch the filesystem)
			const activeEditor = editorService.activeEditorPane;
			if (activeEditor instanceof AICustomizationManagementEditor) {
				activeEditor.refreshList();
			}
		}
	}
});

// Copy path action
const COPY_AI_CUSTOMIZATION_PATH_ID = 'aiCustomizationManagement.copyPath';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: COPY_AI_CUSTOMIZATION_PATH_ID,
			title: localize2('copyPath', "Copy Path"),
			icon: Codicon.clippy,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		if (!hasReadableCustomizationContent(extractURI(context))) {
			return;
		}
		const clipboardService = accessor.get(IClipboardService);
		const uri = extractURI(context);
		const textToCopy = uri.scheme === 'file' ? uri.fsPath : uri.toString(true);
		await clipboardService.writeText(textToCopy);
	}
});

const INSTALL_CHAT_CUSTOMIZATION_EXTENSION_ID = 'aiCustomizationManagement.installChatCustomizationExtension';
const CHAT_CUSTOMIZATION_EXTENSION_ID = 'ms-vscode.vscode-chat-customizations-evaluations';
const CHAT_CUSTOMIZATION_EXTENSION_NOT_INSTALLED_CONTEXT = new RawContextKey<boolean>('chat.customizationExtensionNotInstalled', true);
const CHAT_CUSTOMIZATION_EXTENSION_NOT_INSTALLED = CHAT_CUSTOMIZATION_EXTENSION_NOT_INSTALLED_CONTEXT.isEqualTo(true);
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: INSTALL_CHAT_CUSTOMIZATION_EXTENSION_ID,
			title: localize2('installChatCustomizationExtension', "Install Chat Customization Extension"),
			icon: Codicon.beaker,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		await accessor.get(ICommandService).executeCommand('workbench.extensions.installExtension', CHAT_CUSTOMIZATION_EXTENSION_ID, { enable: true });
	}
});

/**
 * When clause that hides an action for read-only (extension, plugin, built-in) items.
 */
const WHEN_ITEM_IS_DELETABLE = ContextKeyExpr.and(
	ContextKeyExpr.notEquals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.extension),
	ContextKeyExpr.notEquals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.plugin),
	ContextKeyExpr.notEquals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.builtin),
);

/**
 * When clause that shows an action only for plugin items.
 *
 * Synced customizations are bundled into a synthetic plugin (under the
 * `vscode-synced-customization:` scheme) as an implementation detail of the
 * sync mechanism. Their plugin identity is not user-facing, so we hide
 * plugin-related actions ("Show Plugin", "Uninstall Plugin") for them.
 */
const WHEN_ITEM_IS_PLUGIN = ContextKeyExpr.and(
	ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.plugin),
	ContextKeyExpr.regex(AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY, new RegExp(`^${SYNCED_CUSTOMIZATION_SCHEME}:`)).negate(),
);

// Register context menu items

// Inline hover actions (shown as icon buttons on hover)
MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: INSTALL_CHAT_CUSTOMIZATION_EXTENSION_ID, title: localize('Install Chat Customization Extension', "Install Chat Customization Extension"), icon: Codicon.beaker },
	group: 'inline',
	order: 1,
	when: ContextKeyExpr.and(CHAT_CUSTOMIZATION_EXTENSION_NOT_INSTALLED,
		ContextKeyExpr.or(
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.prompt),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.instructions),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.agent),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.skill)
		))
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: COPY_AI_CUSTOMIZATION_PATH_ID, title: localize('copyPath', "Copy Path"), icon: Codicon.clippy },
	group: 'inline',
	order: 2,
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: DELETE_AI_CUSTOMIZATION_ID, title: localize('delete', "Delete"), icon: Codicon.trash },
	group: 'inline',
	order: 10,
	when: WHEN_ITEM_IS_DELETABLE,
});

// Context menu items (shown on right-click)
MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: OPEN_AI_CUSTOMIZATION_MGMT_FILE_ID, title: localize('open', "Open") },
	group: '1_open',
	order: 1,
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: RUN_PROMPT_MGMT_ID, title: localize('runPrompt', "Run Prompt"), icon: Codicon.play },
	group: '2_run',
	order: 1,
	when: ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.prompt),
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: REVEAL_AI_CUSTOMIZATION_IN_OS_ID, title: REVEAL_IN_OS_LABEL.value },
	group: '3_file',
	order: 1,
	when: ContextKeyExpr.or(
		ContextKeyExpr.regex(AI_CUSTOMIZATION_ITEM_URI_KEY, new RegExp(`^${Schemas.file}:`)),
		ContextKeyExpr.regex(AI_CUSTOMIZATION_ITEM_URI_KEY, new RegExp(`^${Schemas.vscodeUserData}:`))
	),
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: DELETE_AI_CUSTOMIZATION_ID, title: localize('delete', "Delete") },
	group: '4_modify',
	order: 1,
	when: WHEN_ITEM_IS_DELETABLE,
});

// Uninstall Plugin action - shown for plugin-provided items
const UNINSTALL_PLUGIN_AI_CUSTOMIZATION_ID = 'aiCustomizationManagement.uninstallPlugin';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: UNINSTALL_PLUGIN_AI_CUSTOMIZATION_ID,
			title: localize2('uninstallPlugin', "Uninstall Plugin"),
			icon: Codicon.trash,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		const agentPluginService = accessor.get(IAgentPluginService);
		const dialogService = accessor.get(IDialogService);

		const uri = extractURI(context);
		const plugin = agentPluginService.plugins.get().find(p => isEqualOrParent(uri, p.uri));
		if (!plugin) {
			return;
		}
		if (isPluginRequiredByPolicy(plugin)) {
			await dialogService.info(getPluginManagedByOrganizationMessage());
			return;
		}

		const result = await dialogService.confirm({
			message: localize('confirmUninstallPlugin', "This item is provided by the plugin '{0}'", plugin.label),
			detail: localize('confirmUninstallPluginDetail', "Individual components from a plugin cannot be removed separately. Would you like to uninstall the entire plugin?"),
			primaryButton: localize('uninstallPluginBtn', "Uninstall Plugin"),
			type: 'question',
		});
		if (result.confirmed) {
			await plugin.remove?.();
		}
	}
});

const WHEN_ITEM_PLUGIN_IS_REQUIRED = ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY, true);

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: UNINSTALL_PLUGIN_AI_CUSTOMIZATION_ID, title: localize('uninstallPlugin', "Uninstall Plugin"), icon: Codicon.trash },
	group: 'inline',
	order: 10,
	when: ContextKeyExpr.and(WHEN_ITEM_IS_PLUGIN, WHEN_ITEM_PLUGIN_IS_REQUIRED.negate()),
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: UNINSTALL_PLUGIN_AI_CUSTOMIZATION_ID, title: localize('uninstallPlugin', "Uninstall Plugin") },
	group: '4_modify',
	order: 1,
	when: ContextKeyExpr.and(WHEN_ITEM_IS_PLUGIN, WHEN_ITEM_PLUGIN_IS_REQUIRED.negate()),
});

// A plugin the organization requires keeps a visible, disabled Uninstall Plugin action that explains why.
MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: UNINSTALL_PLUGIN_AI_CUSTOMIZATION_ID, title: localize('uninstallPlugin', "Uninstall Plugin"), tooltip: getPluginManagedByOrganizationMessage(), icon: Codicon.trash, precondition: ContextKeyExpr.false() },
	group: 'inline',
	order: 10,
	when: ContextKeyExpr.and(WHEN_ITEM_IS_PLUGIN, WHEN_ITEM_PLUGIN_IS_REQUIRED),
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: UNINSTALL_PLUGIN_AI_CUSTOMIZATION_ID, title: localize('uninstallPlugin', "Uninstall Plugin"), precondition: ContextKeyExpr.false() },
	group: '4_modify',
	order: 1,
	when: ContextKeyExpr.and(WHEN_ITEM_IS_PLUGIN, WHEN_ITEM_PLUGIN_IS_REQUIRED),
});

// Show Plugin action - navigates to the parent plugin detail page
const SHOW_PLUGIN_AI_CUSTOMIZATION_ID = AICustomizationManagementCommands.ShowPlugin;
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SHOW_PLUGIN_AI_CUSTOMIZATION_ID,
			title: localize2('showPlugin', "Show Plugin"),
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		assertAICustomizationManagementSupported(accessor.get(IWorkbenchLayoutService));
		const editorService = accessor.get(IEditorService);

		const pluginUri = extractPluginUri(context);
		if (!pluginUri) {
			return;
		}

		// Try to show within the active AI Customization editor (with back navigation)
		const input = AICustomizationManagementEditorInput.getOrCreate();
		const pane = await editorService.openEditor(input, { pinned: true });
		if (pane instanceof AICustomizationManagementEditor) {
			const pluginLabel = typeof context === 'object' && !URI.isUri(context) && typeof context.pluginLabel === 'string' ? context.pluginLabel : undefined;
			await pane.showPluginDetail(pluginUri, pluginLabel ?? basename(pluginUri));
		}
	}
});

MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
	command: { id: SHOW_PLUGIN_AI_CUSTOMIZATION_ID, title: localize('showPlugin', "Show Plugin") },
	group: '1_open',
	order: 2,
	when: ContextKeyExpr.and(WHEN_ITEM_IS_PLUGIN, ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
});

// Disable item action
const DISABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID = 'aiCustomizationManagement.disableItem';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: DISABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID,
			title: localize2('disable', "Disable"),
			icon: Codicon.eyeClosed,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		const promptsService = accessor.get(IPromptsService);
		const uri = extractURI(context);
		const promptType = extractPromptType(context);
		if (!promptType) {
			return;
		}

		const disabled = promptsService.getDisabledPromptFiles(promptType);
		disabled.add(uri);
		promptsService.setDisabledPromptFiles(promptType, disabled);
	}
});

// Enable item action
const ENABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID = 'aiCustomizationManagement.enableItem';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ENABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID,
			title: localize2('enable', "Enable"),
			icon: Codicon.eye,
		});
	}
	async run(accessor: ServicesAccessor, context: AICustomizationContext): Promise<void> {
		const promptsService = accessor.get(IPromptsService);
		const uri = extractURI(context);
		const promptType = extractPromptType(context);
		if (!promptType) {
			return;
		}

		const disabled = promptsService.getDisabledPromptFiles(promptType);
		disabled.delete(uri);
		promptsService.setDisabledPromptFiles(promptType, disabled);
	}
});

for (const menuId of [AICustomizationManagementItemMenuId, AICustomizationManagementSyntheticItemMenuId]) {
	// Context menu: Disable (shown when builtin item is enabled)
	MenuRegistry.appendMenuItem(menuId, {
		command: { id: DISABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID, title: localize('disable', "Disable") },
		group: '5_toggle',
		order: 1,
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_DISABLED_KEY, false),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.builtin),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.skill),
		),
	});

	// Context menu: Enable (shown when builtin item is disabled)
	MenuRegistry.appendMenuItem(menuId, {
		command: { id: ENABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID, title: localize('enable', "Enable") },
		group: '5_toggle',
		order: 1,
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_DISABLED_KEY, true),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.builtin),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.skill),
		),
	});

	// Inline hover: Disable (shown when builtin item is enabled)
	MenuRegistry.appendMenuItem(menuId, {
		command: { id: DISABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID, title: localize('disable', "Disable"), icon: Codicon.eyeClosed },
		group: 'inline',
		order: 5,
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_DISABLED_KEY, false),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.builtin),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.skill),
		),
	});

	// Inline hover: Enable (shown when builtin item is disabled)
	MenuRegistry.appendMenuItem(menuId, {
		command: { id: ENABLE_AI_CUSTOMIZATION_MGMT_ITEM_ID, title: localize('enable', "Enable"), icon: Codicon.eye },
		group: 'inline',
		order: 5,
		when: ContextKeyExpr.and(
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_DISABLED_KEY, true),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AICustomizationSources.builtin),
			ContextKeyExpr.equals(AI_CUSTOMIZATION_ITEM_TYPE_KEY, PromptsType.skill),
		),
	});
}

//#endregion

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: AICustomizationManagementCommands.OpenEditor,
			title: localize2('openAICustomizations', "Open Customizations"),
			shortTitle: localize2('aiCustomizations', "Customizations"),
			category: CHAT_CATEGORY,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor, target?: AICustomizationManagementOpenEditorTarget): Promise<void> {
		assertAICustomizationManagementSupported(accessor.get(IWorkbenchLayoutService));
		const editorService = accessor.get(IEditorService);
		const harnessService = accessor.get(ICustomizationHarnessService);
		const currentSession = accessor.get(IActiveChatSessionService).activeContext.get();
		const { section, revealUri, sessionResource, showDiscover, showPluginMarketplaces, searchQuery, migration, migrationCategory, migrationHint } = resolveAICustomizationManagementOpenEditorTarget(
			target,
			currentSession?.sessionResource ? undefined : currentSession?.sessionType,
			currentSession?.sessionResource,
			sessionType => harnessService.getSessionResourceForHarness(sessionType),
		);
		const workspaceService = accessor.get(IAICustomizationWorkspaceService);
		if (workspaceService.ensureCustomizationTarget?.(sessionResource) === false) {
			return;
		}
		if (migrationHint) {
			accessor.get(ICustomizationMigrationTelemetryService).hintClicked(migrationHint, 'review');
		}
		const input = AICustomizationManagementEditorInput.getOrCreate();
		input.bindSession(sessionResource ?? harnessService.activeSessionResource.get(), harnessService, workspaceService);
		const targetLabels = workspaceService.activeTargetLabels?.get();
		input.setTargetLabels(
			targetLabels?.harness ?? harnessService.getActiveDescriptor().label,
			targetLabels?.workspace ?? workspaceService.activeProjectLabel.get(),
			targetLabels?.environment,
		);
		const pane = await editorService.openEditor(input, { pinned: true });
		if (migration && pane instanceof AICustomizationManagementEditor) {
			await pane.startCustomizationMigration(migrationCategory, migrationHint?.migrationFlowId);
		} else if (showDiscover && pane instanceof AICustomizationManagementEditor) {
			pane.showDiscover(searchQuery);
		} else if (showPluginMarketplaces && pane instanceof AICustomizationManagementEditor) {
			pane.showPluginMarketplaces();
		} else if (section && pane instanceof AICustomizationManagementEditor) {
			if (pane.selectSectionById(section)) {
				if (searchQuery !== undefined) {
					pane.setSearchQuery(searchQuery);
				}
				if (revealUri) {
					await pane.revealCustomizationByUri(revealUri);
				}
			}
		}
	}
});

//#region Actions

export class AICustomizationManagementActionsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.aiCustomizationManagementActions';
	private readonly chatCustomizationExtensionNotInstalledContext: IContextKey<boolean>;

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchExtensionManagementService private readonly extensionManagementService: IWorkbenchExtensionManagementService,
	) {
		super();
		this.chatCustomizationExtensionNotInstalledContext = CHAT_CUSTOMIZATION_EXTENSION_NOT_INSTALLED_CONTEXT.bindTo(contextKeyService);

		const refreshExtensionContext = () => this.updateChatCustomizationExtensionContext();
		this._register(this.extensionManagementService.onProfileAwareDidInstallExtensions(refreshExtensionContext));
		this._register(this.extensionManagementService.onProfileAwareDidUninstallExtension(refreshExtensionContext));
		this._register(this.extensionManagementService.onDidChangeProfile(refreshExtensionContext));
		this.updateChatCustomizationExtensionContext();
		this.registerActions();
	}

	private async updateChatCustomizationExtensionContext(): Promise<void> {
		try {
			const installedExtensions = await this.extensionManagementService.getInstalled();
			const extensionKey = ExtensionIdentifier.toKey(CHAT_CUSTOMIZATION_EXTENSION_ID);
			const isInstalled = installedExtensions.some(ext => ExtensionIdentifier.toKey(ext.identifier.id) === extensionKey);
			this.chatCustomizationExtensionNotInstalledContext.set(!isInstalled);
		} catch {
			this.chatCustomizationExtensionNotInstalledContext.set(true);
		}
	}

	private registerActions(): void {
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: AICustomizationManagementCommands.DismissMigrationHint,
					title: localize2('dismissCustomizationMigrationHint', "Don't Show Customization Migration Hints Again"),
					f1: false,
				});
			}

			run(accessor: ServicesAccessor, options?: { readonly hint?: ICustomizationMigrationHint }): void {
				const sessionResource = accessor.get(IChatWidgetService).lastFocusedWidget?.viewModel?.sessionResource;
				if (!sessionResource) {
					throw new Error('Expected an active chat session when dismissing customization migration hints');
				}
				const sessionType = getChatSessionType(sessionResource);
				if (options?.hint) {
					accessor.get(ICustomizationMigrationTelemetryService).hintClicked(options.hint, 'dismiss');
				}
				accessor.get(IStorageService).store(
					getCustomizationMigrationHintDismissedStorageKey(sessionType),
					true,
					StorageScope.WORKSPACE,
					StorageTarget.USER
				);
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: AICustomizationManagementCommands.UpgradeToConnector,
					title: localize2('upgradeToConnector', "Upgrade to Connector"),
					category: CHAT_CATEGORY,
					precondition: ChatContextKeys.enabled,
				});
			}

			async run(accessor: ServicesAccessor, target?: { readonly connectorId: string; readonly connectorDisplayName: string; readonly mcpServerNames: readonly string[] }): Promise<void> {
				if (!target || accessor.get(IChatEntitlementService).sentiment.hidden) {
					return;
				}

				const connectorsService = accessor.get(ICopilotConnectorsService);
				const mcpWorkbenchService = accessor.get(IMcpWorkbenchService);
				const agentPluginService = accessor.get(IAgentPluginService);
				const commandService = accessor.get(ICommandService);
				const dialogService = accessor.get(IDialogService);
				const installService = accessor.get(ICustomizationMarketplaceInstallService);
				const notificationService = accessor.get(INotificationService);
				await mcpWorkbenchService.whenInitialLocalMcpServersLoaded;
				const matchingServers = getMatchingInstalledMcpServers(mcpWorkbenchService.local, target.mcpServerNames);
				const matchingPlugins = getMatchingInstalledPlugins(agentPluginService.plugins.get(), target.mcpServerNames);
				if (!matchingServers.length && !matchingPlugins.length) {
					await commandService.executeCommand(AICustomizationManagementCommands.OpenMarketplace, {
						connectorName: target.connectorId,
						connectorDisplayName: target.connectorDisplayName,
					});
					return;
				}
				const sources = [...matchingServers.map(createConnectorUpgradeMcpSource), ...matchingPlugins.map(createConnectorUpgradePluginSource)];
				const removablePlugins = matchingPlugins.filter(plugin => plugin.remove && !isPluginRequiredByPolicy(plugin) && isMatchingConnectorPlugin(plugin, target.mcpServerNames));
				const approvedPlugins = new Set(removablePlugins);
				const policyPlugins = matchingPlugins.filter(plugin => isPluginRequiredByPolicy(plugin));
				const retainedPlugins = matchingPlugins.filter(plugin => !approvedPlugins.has(plugin) && !isPluginRequiredByPolicy(plugin));
				const details = [
					matchingServers.length
						? localize('confirmConnectorUpgradeDetail', "The connector provides managed authentication across surfaces. VS Code will connect it first, then remove {0} matching MCP configuration(s).", matchingServers.length)
						: localize('confirmConnectorPluginUpgradeDetail', "The connector provides managed authentication across surfaces. VS Code will connect it first."),
				];
				if (removablePlugins.length) {
					details.push(localize('confirmConnectorUpgradePlugins', "VS Code will then uninstall these plugins, including all their components: {0}.", removablePlugins.map(plugin => plugin.label).join(', ')));
				}
				if (policyPlugins.length) {
					details.push(localize('confirmConnectorUpgradePolicyPlugins', "Your organization requires these plugins, so VS Code will keep them installed: {0}.", policyPlugins.map(plugin => plugin.label).join(', ')));
				}
				if (retainedPlugins.length) {
					details.push(localize('confirmConnectorUpgradeRetainedPlugins', "VS Code will keep these plugins installed because they may include other components or cannot be uninstalled automatically: {0}.", retainedPlugins.map(plugin => plugin.label).join(', ')));
				}

				const confirmation = await dialogService.confirm({
					type: 'info',
					message: localize('confirmConnectorUpgrade', "Upgrade to the {0} Connector?", target.connectorDisplayName),
					detail: details.join('\n\n'),
					primaryButton: localize('upgradeToConnectorButton', "Upgrade"),
				});
				if (!confirmation.confirmed) {
					return;
				}

				try {
					const connector = findConnectorUpgradeTarget(
						await connectorsService.getConnectors(CancellationToken.None),
						target.connectorId,
						target.connectorDisplayName,
					);
					if (!connector) {
						throw new Error(localize('connectorUpgradeUnavailable', "The connector is not available"));
					}
					const connectorResource = {
						...toCopilotConnectorMarketplaceEntry(connector),
						sourceId: CustomizationMarketplaceSources.CopilotConnectors.id,
					};
					const result = await upgradeSourcesToConnector(
						async () => {
							const state = installService.getInstallState(connectorResource);
							if (state.kind === 'available') {
								await installService.install(connectorResource);
							} else if (state.kind === 'missing') {
								await installService.repair(connectorResource);
							} else if (state.kind !== 'installed') {
								throw new Error(localize('connectorUpgradeNotReady', "The connector is not ready to install"));
							}
							if (installService.getInstallState(connectorResource).kind !== 'installed') {
								throw new Error(localize('connectorUpgradeNotInstalled', "The connector could not be verified as installed"));
							}
						},
						sources,
						async source => {
							if (source.kind === 'mcpServer') {
								const current = getCurrentConnectorUpgradeServer(source, mcpWorkbenchService.local);
								if (!current) {
									return false;
								}
								// A server installed from a catalog is removed with its installation, so no broken record remains.
								const installation = installService.installations.get().findByTarget({ kind: 'mcp', id: current.id });
								if (installation) {
									await installService.uninstall(installation.resource);
								} else {
									await mcpWorkbenchService.uninstall(current);
								}
								return true;
							}
							const current = getCurrentConnectorUpgradePlugin(source, agentPluginService.plugins.get());
							if (!current?.remove || !approvedPlugins.has(current) || isPluginRequiredByPolicy(current)) {
								return false;
							}
							return removePluginWithMarketplaceOwnership(current, installService);
						},
					);
					const manualCleanupCount = result.removalErrors.length + result.preservedSources.length;
					if (manualCleanupCount) {
						notificationService.warn(localize(
							'connectorUpgradePartialFailure',
							"The {0} Connector is connected, but {1} matching MCP configuration(s) or plugin(s) were changed or could not be removed. Review them manually to avoid duplicate tools.",
							target.connectorDisplayName,
							manualCleanupCount
						));
					}
				} catch (error) {
					await dialogService.error(localize(
						'connectorUpgradeFailed',
						"Could not upgrade to the {0} Connector: {1}. Your existing MCP configurations and plugins were not removed.",
						target.connectorDisplayName,
						getErrorMessage(error)
					));
				}
			}
		}));

		// Open Marketplace (hidden command for deep-linking into browse mode)
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: AICustomizationManagementCommands.OpenMarketplace,
					title: localize2('openMarketplace', "Open Marketplace"),
					category: CHAT_CATEGORY,
					precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
				});
			}

			async run(accessor: ServicesAccessor, target?: AICustomizationManagementSection | IAICustomizationMarketplaceOpenTarget): Promise<void> {
				assertAICustomizationManagementSupported(accessor.get(IWorkbenchLayoutService));
				if (accessor.get(IChatEntitlementService).sentiment.hidden) {
					return;
				}
				const editorService = accessor.get(IEditorService);
				const input = AICustomizationManagementEditorInput.getOrCreate();
				const preserveFocus = typeof target !== 'string' && target?.preserveFocus;
				const pane = await editorService.openEditor(input, { pinned: true, preserveFocus });
				if (pane instanceof AICustomizationManagementEditor) {
					const section = typeof target === 'string' ? target : target?.section ?? AICustomizationManagementSection.McpServers;
					if (typeof target !== 'string' && target?.mcpServer) {
						await pane.showMcpMarketplaceDetail(target.mcpServer.name, target.mcpServer.registryUrl, preserveFocus);
					} else if (typeof target !== 'string' && target?.connectorName) {
						const result = await pane.showCopilotConnectorDetail(target.connectorName, target.connectorDisplayName, target.connect);
						if (result === CopilotConnectorDetailOpenResult.NotFound) {
							throw new Error(`Copilot connector '${target.connectorDisplayName ?? target.connectorName}' is not available`);
						}
					} else {
						const sourceId = typeof target === 'string' ? undefined : target?.sourceId;
						pane.selectSectionById(section, { showMarketplace: true, marketplaceSourceId: sourceId, preserveFocus });
						if (typeof target !== 'string' && target?.searchQuery !== undefined) {
							pane.setSearchQuery(target.searchQuery, preserveFocus);
						}
					}
				}
			}
		}));

		// Generate Debug Report
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: AICustomizationManagementCommands.GenerateDebugReport,
					title: localize2('generateDebugReport', "Generate Customization Debug Report"),
					category: Categories.Developer,
					precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
					f1: true,
				});
			}

			async run(accessor: ServicesAccessor): Promise<void> {
				assertAICustomizationManagementSupported(accessor.get(IWorkbenchLayoutService));
				const editorService = accessor.get(IEditorService);
				// Open the customizations editor if not already open
				const input = AICustomizationManagementEditorInput.getOrCreate();
				const pane = await editorService.openEditor(input, { pinned: true });
				if (!(pane instanceof AICustomizationManagementEditor)) {
					return;
				}
				const report = await pane.generateDebugReport();
				await editorService.openEditor({
					resource: undefined,
					contents: report,
					languageId: 'plaintext',
				});
			}
		}));

	}
}

registerWorkbenchContribution2(
	AICustomizationManagementActionsContribution.ID,
	AICustomizationManagementActionsContribution,
	WorkbenchPhase.AfterRestored
);
registerWorkbenchContribution2(
	CustomizationMigrationResultToolContribution.ID,
	CustomizationMigrationResultToolContribution,
	WorkbenchPhase.AfterRestored
);

//#endregion
