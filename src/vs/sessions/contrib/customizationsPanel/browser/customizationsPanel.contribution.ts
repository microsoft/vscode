/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ActiveEditorContext, AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, MainEditorAreaVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { EditorExtensions, EditorsOrder, IEditorFactoryRegistry } from '../../../../workbench/common/editor.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { AICustomizationManagementCommands } from '../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { OPEN_AI_CUSTOMIZATIONS_COMMAND_ID } from '../../../../workbench/contrib/sessions/browser/customizationsConstants.js';
import { Menus, SessionActivityBarGroup } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { DesktopLayoutContext, IsPhoneLayoutContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { CustomizationsPanelAccessibilityHelp } from './customizationsPanelAccessibility.js';
import { CustomizationsPanelEditor } from './customizationsPanelEditor.js';
import { CustomizationsPanelInput, CustomizationsPanelInputSerializer } from './customizationsPanelInput.js';

/**
 * Registers the Customizations panel editor and its serializer in the desktop layout, the only layout whose
 * Session Activity Bar opens it. Registered at startup so a restored Customizations tab can be deserialized.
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
			EditorPaneDescriptor.create(CustomizationsPanelEditor, CustomizationsPanelEditor.ID, localize('customizationsPanel.editorLabel', "Customizations")),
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

const OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID = 'sessions.customizationsPanel.open';

const customizationsPanelAvailable = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	IsSessionsWindowContext,
	IsAuxiliaryWindowContext.toNegated(),
	DesktopLayoutContext,
	IsPhoneLayoutContext.negate(),
);

const customizationsPanelActive = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	ActiveEditorContext.isEqualTo(CustomizationsPanelInput.EDITOR_ID),
);

registerAction2(class OpenCustomizationsPanelAction extends Action2 {
	constructor() {
		super({
			id: OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID,
			title: localize2('customizationsPanel.open', "Customizations"),
			icon: CustomizationsPanelInput.ICON,
			precondition: customizationsPanelAvailable,
			// Checked while the side pane shows the panel, as the other Session Activity Bar entries are.
			toggled: ContextKeyExpr.and(ContextKeyExpr.or(MainEditorAreaVisibleContext, AuxiliaryBarVisibleContext), ActiveEditorContext.isEqualTo(CustomizationsPanelInput.EDITOR_ID)),
			menu: {
				id: Menus.SessionActivityBar,
				group: SessionActivityBarGroup.SidePanel,
				order: 5,
				when: customizationsPanelAvailable,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const group = accessor.get(IEditorGroupsService).mainPart.activeGroup;
		const existing = group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(editor => editor instanceof CustomizationsPanelInput);
		const input = existing ?? accessor.get(IInstantiationService).createInstance(CustomizationsPanelInput);
		// Pinned like the other side-pane tabs, so opening a file in preview doesn't replace it.
		await editorService.openEditor(input, { pinned: true }, group);
	}
});

registerAction2(class DiscoverCustomizationsAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.customizationsPanel.discover',
			title: localize2('customizationsPanel.discover', "Discover"),
			icon: Codicon.compass,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
			menu: {
				id: Menus.SessionsEditorHeaderSecondary,
				group: 'navigation',
				order: 1,
				when: customizationsPanelActive,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand(AICustomizationManagementCommands.OpenEditor, { showDiscover: true });
	}
});

registerAction2(class ManageCustomizationsAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.customizationsPanel.manage',
			title: localize2('customizationsPanel.manage', "Manage Customizations"),
			icon: Codicon.settingsGear,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
			menu: {
				id: Menus.SessionsEditorHeaderSecondary,
				group: 'navigation',
				order: 2,
				when: customizationsPanelActive,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand(OPEN_AI_CUSTOMIZATIONS_COMMAND_ID);
	}
});
