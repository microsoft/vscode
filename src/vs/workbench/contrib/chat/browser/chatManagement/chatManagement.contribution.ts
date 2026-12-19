/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ModelRouterEnabledSettingId } from '../../../../../platform/agentHost/common/modelRouterConfig.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IEditorPaneRegistry, EditorPaneDescriptor } from '../../../../browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ResourceContextKey } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { CONTEXT_MODELS_EDITOR, CONTEXT_MODELS_SEARCH_FOCUS, MANAGE_CHAT_COMMAND_ID, MODEL_ROUTERS_EDITOR_ID } from '../../common/constants.js';
import { CHAT_CATEGORY } from '../actions/chatActions.js';
import { ModelsManagementEditor } from './chatManagementEditor.js';
import { ModelsManagementEditorInput } from './chatManagementEditorInput.js';
import { registerModelRouterDecisionCommands } from './modelRouterDecisionActions.js';
import { hasModelRoutersEditor, IModelRoutersEditorOptions, ModelRoutersEditorInput } from './modelRoutersEditorInput.js';
import { ILanguageModelsConfigurationService } from '../../common/languageModelsConfiguration.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { IChatWidgetService } from '../chat.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EnablementState, IWorkbenchExtensionEnablementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';

const languageModelsOpenSettingsIcon = registerIcon('language-models-open-settings', Codicon.goToFile, localize('languageModelsOpenSettings', 'Icon for open language models settings commands.'));

const LANGUAGE_MODELS_ENTITLEMENT_PRECONDITION = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.or(
	ChatContextKeys.Entitlement.planFree,
	ChatContextKeys.Entitlement.planEdu,
	ChatContextKeys.Entitlement.planPro,
	ChatContextKeys.Entitlement.planProPlus,
	ChatContextKeys.Entitlement.planMax,
	ChatContextKeys.Entitlement.planBusiness,
	ChatContextKeys.Entitlement.planEnterprise,
	ChatContextKeys.Entitlement.internal,
	ChatEntitlementContextKeys.clientByokEnabled
));

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		ModelsManagementEditor,
		ModelsManagementEditor.ID,
		localize('modelsManagementEditor', "Models Management Editor")
	),
	[
		new SyncDescriptor(ModelsManagementEditorInput)
	]
);

class ModelsManagementEditorInputSerializer implements IEditorSerializer {

	canSerialize(editorInput: EditorInput): boolean {
		return true;
	}

	serialize(input: ModelsManagementEditorInput): string {
		return input.sessionType ?? '';
	}

	deserialize(instantiationService: IInstantiationService, serializedEditorInput: string): ModelsManagementEditorInput {
		return instantiationService.createInstance(ModelsManagementEditorInput, serializedEditorInput || undefined);
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ModelsManagementEditorInput.ID, ModelsManagementEditorInputSerializer);

/**
 * Enable + activate the Copilot Chat extension if installed but disabled.
 */
async function ensureChatExtensionEnabled(accessor: ServicesAccessor): Promise<void> {
	const chatExtensionId = accessor.get(IProductService).defaultChatAgent?.chatExtensionId;
	if (!chatExtensionId) {
		return;
	}

	const extensionsWorkbenchService = accessor.get(IExtensionsWorkbenchService);
	const extensionEnablementService = accessor.get(IWorkbenchExtensionEnablementService);
	const progressService = accessor.get(IProgressService);

	const localExtensions = await extensionsWorkbenchService.queryLocal();
	const chatExtension = localExtensions.find(e => ExtensionIdentifier.equals(e.identifier.id, chatExtensionId));
	if (!chatExtension?.local || extensionEnablementService.isEnabled(chatExtension.local)) {
		return;
	}

	await progressService.withProgress(
		{ location: ProgressLocation.Window, title: localize('enableChatForByok', "Enabling AI features…") },
		async () => {
			await extensionsWorkbenchService.setEnablement([chatExtension], EnablementState.EnabledGlobally);
			await extensionsWorkbenchService.updateRunningExtensions(localize('enableChatForByokReason', "Enabling AI features"));
		}
	);
}

class ChatManagementActionsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatManagementActions';

	constructor(
		@ILanguageModelsConfigurationService private readonly languageModelsConfigurationService: ILanguageModelsConfigurationService,
	) {
		super();
		this.registerChatManagementActions();
		this._register(registerModelRouterDecisionCommands());
		this.registerLanguageModelsEditorTitleActions();
	}

	private registerChatManagementActions() {
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: MANAGE_CHAT_COMMAND_ID,
					title: localize2('openAiManagement', "Manage Language Models"),
					category: CHAT_CATEGORY,
					precondition: LANGUAGE_MODELS_ENTITLEMENT_PRECONDITION,
					f1: true,
				});
			}
			async run(accessor: ServicesAccessor, searchQuery?: string, sessionType?: string, editorId?: string, modelRouterFile?: URI) {
				const editorService = accessor.get(IEditorService);
				const configurationService = accessor.get(IConfigurationService);
				const chatEntitlementService = accessor.get(IChatEntitlementService);
				// Without an explicit harness, use the one the last focused chat selects models for.
				const modelsSessionType = sessionType ?? accessor.get(IChatWidgetService).lastFocusedWidget?.input.modelTargetSessionType
					?? accessor.get(ICustomizationHarnessService).activeHarness.get();
				await ensureChatExtensionEnabled(accessor);
				const pane = await editorService.openEditor(new ModelsManagementEditorInput(modelsSessionType), { pinned: true });
				if (pane instanceof ModelsManagementEditor) {
					// A matching editor can already be open with a different harness.
					pane.setSessionType(modelsSessionType);
					if (searchQuery) {
						pane.search(searchQuery);
					}
				}

				// Model routers open as a second editor, beside the models of the agent that reads them and beside
				// every model, in a window that has an editor for them. A search is for the models.
				const offersRouters = configurationService.getValue(ModelRouterEnabledSettingId) === true
					&& !chatEntitlementService.sentiment.hidden
					&& (modelsSessionType === undefined || modelsSessionType === SessionType.AgentHostCopilot)
					&& hasModelRoutersEditor();
				if (!offersRouters) {
					return pane;
				}
				const showRouters = !searchQuery && editorId === MODEL_ROUTERS_EDITOR_ID;
				const options: IModelRoutersEditorOptions = { pinned: true, inactive: !showRouters, modelRouterFile: showRouters ? modelRouterFile : undefined };
				const routersPane = await editorService.openEditor(new ModelRoutersEditorInput(), options);
				return showRouters ? routersPane : pane;
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'chat.models.action.clearSearchResults',
					precondition: CONTEXT_MODELS_EDITOR,
					keybinding: {
						primary: KeyCode.Escape,
						weight: KeybindingWeight.EditorContrib,
						when: CONTEXT_MODELS_SEARCH_FOCUS
					},
					title: localize2('models.clearResults', "Clear Models Search Results")
				});
			}

			run(accessor: ServicesAccessor) {
				const activeEditorPane = accessor.get(IEditorService).activeEditorPane;
				if (activeEditorPane instanceof ModelsManagementEditor) {
					activeEditorPane.clearSearch();
				}
				return null;
			}
		}));

		const openLanguageModelsJsonWhen = ContextKeyExpr.and(
			CONTEXT_MODELS_EDITOR,
			LANGUAGE_MODELS_ENTITLEMENT_PRECONDITION
		);
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'workbench.action.openLanguageModelsJson',
					title: localize2('openLanguageModelsJson', "Open Language Models (JSON)"),
					category: CHAT_CATEGORY,
					precondition: LANGUAGE_MODELS_ENTITLEMENT_PRECONDITION,
					icon: languageModelsOpenSettingsIcon,
					f1: true,
					menu: [{
						id: MenuId.EditorTitle,
						when: openLanguageModelsJsonWhen,
						group: 'navigation',
						order: 1
					}, {
						id: MenuId.ModalEditorEditorTitle,
						when: openLanguageModelsJsonWhen,
						group: 'navigation',
						order: 1
					}]
				});
			}

			async run(accessor: ServicesAccessor) {
				const languageModelsConfigurationService = accessor.get(ILanguageModelsConfigurationService);
				await languageModelsConfigurationService.configureLanguageModels();
			}
		}));
	}

	private registerLanguageModelsEditorTitleActions() {
		const modelsConfigurationFile = this.languageModelsConfigurationService.configurationFile;
		const openModelsManagementEditorWhen = ContextKeyExpr.and(
			CONTEXT_MODELS_EDITOR.toNegated(),
			ResourceContextKey.Resource.isEqualTo(modelsConfigurationFile.toString()),
			ContextKeyExpr.not('isInDiffEditor'),
			LANGUAGE_MODELS_ENTITLEMENT_PRECONDITION
		);

		MenuRegistry.appendMenuItem(MenuId.EditorTitle, {
			command: {
				id: MANAGE_CHAT_COMMAND_ID,
				title: localize2('openAiManagement', "Manage Language Models"),
				icon: languageModelsOpenSettingsIcon
			},
			when: openModelsManagementEditorWhen,
			group: 'navigation',
			order: 1
		});
	}
}

registerWorkbenchContribution2(ChatManagementActionsContribution.ID, ChatManagementActionsContribution, WorkbenchPhase.AfterRestored);
