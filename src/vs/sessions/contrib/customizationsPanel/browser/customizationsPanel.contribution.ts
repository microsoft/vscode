/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ActiveEditorContext, AuxiliaryBarVisibleContext, MainEditorAreaVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { EditorExtensions, EditorsOrder, IEditorFactoryRegistry } from '../../../../workbench/common/editor.js';
import { Menus, SessionActivityBarGroup } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { CustomizationsPanelAvailableContext, isMcpServersPanelEnabled, MCP_SERVERS_PANEL_ENABLED_SETTING, OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID } from '../common/customizationsPanelConstants.js';
import { CustomizationsPanelAccessibilityHelp } from './customizationsPanelAccessibility.js';
import { CustomizationsPanelEditor } from './customizationsPanelEditor.js';
import { CustomizationsPanelInput, CustomizationsPanelInputSerializer } from './customizationsPanelInput.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	properties: {
		[MCP_SERVERS_PANEL_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('sessions.mcpServersPanel.enabled', "Controls whether the Agents window offers the MCP Servers panel, which turns MCP servers on or off for the current session."),
		},
	},
});

/**
 * Registers the MCP Servers panel editor and its serializer in the desktop layout, the only layout whose
 * Session Activity Bar opens it. Registered at startup so a restored MCP Servers tab can be deserialized.
 */
class CustomizationsPanelEditorContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.customizationsPanel';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
	) {
		super();

		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		this._register(Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
			EditorPaneDescriptor.create(CustomizationsPanelEditor, CustomizationsPanelEditor.ID, localize('customizationsPanel.editorLabel', "MCP Servers")),
			[new SyncDescriptor(CustomizationsPanelInput)]
		));
		this._register(Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
			CustomizationsPanelInput.ID,
			CustomizationsPanelInputSerializer
		));
	}
}

registerWorkbenchContribution2(CustomizationsPanelEditorContribution.ID, CustomizationsPanelEditorContribution, WorkbenchPhase.BlockStartup);
AccessibleViewRegistry.register(new CustomizationsPanelAccessibilityHelp());

/** Closes the MCP Servers tabs when the panel or AI features are turned off. */
export class CustomizationsPanelEnablement extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.customizationsPanelEnablement';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService editorService: IEditorService,
	) {
		super();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if ((e.affectsConfiguration(MCP_SERVERS_PANEL_ENABLED_SETTING) || e.affectsConfiguration(ChatAIDisabledSettingId)) && !isMcpServersPanelEnabled(configurationService)) {
				editorService.closeEditors(editorService.getEditors(EditorsOrder.SEQUENTIAL).filter(({ editor }) => editor instanceof CustomizationsPanelInput)).catch(onUnexpectedError);
			}
		}));
	}
}

registerWorkbenchContribution2(CustomizationsPanelEnablement.ID, CustomizationsPanelEnablement, WorkbenchPhase.AfterRestored);

registerAction2(class OpenCustomizationsPanelAction extends Action2 {
	constructor() {
		super({
			id: OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID,
			title: localize2('customizationsPanel.open', "MCP Servers"),
			icon: CustomizationsPanelInput.ICON,
			precondition: CustomizationsPanelAvailableContext,
			// Checked while the side pane shows the panel, as the other Session Activity Bar entries are.
			toggled: ContextKeyExpr.and(ContextKeyExpr.or(MainEditorAreaVisibleContext, AuxiliaryBarVisibleContext), ActiveEditorContext.isEqualTo(CustomizationsPanelInput.EDITOR_ID)),
			menu: {
				id: Menus.SessionActivityBar,
				group: SessionActivityBarGroup.SidePanel,
				order: 5,
				when: CustomizationsPanelAvailableContext,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		// A direct command invocation doesn't check the precondition.
		if (!accessor.get(IContextKeyService).contextMatchesRules(CustomizationsPanelAvailableContext)) {
			return;
		}
		const editorService = accessor.get(IEditorService);
		const group = accessor.get(IEditorGroupsService).mainPart.activeGroup;
		const existing = group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(editor => editor instanceof CustomizationsPanelInput);
		const input = existing ?? accessor.get(IInstantiationService).createInstance(CustomizationsPanelInput);
		// Pinned like the other side-pane tabs, so opening a file in preview doesn't replace it.
		await editorService.openEditor(input, { pinned: true }, group);
	}
});
