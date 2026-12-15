/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { ACTION_PLATFORM_LOCAL_MODE_CONTEXT, DEFAULT_LOCAL_GROUP } from '../common/actionPlatformBackend.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { ACTION_PLATFORM_WORKSPACES_VIEW_ID } from './actionPlatformWorkspacesView.js';

const LocalModeContext = new RawContextKey<boolean>(ACTION_PLATFORM_LOCAL_MODE_CONTEXT, false, localize('actionPlatform.localModeContext', "Whether Action Studio works without an Action Platform server"));

class ActionPlatformLocalModeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformLocalMode';

	constructor(
		@IActionPlatformBackend backend: IActionPlatformBackend,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		const local = LocalModeContext.bindTo(contextKeyService);

		local.set(backend.mode === 'local');
		this._register(backend.onDidChange(() => local.set(backend.mode === 'local')));
	}
}

registerWorkbenchContribution2(ActionPlatformLocalModeContribution.ID, ActionPlatformLocalModeContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.UseLocally, title: localize2('actionPlatform.useLocally', "Use Locally Without a Server"), category, f1: true, precondition: LocalModeContext.negate() });
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		accessor.get(IActionPlatformBackend).setMode('local');

		return accessor.get(ICommandService).executeCommand(ActionPlatformCommands.AddLocalFolder);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformCommands.AddLocalFolder,
			title: localize2('actionPlatform.addLocalFolder', "Add Local Folder..."),
			category,
			icon: Codicon.newFolder,
			f1: true,
			precondition: LocalModeContext,
			menu: { id: MenuId.ViewTitle, when: ContextKeyExpr.and(ContextKeyExpr.equals('view', ACTION_PLATFORM_WORKSPACES_VIEW_ID), LocalModeContext), group: 'navigation', order: 0 }
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const backend = accessor.get(IActionPlatformBackend);
		const quickInputService = accessor.get(IQuickInputService);
		const notificationService = accessor.get(INotificationService);
		const folders = await accessor.get(IFileDialogService).showOpenDialog({
			title: localize('actionPlatform.addLocalFolder.title', "Add Folders to Action Studio"),
			canSelectFolders: true,
			canSelectFiles: false,
			canSelectMany: true,
			openLabel: localize('actionPlatform.addLocalFolder.open', "Add")
		});

		if (!folders?.length) {
			return;
		}

		const groups = [...new Set((await backend.localApps()).map(app => app.group))];
		const group = await quickInputService.input({
			title: localize('actionPlatform.addLocalFolder.group', "Group"),
			prompt: groups.length ? localize('actionPlatform.addLocalFolder.groups', "Existing groups: {0}", groups.join(', ')) : undefined,
			value: groups[0] ?? DEFAULT_LOCAL_GROUP
		});

		if (group === undefined) {
			return;
		}

		const added = await backend.addLocalFolders(folders, group);

		if (!added.length) {
			notificationService.info(localize('actionPlatform.addLocalFolder.none', "These folders are already in Action Studio."));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.RemoveLocalApp, title: localize2('actionPlatform.removeLocalApp', "Remove Local Folder..."), category, f1: true, precondition: LocalModeContext });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const backend = accessor.get(IActionPlatformBackend);
		const quickInputService = accessor.get(IQuickInputService);
		const items: (IQuickPickItem & { path: string })[] = (await backend.localApps()).map(app => ({ label: app.name, description: app.group, detail: app.path, path: app.path }));
		const picked = await quickInputService.pick(items, { canPickMany: true, placeHolder: localize('actionPlatform.removeLocalApp.placeholder', "Folders to remove from Action Studio (files stay on disk)") });

		if (picked?.length) {
			await backend.removeLocalApps(picked.map(item => item.path));
		}
	}
});
