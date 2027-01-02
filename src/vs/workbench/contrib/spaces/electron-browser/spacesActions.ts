/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { mnemonicButtonLabel } from '../../../../base/common/labels.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputButton, IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { getSpaceOfWindow, ISpace, ISpaceOperationResult, ISpacesService, SPACES_ENABLED_SETTING, SpaceOperationResult } from '../../../../platform/spaces/common/spaces.js';
import { WORKSPACE_FILTER } from '../../../../platform/workspace/common/workspace.js';

const SPACES_CATEGORY = localize2('spaces', "Spaces");

const SpacesEnabledContext = ContextKeyExpr.equals(`config.${SPACES_ENABLED_SETTING}`, true);

export const enum SpacesCommandId {
	NewEmptySpace = 'workbench.action.spaces.newEmptySpace',
	OpenFolderAsNewSpace = 'workbench.action.spaces.openFolderAsNewSpace',
	OpenWorkspaceAsNewSpace = 'workbench.action.spaces.openWorkspaceAsNewSpace',
	AddCurrentWindowAsSpace = 'workbench.action.spaces.addCurrentWindowAsSpace',
	SwitchSpace = 'workbench.action.spaces.switchSpace',
	CloseCurrentSpace = 'workbench.action.spaces.closeCurrentSpace',
	RenameCurrentSpace = 'workbench.action.spaces.renameCurrentSpace',
	ManageSpaces = 'workbench.action.spaces.manageSpaces',
	TitleBarPicker = 'workbench.action.spaces.titleBarPicker'
}

/** Tells the user why an operation did not happen. */
function reportResult(notificationService: INotificationService, operation: ISpaceOperationResult): void {
	switch (operation.result) {
		case SpaceOperationResult.Ok:
			return;
		case SpaceOperationResult.FullScreen:
			notificationService.info(localize('spaces.fullScreen', "Exit full screen in all windows of the Space, including editor windows, before switching, creating or closing Spaces."));
			return;
		case SpaceOperationResult.NewWindowFullScreen:
			notificationService.info(localize('spaces.newWindowFullScreen', "Spaces are not available while new windows open in full screen ('window.newWindowDimensions')."));
			return;
		case SpaceOperationResult.NativeTabs:
			notificationService.info(localize('spaces.nativeTabs', "Spaces are not available while the 'window.nativeTabs' setting is enabled."));
			return;
		case SpaceOperationResult.UnsupportedWindow:
			notificationService.info(localize('spaces.unsupportedWindow', "Spaces are not available in the Agents window or in extension development and test windows."));
			return;
		case SpaceOperationResult.UnknownSpace:
			notificationService.warn(localize('spaces.unknownSpace', "The Space no longer exists."));
			return;
		case SpaceOperationResult.OpenFailed:
			notificationService.error(localize('spaces.openFailed', "Unable to open the Space."));
			return;
		case SpaceOperationResult.Disabled:
			notificationService.info(localize('spaces.disabled', "Spaces are turned off. Enable the 'workbench.spaces.enabled' setting to use them."));
			return;
	}
}

export class NewEmptySpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.NewEmptySpace,
			title: localize2('spaces.newEmptySpace', "New Empty Space"),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const spacesService = accessor.get(ISpacesService);
		const notificationService = accessor.get(INotificationService);

		reportResult(notificationService, await spacesService.createEmptySpace());
	}
}

export class OpenFolderAsNewSpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.OpenFolderAsNewSpace,
			title: localize2('spaces.openFolderAsNewSpace', "Open Folder as New Space..."),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	/**
	 * @param folder optional folder to open without showing a dialog (for keybindings and automation)
	 */
	async run(accessor: ServicesAccessor, folder?: URI | string): Promise<void> {
		const spacesService = accessor.get(ISpacesService);
		const fileDialogService = accessor.get(IFileDialogService);
		const notificationService = accessor.get(INotificationService);

		let folderUri = typeof folder === 'string' ? URI.file(folder) : URI.isUri(folder) ? folder : undefined;
		if (!folderUri) {
			const picked = await fileDialogService.showOpenDialog({
				title: localize('spaces.pickFolder', "Open Folder as New Space"),
				openLabel: mnemonicButtonLabel(localize({ key: 'spaces.openSpace', comment: ['&& denotes a mnemonic'] }, "&&Open as Space")),
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				defaultUri: await fileDialogService.defaultFolderPath()
			});
			folderUri = picked?.[0];
		}

		if (folderUri) {
			reportResult(notificationService, await spacesService.openFolderAsSpace(folderUri));
		}
	}
}

export class OpenWorkspaceAsNewSpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.OpenWorkspaceAsNewSpace,
			title: localize2('spaces.openWorkspaceAsNewSpace', "Open Workspace as New Space..."),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	/**
	 * @param workspace optional `.code-workspace` file to open without showing a dialog (for keybindings and automation)
	 */
	async run(accessor: ServicesAccessor, workspace?: URI | string): Promise<void> {
		const spacesService = accessor.get(ISpacesService);
		const fileDialogService = accessor.get(IFileDialogService);
		const notificationService = accessor.get(INotificationService);

		let workspaceUri = typeof workspace === 'string' ? URI.file(workspace) : URI.isUri(workspace) ? workspace : undefined;
		if (!workspaceUri) {
			const picked = await fileDialogService.showOpenDialog({
				title: localize('spaces.pickWorkspace', "Open Workspace as New Space"),
				openLabel: mnemonicButtonLabel(localize({ key: 'spaces.openSpace', comment: ['&& denotes a mnemonic'] }, "&&Open as Space")),
				canSelectFiles: true,
				canSelectFolders: false,
				canSelectMany: false,
				filters: WORKSPACE_FILTER,
				defaultUri: await fileDialogService.defaultWorkspacePath()
			});
			workspaceUri = picked?.[0];
		}

		if (workspaceUri) {
			reportResult(notificationService, await spacesService.openWorkspaceAsSpace(workspaceUri));
		}
	}
}

export class AddCurrentWindowAsSpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.AddCurrentWindowAsSpace,
			title: localize2('spaces.addCurrentWindowAsSpace', "Add Current Window as Space"),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const spacesService = accessor.get(ISpacesService);
		const notificationService = accessor.get(INotificationService);

		reportResult(notificationService, await spacesService.addCurrentWindowAsSpace());
	}
}

/** Shows the Spaces picker, or switches to the given Space. */
export class SwitchSpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.SwitchSpace,
			title: localize2('spaces.switchSpace', "Switch Space..."),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	/**
	 * @param target optional Space id, or a Space name that only one Space has, to switch to without showing the picker (for keybindings and automation)
	 */
	async run(accessor: ServicesAccessor, target?: string): Promise<void> {
		if (typeof target === 'string') {
			const spacesService = accessor.get(ISpacesService);
			const notificationService = accessor.get(INotificationService);

			const { spaces } = await spacesService.getSpaces();
			const spacesWithName = spaces.filter(space => space.name === target);
			const space = spaces.find(space => space.id === target) ?? (spacesWithName.length === 1 ? spacesWithName[0] : undefined);
			reportResult(notificationService, space ? await spacesService.switchToSpace(space.id) : { result: SpaceOperationResult.UnknownSpace });
			return;
		}

		return showSpacesPicker(accessor, 'switch');
	}
}

/** The Spaces picker in the title bar. */
export class TitleBarSpacesPickerAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.TitleBarPicker,
			title: localize2('spaces.titleBarPicker', "Spaces"),
			f1: false,
			precondition: SpacesEnabledContext,
			menu: {
				id: MenuId.TitleBarAdjacentCenter,
				order: -2000,
				when: SpacesEnabledContext
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		return showSpacesPicker(accessor, 'switch');
	}
}

export class CloseCurrentSpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.CloseCurrentSpace,
			title: localize2('spaces.closeCurrentSpace', "Close Current Space"),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const spacesService = accessor.get(ISpacesService);
		const nativeHostService = accessor.get(INativeHostService);
		const notificationService = accessor.get(INotificationService);

		const { spaces } = await spacesService.getSpaces();
		const current = getSpaceOfWindow(spaces, nativeHostService.windowId);
		if (!current) {
			notificationService.info(localize('spaces.notASpace', "This window is not a Space."));
			return;
		}

		reportResult(notificationService, await spacesService.closeSpace(current.id));
	}
}

export class RenameCurrentSpaceAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.RenameCurrentSpace,
			title: localize2('spaces.renameCurrentSpace', "Rename Current Space..."),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	/**
	 * @param newName optional name to apply without showing an input box (for keybindings and automation)
	 */
	async run(accessor: ServicesAccessor, newName?: string): Promise<void> {
		const spacesService = accessor.get(ISpacesService);
		const nativeHostService = accessor.get(INativeHostService);
		const quickInputService = accessor.get(IQuickInputService);
		const notificationService = accessor.get(INotificationService);

		const { spaces } = await spacesService.getSpaces();
		const current = getSpaceOfWindow(spaces, nativeHostService.windowId);
		if (!current) {
			notificationService.info(localize('spaces.notASpace', "This window is not a Space."));
			return;
		}

		await renameSpace(spacesService, quickInputService, notificationService, current, newName);
	}
}

/** Shows the Spaces picker with details and rename and close buttons. */
export class ManageSpacesAction extends Action2 {
	constructor() {
		super({
			id: SpacesCommandId.ManageSpaces,
			title: localize2('spaces.manageSpaces', "Manage Spaces..."),
			category: SPACES_CATEGORY,
			precondition: SpacesEnabledContext,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		return showSpacesPicker(accessor, 'manage');
	}
}

/** Renames the Space to the given name, or to the name the user enters. */
async function renameSpace(spacesService: ISpacesService, quickInputService: IQuickInputService, notificationService: INotificationService, space: ISpace, newName?: string): Promise<void> {
	const name = newName ?? await quickInputService.input({
		title: localize('spaces.renameTitle', "Rename Space"),
		value: space.name,
		prompt: localize('spaces.renamePrompt', "Enter a new name. Leave empty to use the folder or workspace name.")
	});

	if (typeof name === 'string' && name.trim() !== space.name.trim()) { // accepting the default name unchanged must not pin it
		reportResult(notificationService, await spacesService.renameSpace(space.id, name));
	}
}

/** A Space or a Spaces command in the Spaces picker. */
interface ISpacePickItem extends IQuickPickItem {
	readonly space?: ISpace;
	readonly commandId?: SpacesCommandId;
}

/** A command in the Spaces picker; screen readers read the label without its icon. */
function toCommandItem(commandId: SpacesCommandId, icon: ThemeIcon, label: string): ISpacePickItem {
	return { commandId, label: `$(${icon.id}) ${label}`, ariaLabel: label };
}

/** Whether both items stand for the same Space or command. */
function isSamePickItem(a: ISpacePickItem, b: ISpacePickItem): boolean {
	return a.space ? a.space.id === b.space?.id : !!a.commandId && a.commandId === b.commandId;
}

/**
 * The Spaces dropdown: all Spaces followed by Space management actions.
 * `manage` mode adds details and inline rename/close buttons.
 */
async function showSpacesPicker(accessor: ServicesAccessor, mode: 'switch' | 'manage'): Promise<void> {
	const spacesService = accessor.get(ISpacesService);
	const quickInputService = accessor.get(IQuickInputService);
	const labelService = accessor.get(ILabelService);
	const commandService = accessor.get(ICommandService);
	const nativeHostService = accessor.get(INativeHostService);
	const notificationService = accessor.get(INotificationService);

	const renameButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.edit), tooltip: localize('spaces.renameButton', "Rename Space") };
	const closeButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.close), tooltip: localize('spaces.closeButton', "Close Space") };

	const toItems = (spaces: readonly ISpace[]): Array<ISpacePickItem | IQuickPickSeparator> => {
		const current = getSpaceOfWindow(spaces, nativeHostService.windowId);
		const items: Array<ISpacePickItem | IQuickPickSeparator> = [];

		if (spaces.length > 0) {
			items.push({ type: 'separator', label: localize('spaces.separator', "Spaces") });
		}

		for (const space of spaces) {
			const isCurrent = space.id === current?.id;
			const name = escapeIcons(space.name);
			const description = !space.workspace
				? localize('spaces.empty', "No folder")
				: space.workspace.kind === 'untitledWorkspace'
					? localize('spaces.untitledWorkspace', "Workspace not saved")
					: labelService.getUriLabel(space.workspace.uri);
			const detail = mode === 'manage'
				? space.state === 'active'
					? localize('spaces.stateActive', "Active")
					: space.lastActiveAt
						? localize('spaces.stateInactiveSince', "Running in the background, last active {0}", fromNow(space.lastActiveAt, true))
						: localize('spaces.stateInactive', "Running in the background")
				: undefined;
			const ariaLabel = isCurrent
				? localize({ key: 'spaces.currentAria', comment: ['{0} is the Space name, {1} is its folder or workspace path'] }, "{0}, current Space, {1}", space.name, description)
				: space.needsAttention
					? localize({ key: 'spaces.needsAttentionAria', comment: ['{0} is the Space name, {1} is its folder or workspace path'] }, "{0}, needs attention, {1}", space.name, description)
					: localize({ key: 'spaces.spaceAria', comment: ['{0} is the Space name, {1} is its folder or workspace path'] }, "{0}, {1}", space.name, description);
			items.push({
				space,
				label: space.needsAttention
					? `$(${Codicon.reportQuestion.id}) ${localize({ key: 'spaces.needsAttention', comment: ['{0} is the Space name'] }, "{0} — needs attention", name)}`
					: `$(${isCurrent ? Codicon.check.id : Codicon.blank.id}) ${name}`,
				ariaLabel: detail ? localize({ key: 'spaces.ariaWithDetail', comment: ['{0} describes a Space, {1} says whether it is active or running in the background'] }, "{0}, {1}", ariaLabel, detail) : ariaLabel,
				description,
				detail,
				buttons: mode === 'manage' ? [renameButton, closeButton] : [closeButton]
			});
		}

		items.push({ type: 'separator' });
		items.push(toCommandItem(SpacesCommandId.NewEmptySpace, Codicon.add, localize('spaces.pick.new', "New Empty Space")));
		items.push(toCommandItem(SpacesCommandId.OpenFolderAsNewSpace, Codicon.folderOpened, localize('spaces.pick.openFolder', "Open Folder as New Space...")));
		items.push(toCommandItem(SpacesCommandId.OpenWorkspaceAsNewSpace, Codicon.fileCode, localize('spaces.pick.openWorkspace', "Open Workspace as New Space...")));
		if (current) {
			items.push(toCommandItem(SpacesCommandId.RenameCurrentSpace, Codicon.edit, localize('spaces.pick.rename', "Rename Current Space...")));
			items.push(toCommandItem(SpacesCommandId.CloseCurrentSpace, Codicon.close, localize('spaces.pick.close', "Close Current Space")));
		} else {
			items.push(toCommandItem(SpacesCommandId.AddCurrentWindowAsSpace, Codicon.window, localize('spaces.pick.addCurrent', "Add Current Window as Space")));
		}
		if (mode === 'switch') {
			items.push(toCommandItem(SpacesCommandId.ManageSpaces, Codicon.listUnordered, localize('spaces.pick.manage', "Manage Spaces...")));
		}

		return items;
	};

	const snapshot = await spacesService.getSpaces();

	const disposables = new DisposableStore();
	const picker = disposables.add(quickInputService.createQuickPick<ISpacePickItem>({ useSeparators: true }));
	picker.title = mode === 'manage' ? localize('spaces.manageTitle', "Manage Spaces") : localize('spaces.switchTitle', "Switch Space");
	picker.placeholder = localize('spaces.placeholder', "Select a Space to switch to");
	picker.matchOnDescription = true;
	picker.items = toItems(snapshot.spaces);
	picker.activeItems = picker.items.filter((item): item is ISpacePickItem => item.type !== 'separator' && item.space?.windowId === nativeHostService.windowId);

	disposables.add(spacesService.onDidChangeSpaces(snapshot => {

		// Setting the items selects the first one: keep the item the user is on
		const [active] = picker.activeItems;
		picker.keepScrollPosition = true;
		picker.items = toItems(snapshot.spaces);
		const restored = active ? picker.items.find((item): item is ISpacePickItem => item.type !== 'separator' && isSamePickItem(active, item)) : undefined;
		if (restored) {
			picker.activeItems = [restored];
		}
	}));

	disposables.add(picker.onDidTriggerItemButton(async ({ item, button }) => {
		if (!item.space) {
			return;
		}

		if (button === closeButton) {
			reportResult(notificationService, await spacesService.closeSpace(item.space.id));
		} else if (button === renameButton) {
			picker.hide();
			await renameSpace(spacesService, quickInputService, notificationService, item.space);
		}
	}));

	disposables.add(picker.onDidAccept(async () => {
		const [item] = picker.selectedItems;
		picker.hide();

		if (item?.space) {
			reportResult(notificationService, await spacesService.switchToSpace(item.space.id));
		} else if (item?.commandId) {
			await commandService.executeCommand(item.commandId);
		}
	}));

	disposables.add(picker.onDidHide(() => disposables.dispose()));
	picker.show();
}
