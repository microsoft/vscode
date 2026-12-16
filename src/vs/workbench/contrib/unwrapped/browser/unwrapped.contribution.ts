/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './unwrappedShared.contribution.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { EditorExtensions, EditorsOrder } from '../../../common/editor.js';
import { ActiveEditorContext, SideBarVisibleContext } from '../../../common/contextkeys.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { affectsUnwrappedEnabled, isUnwrappedEnabled, isUnwrappedImmersive, UnwrappedEnabled } from '../common/unwrappedConfiguration.js';
import { UnwrappedEditor, UnwrappedEditorInput, unwrappedIcon } from './unwrappedEditor.js';
import { captureUnwrappedLayout } from './unwrappedEditorLayout.js';
import { OPEN_UNWRAPPED_COMMAND_ID } from './unwrappedCard.js';
import { UnwrappedChatWelcome } from './unwrappedChatWelcome.js';

registerWorkbenchContribution2(UnwrappedChatWelcome.ID, UnwrappedChatWelcome, WorkbenchPhase.AfterRestored);

const UNWRAPPED_VIEW_CONTAINER_ID = 'workbench.view.unwrapped';
const UNWRAPPED_SIDEBAR_VIEW_ID = 'workbench.view.unwrapped.launcher';

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(UnwrappedEditor, UnwrappedEditor.ID, localize('unwrapped.editor', "VS Code Reflections")),
	[new SyncDescriptor(UnwrappedEditorInput)]
);

registerAction2(class OpenUnwrappedAction extends Action2 {
	constructor() {
		super({
			id: OPEN_UNWRAPPED_COMMAND_ID,
			title: localize2('unwrapped.open', "Open VS Code Reflections"),
			category: Categories.Help,
			precondition: UnwrappedEnabled,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor, options?: { entrance?: 'mirage' }): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		if (!isUnwrappedEnabled(configurationService)) {
			return;
		}
		const editorService = accessor.get(IEditorService);
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const immerse = options?.entrance === 'mirage' && isUnwrappedImmersive(configurationService)
			? captureUnwrappedLayout(layoutService, accessor.get(IEditorGroupsService), configurationService)
			: undefined;
		const input = UnwrappedEditorInput.instance;
		const editor = await editorService.openEditor(input, { pinned: true, revealIfOpened: true });
		if (editor instanceof UnwrappedEditor) {
			if (isUnwrappedEnabled(configurationService)) {
				if (immerse) {
					if (editor.group.activeEditor !== input || !isUnwrappedImmersive(configurationService)) {
						return;
					}
					immerse(editor.group);
				} else {
					layoutService.setPartHidden(true, Parts.SIDEBAR_PART);
				}
				editor.restart();
			} else {
				await closeUnwrappedEditors(editorService);
			}
		}
	}
});

async function closeUnwrappedEditors(editorService: IEditorService): Promise<void> {
	const editors = editorService.getEditors(EditorsOrder.SEQUENTIAL).filter(({ editor }) => editor instanceof UnwrappedEditorInput);
	if (editors.length) {
		await editorService.closeEditors(editors);
	}
}

class UnwrappedEditorContribution extends Disposable {
	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService editorService: IEditorService,
	) {
		super();
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (affectsUnwrappedEnabled(event) && !isUnwrappedEnabled(configurationService)) {
				closeUnwrappedEditors(editorService).catch(onUnexpectedError);
			}
		}));
	}
}

registerWorkbenchContribution2('workbench.contrib.unwrappedEditor', UnwrappedEditorContribution, WorkbenchPhase.BlockRestore);

class UnwrappedLauncherView extends ViewPane {
	override shouldShowWelcome(): boolean {
		return true;
	}
}

const viewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: UNWRAPPED_VIEW_CONTAINER_ID,
	title: localize2('unwrapped.viewContainer', "VS Code Reflections"),
	icon: unwrappedIcon,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [UNWRAPPED_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: UNWRAPPED_VIEW_CONTAINER_ID,
	activationCommandId: OPEN_UNWRAPPED_COMMAND_ID,
	activeWhen: ContextKeyExpr.and(UnwrappedEnabled, ActiveEditorContext.isEqualTo(UnwrappedEditor.ID), SideBarVisibleContext.negate()),
	hideIfEmpty: true,
	order: 100,
}, ViewContainerLocation.Sidebar, { doNotRegisterOpenCommand: true });

const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
viewsRegistry.registerViews([{
	id: UNWRAPPED_SIDEBAR_VIEW_ID,
	name: localize2('unwrapped.viewContainer', "VS Code Reflections"),
	containerIcon: unwrappedIcon,
	ctorDescriptor: new SyncDescriptor(UnwrappedLauncherView),
	when: UnwrappedEnabled,
}], viewContainer);

viewsRegistry.registerViewWelcomeContent(UNWRAPPED_SIDEBAR_VIEW_ID, {
	content: localize(
		{ key: 'unwrapped.welcome', comment: ['Do not translate the command link syntax'] },
		"What your year in VS Code looked like, and where you could go next.\n[Open VS Code Reflections](command:{0})",
		OPEN_UNWRAPPED_COMMAND_ID
	),
});
