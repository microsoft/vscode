/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon, themeColorFromId } from '../../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputButton, IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { isCustomSessionWorkspaceColor } from '../../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SessionsCategories } from '../../common/categories.js';
import { getNextSessionLabelColor, getSessionLabelColorSwatch, parseSessionLabelColor, SESSION_LABEL_COLORS } from '../../common/sessionLabelColors.js';
import { Menus } from '../menus.js';
import { ISessionLabel, ISessionLabelsService, ISessionLabelsUpdate } from '../sessionLabelsService.js';
import { ISessionsListUndoService } from '../sessionsListUndoService.js';

/** Edits the labels of sessions in a quick pick that lists all labels and creates new ones. Argument: the session or sessions. */
export const EDIT_SESSION_LABELS_COMMAND_ID = 'sessions.editLabels';
/** Edits the labels of a workspace, which its sessions have too. Arguments: the workspace's key and its name. */
export const EDIT_WORKSPACE_LABELS_COMMAND_ID = 'sessions.editWorkspaceLabels';
/** Renames a label. Argument: the label id. */
export const RENAME_SESSION_LABEL_COMMAND_ID = 'sessions.renameLabel';
/** Changes the color of a label. Argument: the label id. */
export const CHANGE_SESSION_LABEL_COLOR_COMMAND_ID = 'sessions.changeLabelColor';
/** Deletes a label from every session, offering Undo. Argument: the label id. */
export const DELETE_SESSION_LABEL_COMMAND_ID = 'sessions.deleteLabel';
/** Renames, recolors or deletes a label that the user picks. */
export const MANAGE_SESSION_LABELS_COMMAND_ID = 'sessions.manageLabels';

/** How many of the most recently used labels the Labels submenu of a session lists. */
export const RECENT_SESSION_LABELS_LIMIT = 10;

/** Whether labels exist, while the Sessions view's header shows its label filter dropdown. */
export const SessionsViewHasLabelsContext = new RawContextKey<boolean>('sessionsViewHasLabels', false, localize('sessionsViewHasLabels', "Whether any session labels exist"));

/** The icon of a label in a quick pick: a dot of its color, else a tag. */
function getSessionLabelPickIcon(color: string | undefined): Pick<IQuickPickItem, 'iconClass' | 'iconPath' | 'iconColor'> {
	if (color && isCustomSessionWorkspaceColor(color)) {
		return { iconPath: { dark: getSessionLabelColorSwatch(color) } };
	}
	// A theme color, which labels of earlier builds kept
	return { iconClass: ThemeIcon.asClassName(Codicon.tag), iconColor: color ? themeColorFromId(color) : undefined };
}

interface ISessionLabelColorPickItem extends IQuickPickItem {
	readonly color?: string;
	readonly custom?: true;
}

/**
 * Picks the color of the label named `name`, whose color is `current`: none, a standard color, or a custom `#rrggbb` color
 * that the user enters. Resolves `undefined` when the user cancels.
 */
async function pickSessionLabelColor(quickInputService: IQuickInputService, name: string, current: string | undefined): Promise<{ readonly color: string | undefined } | undefined> {
	const currentColor = current?.toLowerCase();
	const isStandard = SESSION_LABEL_COLORS.some(standard => standard.color === currentColor);
	const items: (ISessionLabelColorPickItem | IQuickPickSeparator)[] = [
		{ label: localize('noSessionLabelColor', "No Color"), iconClass: ThemeIcon.asClassName(Codicon.circleSlash) },
		...SESSION_LABEL_COLORS.map((standard): ISessionLabelColorPickItem => ({ label: standard.label, color: standard.color, iconPath: { dark: getSessionLabelColorSwatch(standard.color) } })),
		{ type: 'separator', label: localize('customSessionLabelColors', "Custom") },
		...currentColor && !isStandard ? [{ label: currentColor, description: localize('currentSessionLabelColor', "Current"), color: currentColor, ...getSessionLabelPickIcon(currentColor) }] : [],
		{ label: localize('customSessionLabelColor', "Custom Color..."), iconClass: ThemeIcon.asClassName(Codicon.symbolColor), custom: true },
	];
	const picked = await quickInputService.pick(items, {
		title: localize('sessionLabelColorTitle', "Color of {0}", name),
		placeHolder: localize('sessionLabelColorPlaceholder', "Select a color for the label"),
		activeItem: items.find((item): item is ISessionLabelColorPickItem => item.type !== 'separator' && !item.custom && item.color === currentColor),
	});
	if (!picked) {
		return undefined;
	}
	if (!picked.custom) {
		return { color: picked.color };
	}
	const value = await quickInputService.input({
		title: localize('customSessionLabelColorTitle', "Custom Color of {0}", name),
		value: currentColor && isCustomSessionWorkspaceColor(currentColor) ? currentColor : '',
		placeHolder: '#3794ff',
		prompt: localize('customSessionLabelColorPrompt', "Enter a color as #rrggbb"),
		validateInput: async input => parseSessionLabelColor(input) ? undefined : localize('invalidSessionLabelColor', "Enter a color as #rrggbb, such as #3794ff."),
	});
	const color = value === undefined ? undefined : parseSessionLabelColor(value);
	return color ? { color } : undefined;
}

interface ISessionLabelPickItem extends IQuickPickItem {
	readonly labelId: string;
}

/** What the user is choosing in the picker of {@link editSessionLabels}, kept while it closes to pick a color. */
interface IEditSessionLabelsState {
	checked: Set<string>;
	primary: string | undefined;
	/** Labels to create once the pick is accepted: their temporary id -> name and color. */
	readonly pending: Map<string, { readonly name: string; color: string | undefined }>;
}

/** How the picker of {@link editSessionLabels} closed: accepted, cancelled, or to change the color of a label. */
type SessionLabelsPickerResult = { readonly kind: 'accept' } | { readonly kind: 'cancel' } | { readonly kind: 'color'; readonly labelId: string };

/**
 * Shows the labels of {@link editSessionLabels} until the user accepts (`accept`), cancels (`cancel`), or asks to change the
 * color of a label (`color`), which closes the picker to pick it.
 */
function showSessionLabelsPicker(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, title: string, state: IEditSessionLabelsState): Promise<SessionLabelsPickerResult> {
	const changeColorButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.symbolColor), tooltip: localize('changeSessionLabelColorButton', "Change Color...") };
	const makePrimaryButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.starEmpty), tooltip: localize('makePrimaryLabel', "Make Primary Label") };
	const primaryButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.starFull), tooltip: localize('isPrimaryLabel', "Primary Label") };

	const store = new DisposableStore();
	const picker = store.add(quickInputService.createQuickPick<ISessionLabelPickItem>());
	picker.canSelectMany = true;
	picker.title = title;
	picker.placeholder = localize('sessionLabelsPlaceholder', "Select labels, or type the name of a new label and press Enter");

	const refresh = () => {
		const items = [
			...labelsService.getLabels().map(label => ({ labelId: label.id, name: label.name, color: label.color })),
			...[...state.pending].map(([labelId, { name, color }]) => ({ labelId, name, color })),
		].sort((a, b) => a.name.localeCompare(b.name)).map(({ labelId, name, color }): ISessionLabelPickItem => ({
			labelId,
			label: name,
			...getSessionLabelPickIcon(color),
			description: labelId === state.primary ? localize('primaryLabelDescription', "Primary") : state.pending.has(labelId) ? localize('newLabelDescription', "New") : undefined,
			buttons: [changeColorButton, labelId === state.primary ? primaryButton : makePrimaryButton],
		}));
		picker.items = items;
		picker.selectedItems = items.filter(item => state.checked.has(item.labelId));
	};
	const takeChecked = () => {
		state.checked = new Set(picker.selectedItems.map(item => item.labelId));
	};
	refresh();

	return new Promise(resolve => {
		let result: SessionLabelsPickerResult = { kind: 'cancel' };
		store.add(picker.onDidTriggerItemButton(({ button, item }) => {
			takeChecked();
			if (button === changeColorButton) {
				result = { kind: 'color', labelId: item.labelId };
				picker.hide();
				return;
			}
			state.primary = item.labelId;
			state.checked.add(item.labelId);
			refresh();
		}));
		store.add(picker.onDidAccept(() => {
			takeChecked();
			const name = picker.value.trim();
			if (name) {
				const normalized = name.toLocaleLowerCase();
				const names = [...labelsService.getLabels().map(label => ({ id: label.id, name: label.name })), ...[...state.pending].map(([id, pending]) => ({ id, name: pending.name }))];
				const existing = names.find(candidate => candidate.name.toLocaleLowerCase() === normalized);
				// Typing filters the labels: only a name that no label contains adds a label
				if (existing || !names.some(candidate => candidate.name.toLocaleLowerCase().includes(normalized))) {
					const labelId = existing?.id ?? `pending:${state.pending.size}`;
					if (!existing) {
						const colors = [...labelsService.getLabels().map(label => label.color), ...[...state.pending.values()].map(pending => pending.color)];
						state.pending.set(labelId, { name, color: getNextSessionLabelColor(colors) });
					}
					state.checked.add(labelId);
					picker.value = '';
					refresh();
					status(localize('sessionLabelChecked', "{0} checked", existing?.name ?? name));
					return;
				}
			}
			result = { kind: 'accept' };
			picker.hide();
		}));
		store.add(picker.onDidHide(() => {
			takeChecked();
			store.dispose();
			resolve(result);
		}));
		picker.show();
	});
}

/** What {@link editLabels} labels: sessions, or a workspace. */
interface ILabelTargets {
	readonly title: string;
	/** The labels of each target, primary first. */
	readonly labels: readonly (readonly ISessionLabel[])[];
	update(update: ISessionLabelsUpdate): void;
	/** Announced once the targets' labels changed. */
	readonly updated: string;
}

/**
 * Edits the labels of `targets`: checks the labels all of them have, and changes the targets to the checked labels.
 * Typing a name no label has and pressing Enter adds a label of that name, created in the next standard color as the pick is
 * accepted. The star of a label makes it the targets' primary label, and its palette changes its color.
 */
async function editLabels(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, targets: ILabelTargets): Promise<void> {
	if (targets.labels.length === 0) {
		return;
	}
	const assigned = targets.labels.map(labels => new Set(labels.map(label => label.id)));
	const initiallyChecked = new Set(labelsService.getLabels().filter(label => assigned.every(labelIds => labelIds.has(label.id))).map(label => label.id));
	const primaries = new Set(targets.labels.map(labels => labels[0]?.id));
	const state: IEditSessionLabelsState = { checked: new Set(initiallyChecked), primary: primaries.size === 1 ? [...primaries][0] : undefined, pending: new Map() };

	while (true) {
		const result = await showSessionLabelsPicker(labelsService, quickInputService, targets.title, state);
		if (result.kind === 'cancel') {
			return;
		}
		if (result.kind === 'accept') {
			break;
		}
		// A label's color is its own, not the targets': an existing label takes it right away, a new one once created
		const pending = state.pending.get(result.labelId);
		const label = labelsService.getLabel(result.labelId);
		const picked = await pickSessionLabelColor(quickInputService, pending?.name ?? label?.name ?? '', pending?.color ?? label?.color);
		if (picked && pending) {
			pending.color = picked.color;
		} else if (picked && label) {
			labelsService.setLabelColor(label.id, picked.color);
		}
	}

	const created = new Map<string, string>();
	for (const [labelId, { name, color }] of state.pending) {
		if (state.checked.has(labelId)) {
			created.set(labelId, labelsService.createLabel(name, color).id);
		}
	}
	const resolveId = (labelId: string) => created.get(labelId) ?? labelId;
	targets.update({
		add: [...state.checked].filter(labelId => !initiallyChecked.has(labelId)).map(resolveId),
		remove: [...initiallyChecked].filter(labelId => !state.checked.has(labelId)),
		primary: state.primary !== undefined && state.checked.has(state.primary) ? resolveId(state.primary) : undefined,
	});
	status(targets.updated);
}

function editSessionLabels(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, sessions: readonly ISession[]): Promise<void> {
	const sessionIds = sessions.map(session => session.sessionId);
	return editLabels(labelsService, quickInputService, {
		title: sessions.length === 1
			? localize('sessionLabelsTitle', "Labels of {0}", sessions[0].title.get())
			: localize('sessionsLabelsTitle', "Labels of {0} Sessions", sessions.length),
		labels: sessionIds.map(sessionId => labelsService.getSessionLabels(sessionId)),
		update: update => labelsService.updateSessionLabels(sessionIds, update),
		updated: sessions.length === 1
			? localize('sessionLabelsUpdated', "Labels of {0} updated.", sessions[0].title.get())
			: localize('sessionsLabelsUpdated', "Labels of {0} sessions updated.", sessions.length),
	});
}

/** Edits the labels of the workspace of `workspaceKey`, named `name`, which its sessions have too. */
function editWorkspaceLabels(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, workspaceKey: string, name: string): Promise<void> {
	return editLabels(labelsService, quickInputService, {
		title: localize('workspaceLabelsTitle', "Labels of Workspace {0}", name),
		labels: [labelsService.getWorkspaceLabels(workspaceKey)],
		update: update => labelsService.updateWorkspaceLabels([workspaceKey], update),
		updated: localize('workspaceLabelsUpdated', "Labels of workspace {0} updated.", name),
	});
}

async function renameSessionLabel(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, labelId: string): Promise<void> {
	const label = labelsService.getLabel(labelId);
	if (!label) {
		return;
	}
	const name = await quickInputService.input({
		value: label.name,
		prompt: localize('renameSessionLabelPrompt', "Enter a new name for the label"),
		validateInput: async value => {
			const trimmed = value.trim();
			if (!trimmed) {
				return localize('sessionLabelNameEmpty', "Enter a name for the label.");
			}
			const existing = labelsService.findLabel(trimmed);
			return existing && existing.id !== labelId ? localize('sessionLabelNameExists', "A label named {0} already exists.", existing.name) : undefined;
		},
	});
	if (name !== undefined) {
		labelsService.renameLabel(labelId, name);
	}
}

async function changeSessionLabelColor(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, labelId: string): Promise<void> {
	const label = labelsService.getLabel(labelId);
	const picked = label && await pickSessionLabelColor(quickInputService, label.name, label.color);
	if (picked) {
		labelsService.setLabelColor(labelId, picked.color);
	}
}

function deleteSessionLabel(labelsService: ISessionLabelsService, undoService: ISessionsListUndoService, labelId: string): void {
	const deleted = labelsService.deleteLabel(labelId);
	if (!deleted) {
		return;
	}
	const offered = undoService.offerUndo({
		kind: 'deleteSessionLabels',
		count: 1,
		message: count => count === 1
			? localize('sessionLabelDeleted', "Label deleted")
			: localize('sessionLabelsDeleted', "{0} labels deleted", count),
		help: localize('deleteSessionLabelsNoticeHelp', "This notice appears after deleting labels. Undo restores the labels and the sessions that had them."),
		undo: async () => {
			labelsService.restoreLabel(deleted);
			status(localize('sessionLabelsRestored', "Labels restored."));
		},
	});
	if (!offered) {
		status(localize('sessionLabelDeletedStatus', "Label {0} deleted.", deleted.label.name));
	}
}

/** Picks a label, then whether to rename, recolor or delete it. */
async function manageSessionLabels(labelsService: ISessionLabelsService, quickInputService: IQuickInputService, undoService: ISessionsListUndoService): Promise<void> {
	const labels = labelsService.getLabels();
	const picked = await quickInputService.pick(labels.map((label): ISessionLabelPickItem => ({ labelId: label.id, label: label.name, ...getSessionLabelPickIcon(label.color) })), {
		title: localize('manageSessionLabelsTitle', "Manage Labels"),
		placeHolder: labels.length > 0
			? localize('manageSessionLabelsPlaceholder', "Select a label to rename, recolor or delete")
			: localize('noSessionLabelsPlaceholder', "There are no labels yet. Add labels from the context menu of a session."),
	});
	const label = picked && labelsService.getLabel(picked.labelId);
	if (!label) {
		return;
	}
	const action = await quickInputService.pick([
		{ id: 'rename', label: localize('renameSessionLabelChoice', "Rename Label...") },
		{ id: 'color', label: localize('changeSessionLabelColorChoice', "Change Color...") },
		{ id: 'delete', label: localize('deleteSessionLabelChoice', "Delete Label") },
	], { title: label.name, placeHolder: localize('manageSessionLabelPlaceholder', "Select what to do with the label") });
	switch (action?.id) {
		case 'rename':
			return renameSessionLabel(labelsService, quickInputService, label.id);
		case 'color':
			return changeSessionLabelColor(labelsService, quickInputService, label.id);
		case 'delete':
			return deleteSessionLabel(labelsService, undoService, label.id);
	}
}

/** Registers the commands that edit the labels of sessions and the labels themselves. */
export function registerSessionLabelActions(): IDisposable {
	const store = new DisposableStore();

	store.add(registerAction2(class EditSessionLabelsAction extends Action2 {
		constructor() {
			super({
				id: EDIT_SESSION_LABELS_COMMAND_ID,
				title: localize2('editSessionLabels', "Labels..."),
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
			const sessions = Array.isArray(context) ? context : context ? [context] : [];
			return editSessionLabels(accessor.get(ISessionLabelsService), accessor.get(IQuickInputService), sessions);
		}
	}));

	store.add(registerAction2(class ManageSessionLabelsAction extends Action2 {
		constructor() {
			super({
				id: MANAGE_SESSION_LABELS_COMMAND_ID,
				title: localize2('manageSessionLabels', "Manage Labels..."),
				category: SessionsCategories.Sessions,
				f1: true,
				precondition: ChatContextKeys.enabled,
				menu: [{ id: Menus.SessionsViewLabel, group: '3_manage', order: 0 }],
			});
		}
		run(accessor: ServicesAccessor): Promise<void> {
			return manageSessionLabels(accessor.get(ISessionLabelsService), accessor.get(IQuickInputService), accessor.get(ISessionsListUndoService));
		}
	}));

	// The dropdown before New in the Sessions view's header, which the view shows as SessionLabelFilterActionViewItem
	store.add(MenuRegistry.appendMenuItem(Menus.SidebarSessionsHeader, {
		submenu: Menus.SessionsViewLabel,
		title: localize2('filterByLabel', "Filter by Label"),
		icon: Codicon.tag,
		group: 'navigation',
		order: -1,
		when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionsViewHasLabelsContext),
	}));

	store.add(CommandsRegistry.registerCommand(EDIT_WORKSPACE_LABELS_COMMAND_ID, (accessor, workspaceKey: string, name: string) => editWorkspaceLabels(accessor.get(ISessionLabelsService), accessor.get(IQuickInputService), workspaceKey, name)));
	store.add(CommandsRegistry.registerCommand(RENAME_SESSION_LABEL_COMMAND_ID, (accessor, labelId: string) => renameSessionLabel(accessor.get(ISessionLabelsService), accessor.get(IQuickInputService), labelId)));
	store.add(CommandsRegistry.registerCommand(CHANGE_SESSION_LABEL_COLOR_COMMAND_ID, (accessor, labelId: string) => changeSessionLabelColor(accessor.get(ISessionLabelsService), accessor.get(IQuickInputService), labelId)));
	store.add(CommandsRegistry.registerCommand(DELETE_SESSION_LABEL_COMMAND_ID, (accessor, labelId: string) => deleteSessionLabel(accessor.get(ISessionLabelsService), accessor.get(ISessionsListUndoService), labelId)));

	return store;
}
