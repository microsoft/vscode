/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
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
import { CustomizationsPanelAvailableContext, OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID } from '../common/customizationsPanelConstants.js';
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

registerAction2(class OpenCustomizationsPanelAction extends Action2 {
	constructor() {
		super({
			id: OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID,
			title: localize2('customizationsPanel.open', "Customizations"),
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
		const editorService = accessor.get(IEditorService);
		const group = accessor.get(IEditorGroupsService).mainPart.activeGroup;
		const existing = group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(editor => editor instanceof CustomizationsPanelInput);
		const input = existing ?? accessor.get(IInstantiationService).createInstance(CustomizationsPanelInput);
		// Pinned like the other side-pane tabs, so opening a file in preview doesn't replace it.
		await editorService.openEditor(input, { pinned: true }, group);
	}
});
