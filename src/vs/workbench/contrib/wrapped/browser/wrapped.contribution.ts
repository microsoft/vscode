/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './wrappedShared.contribution.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { EditorExtensions } from '../../../common/editor.js';
import { ActiveEditorContext, SideBarVisibleContext } from '../../../common/contextkeys.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { WrappedEditor, WrappedEditorInput, wrappedIcon } from './wrappedEditor.js';
import { OPEN_WRAPPED_COMMAND_ID } from './wrappedCard.js';
import { WrappedChatWelcome } from './wrappedChatWelcome.js';

registerWorkbenchContribution2(WrappedChatWelcome.ID, WrappedChatWelcome, WorkbenchPhase.AfterRestored);

const WRAPPED_VIEW_CONTAINER_ID = 'workbench.view.wrapped';
const WRAPPED_SIDEBAR_VIEW_ID = 'workbench.view.wrapped.launcher';

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(WrappedEditor, WrappedEditor.ID, localize('wrapped.editor', "VS Code Wrapped")),
	[new SyncDescriptor(WrappedEditorInput)]
);

registerAction2(class OpenWrappedAction extends Action2 {
	constructor() {
		super({
			id: OPEN_WRAPPED_COMMAND_ID,
			title: localize2('wrapped.open', "Open VS Code Wrapped"),
			category: Categories.Help,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const editor = await editorService.openEditor(WrappedEditorInput.instance, { pinned: true, revealIfOpened: true });
		if (editor instanceof WrappedEditor) {
			layoutService.setPartHidden(true, Parts.SIDEBAR_PART);
			editor.restart();
		}
	}
});

class WrappedLauncherView extends ViewPane {
	override shouldShowWelcome(): boolean {
		return true;
	}
}

const viewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: WRAPPED_VIEW_CONTAINER_ID,
	title: localize2('wrapped.viewContainer', "VS Code Wrapped"),
	icon: wrappedIcon,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [WRAPPED_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: WRAPPED_VIEW_CONTAINER_ID,
	activationCommandId: OPEN_WRAPPED_COMMAND_ID,
	activeWhen: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(WrappedEditor.ID), SideBarVisibleContext.negate()),
	hideIfEmpty: true,
	order: 100,
}, ViewContainerLocation.Sidebar, { doNotRegisterOpenCommand: true });

const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
viewsRegistry.registerViews([{
	id: WRAPPED_SIDEBAR_VIEW_ID,
	name: localize2('wrapped.viewContainer', "VS Code Wrapped"),
	containerIcon: wrappedIcon,
	ctorDescriptor: new SyncDescriptor(WrappedLauncherView),
}], viewContainer);

viewsRegistry.registerViewWelcomeContent(WRAPPED_SIDEBAR_VIEW_ID, {
	content: localize(
		{ key: 'wrapped.welcome', comment: ['Do not translate the command link syntax'] },
		"Your year in VS Code: your busiest moments, languages, and more.\n[Open VS Code Wrapped](command:{0})",
		OPEN_WRAPPED_COMMAND_ID
	),
});
