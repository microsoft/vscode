/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import Severity from '../../../../../base/common/severity.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISessionsListUndoService } from '../sessionsListUndoService.js';
import { ISessionsListView, ISessionsListViewState, ISessionsListViewsService } from '../sessionsListViewsService.js';

const $ = DOM.$;

/** Switches the Sessions view to a saved view, or to All Sessions, in a quick pick; its header shows it as a dropdown. */
export const SWITCH_SESSIONS_LIST_VIEW_COMMAND_ID = 'sessions.switchListView';

/** The Sessions view, as its header's view picker shows, switches and saves its views. */
export interface ISessionsListViewHost {
	/** Fires as the way the list shows its sessions, or the view selected, changes. */
	readonly onDidChangeListView: Event<void>;
	/** The view last picked, which the list may show changed since: `undefined` for All Sessions. */
	readonly selectedListViewId: string | undefined;
	/** How the list shows its sessions now, which Save View As and Update keep: `undefined` before it shows. */
	getListViewState(): ISessionsListViewState | undefined;
	/** Whether the list shows its sessions as `state` has them, or for `undefined`, as All Sessions does. */
	showsListViewState(state: ISessionsListViewState | undefined): boolean;
	/** Shows a saved view, or for `undefined`, All Sessions, and selects it. */
	showListView(view: ISessionsListView | undefined): void;
	/** Selects a view that the list shows already, such as one just saved. */
	selectListView(viewId: string | undefined): void;
}

interface ISessionsListViewServices {
	readonly viewsService: ISessionsListViewsService;
	readonly quickInputService: IQuickInputService;
	readonly undoService: ISessionsListUndoService;
}

/** The selected saved view of `host`, if it still exists. */
function getSelectedListView(host: ISessionsListViewHost, viewsService: ISessionsListViewsService): ISessionsListView | undefined {
	const viewId = host.selectedListViewId;
	return viewId === undefined ? undefined : viewsService.getView(viewId);
}

/**
 * The entries of the view picker: All Sessions and the saved views, the selected one checked, then Update for a selected view
 * that the list shows changed, Save View As and Manage Views.
 */
export function getSessionsListViewActions(host: ISessionsListViewHost, services: ISessionsListViewServices): IAction[] {
	const { viewsService } = services;
	const views = viewsService.getViews();
	const selected = getSelectedListView(host, viewsService);
	const actions: IAction[] = [
		toAction({ id: 'sessions.listView.all', label: localize('allSessionsView', "All Sessions"), checked: !selected, run: () => host.showListView(undefined) }),
	];
	if (views.length > 0) {
		actions.push(new Separator(), ...views.map(view => toAction({ id: `sessions.listView.${view.id}`, label: view.name, checked: view.id === selected?.id, run: () => host.showListView(view) })));
	}
	actions.push(new Separator());
	if (selected && !host.showsListViewState(selected.state)) {
		actions.push(toAction({
			id: 'sessions.listView.update',
			label: localize('updateSessionsView', "Update \"{0}\"", selected.name),
			run: () => {
				const state = host.getListViewState();
				if (state) {
					viewsService.updateView(selected.id, state);
				}
			},
		}));
	}
	actions.push(toAction({ id: 'sessions.listView.saveAs', label: localize('saveSessionsViewAs', "Save View As..."), run: () => saveSessionsListViewAs(host, services) }));
	if (views.length > 0) {
		actions.push(toAction({ id: 'sessions.listView.manage', label: localize('manageSessionsViews', "Manage Views..."), run: () => manageSessionsListViews(host, services) }));
	}
	return actions;
}

/** Saves how the list shows its sessions as a view that the user names, and selects it. */
async function saveSessionsListViewAs(host: ISessionsListViewHost, { viewsService, quickInputService }: ISessionsListViewServices): Promise<void> {
	const state = host.getListViewState();
	if (!state) {
		return;
	}
	const name = await quickInputService.input({
		title: localize('saveSessionsViewTitle', "Save View As"),
		prompt: localize('saveSessionsViewPrompt', "Name the view, which keeps the grouping, sorting and filters of the list"),
		value: getSelectedListView(host, viewsService)?.name,
		validateInput: async value => {
			if (!value.trim()) {
				return localize('sessionsViewNameEmpty', "Enter a name for the view.");
			}
			const existing = viewsService.getViews().find(view => view.name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase());
			return existing ? { content: localize('sessionsViewReplaced', "Replaces the view \"{0}\".", existing.name), severity: Severity.Info } : undefined;
		},
	});
	if (name?.trim()) {
		host.selectListView(viewsService.saveView(name, state).id);
	}
}

/** Picks a saved view, then renames or deletes it, offering Undo. */
async function manageSessionsListViews(host: ISessionsListViewHost, { viewsService, quickInputService, undoService }: ISessionsListViewServices): Promise<void> {
	const picked = await quickInputService.pick(viewsService.getViews().map(view => ({ label: view.name, view })), {
		placeHolder: localize('pickSessionsViewToManage', "Select a view to rename or delete"),
	});
	if (!picked) {
		return;
	}
	const { view } = picked;
	const action = await quickInputService.pick([
		{ label: localize('renameSessionsView', "Rename..."), id: 'rename' },
		{ label: localize('deleteSessionsView', "Delete"), id: 'delete' },
	], { placeHolder: view.name });
	if (action?.id === 'rename') {
		const name = await quickInputService.input({
			value: view.name,
			prompt: localize('renameSessionsViewPrompt', "Rename the view \"{0}\"", view.name),
			validateInput: async value => !value.trim()
				? localize('sessionsViewNameEmpty', "Enter a name for the view.")
				: viewsService.getViews().some(candidate => candidate.id !== view.id && candidate.name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase())
					? localize('sessionsViewNameTaken', "A view of that name exists.")
					: undefined,
		});
		if (name) {
			viewsService.renameView(view.id, name);
		}
	} else if (action?.id === 'delete') {
		const deleted = viewsService.deleteView(view.id);
		if (!deleted) {
			return;
		}
		const offered = undoService.offerUndo({
			kind: 'deleteSessionsListViews',
			count: 1,
			message: count => count === 1
				? localize('sessionsViewDeleted', "View deleted")
				: localize('sessionsViewsDeleted', "{0} views deleted", count),
			help: localize('deleteSessionsViewNoticeHelp', "This notice appears after deleting views of the Sessions list. Undo restores them."),
			undo: async () => {
				viewsService.restoreView(deleted);
				status(localize('sessionsViewRestored', "View restored."));
			},
		});
		if (!offered) {
			status(localize('sessionsViewDeletedStatus', "View {0} deleted.", deleted.name));
		}
	}
}

/** The view picker as a quick pick, for the Command Palette and for a header that shows no dropdown. */
export async function pickSessionsListView(host: ISessionsListViewHost, services: ISessionsListViewServices): Promise<void> {
	type IActionItem = IQuickPickItem & { readonly action: IAction };
	const items: (IActionItem | IQuickPickSeparator)[] = getSessionsListViewActions(host, services).map(action => action instanceof Separator
		? { type: 'separator' }
		: { label: action.label, description: action.checked ? localize('currentSessionsView', "current") : undefined, action });
	const picked = await services.quickInputService.pick(items, { placeHolder: localize('pickSessionsView', "Select a view of the sessions") });
	await picked?.action.run();
}

/**
 * The dropdown of the Sessions view's header that names the view the list shows, marked while the list shows it changed,
 * and switches to another, saves the list as a view, or manages the views.
 */
export class SessionsListViewPickerActionViewItem extends BaseActionViewItem {

	private readonly showMenuAction: IAction;
	private labelElement: HTMLElement | undefined;

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		private readonly host: ISessionsListViewHost,
		@ISessionsListViewsService private readonly viewsService: ISessionsListViewsService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@ISessionsListUndoService private readonly undoService: ISessionsListUndoService,
	) {
		super(undefined, action, options);
		// A click and Enter or Space on the focused item open the menu
		this.showMenuAction = toAction({ id: action.id, label: action.label, run: () => this.showMenu() });
		this._register(Event.any<unknown>(viewsService.onDidChange, host.onDidChangeListView)(() => this.updateLabel()));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('sessions-view-picker');
		container.setAttribute('role', 'button');
		container.setAttribute('aria-haspopup', 'menu');
		container.setAttribute('aria-expanded', 'false');
		this.labelElement = DOM.append(container, $('span.sessions-view-picker-label'));
		DOM.append(container, $(`span.sessions-view-picker-chevron${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
		this.updateLabel();
	}

	override getActionToRun(): IAction {
		return this.showMenuAction;
	}

	protected override updateLabel(): void {
		if (!this.labelElement) {
			return;
		}
		DOM.clearNode(this.labelElement);
		const { name, modified } = this.getShownView();
		DOM.append(this.labelElement, $(`span.sessions-view-picker-icon${ThemeIcon.asCSSSelector(Codicon.eye)}`, { 'aria-hidden': 'true' }));
		DOM.append(this.labelElement, $('span.sessions-view-picker-name', undefined, name));
		if (modified) {
			DOM.append(this.labelElement, $(`span.sessions-view-picker-modified${ThemeIcon.asCSSSelector(Codicon.circleSmallFilled)}`, { 'aria-hidden': 'true' }));
		}
		this.updateTooltip();
	}

	protected override getTooltip(): string {
		const { name, modified } = this.getShownView();
		return modified
			? localize('sessionsViewPickerModified', "View: {0} (modified)", name)
			: localize('sessionsViewPicker', "View: {0}", name);
	}

	/** The name of the view selected, and whether the list shows it changed. */
	private getShownView(): { readonly name: string; readonly modified: boolean } {
		const selected = getSelectedListView(this.host, this.viewsService);
		return {
			name: selected?.name ?? localize('allSessionsView', "All Sessions"),
			modified: !this.host.showsListViewState(selected?.state),
		};
	}

	private showMenu(): void {
		const element = this.element;
		if (!element) {
			return;
		}
		const actions = getSessionsListViewActions(this.host, { viewsService: this.viewsService, quickInputService: this.quickInputService, undoService: this.undoService });
		element.setAttribute('aria-expanded', 'true');
		this.contextMenuService.showContextMenu({
			getAnchor: () => element,
			getActions: () => actions,
			onHide: () => element.setAttribute('aria-expanded', 'false'),
		});
	}
}
