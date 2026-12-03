/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { IContextMenuEvent } from '../../../../../base/browser/contextmenu.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { ISessionLabel, ISessionLabelsService } from '../sessionLabelsService.js';
import { MANAGE_SESSION_LABELS_COMMAND_ID } from './sessionLabelActions.js';
import { NO_LABEL_FILTER_ID, SessionsListFilters } from './sessionsListFilters.js';
import { renderSessionLabelBadge } from './sessionsListRenderers.js';

const $ = DOM.$;

/**
 * The dropdown of the Sessions view's header that filters its list by label and names the labels it shows. Picking a
 * label shows its sessions alone; picking it with Ctrl (Cmd on macOS) or Shift adds it to the labels shown, or removes it.
 */
export class SessionLabelFilterActionViewItem extends BaseActionViewItem {

	private readonly showMenuAction: IAction;
	private readonly menuListeners = this._register(new MutableDisposable<DisposableStore>());
	private labelElement: HTMLElement | undefined;

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		private readonly filters: SessionsListFilters,
		@ISessionLabelsService private readonly sessionLabelsService: ISessionLabelsService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super(undefined, action, options);
		// A click and Enter or Space on the focused item open the menu
		this.showMenuAction = toAction({ id: action.id, label: action.label, run: () => this.showMenu() });
		this._register(Event.any<unknown>(sessionLabelsService.onDidChange, filters.onDidChange, themeService.onDidColorThemeChange)(() => this.updateLabel()));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('sessions-label-filter');
		container.setAttribute('role', 'button');
		container.setAttribute('aria-haspopup', 'menu');
		container.setAttribute('aria-expanded', 'false');
		this.labelElement = DOM.append(container, $('span.sessions-label-filter-label'));
		DOM.append(container, $(`span.sessions-label-filter-chevron${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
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
		const { labels, selected } = this.getSelection();
		const names = this.getSelectedNames(labels, selected);
		const [single] = labels.filter(label => selected.has(label.id));
		if (selected.size === 1 && single) {
			renderSessionLabelBadge(this.labelElement, single, this.themeService.getColorTheme());
		} else {
			DOM.append(this.labelElement, $(`span.sessions-label-filter-icon${ThemeIcon.asCSSSelector(Codicon.tag)}`, { 'aria-hidden': 'true' }));
			const text = names.length === 0 ? localize('allLabels', "All Labels") : names.length === 1 ? names[0] : localize('severalLabels', "{0} Labels", names.length);
			DOM.append(this.labelElement, $('span.sessions-label-filter-text', undefined, text));
		}
		this.updateTooltip();
	}

	protected override getTooltip(): string {
		const { labels, selected } = this.getSelection();
		const names = this.getSelectedNames(labels, selected);
		const modifier = isMacintosh ? localize('cmdKey', "Cmd") : localize('ctrlKey', "Ctrl");
		return names.length === 0
			? localize('labelFilterAll', "Filter by Label: all labels. {0}+Click or Shift+Click a label to show it with others.", modifier)
			: localize('labelFilterSome', "Filter by Label: {0}. {1}+Click or Shift+Click a label to add or remove it.", names.join(', '), modifier);
	}

	private getSelection(): { readonly labels: readonly ISessionLabel[]; readonly selected: ReadonlySet<string> } {
		const labels = this.sessionLabelsService.getLabels();
		return { labels, selected: this.filters.getSelectedLabels(new Set(labels.map(label => label.id))) };
	}

	private getSelectedNames(labels: readonly ISessionLabel[], selected: ReadonlySet<string>): string[] {
		const names = labels.filter(label => selected.has(label.id)).map(label => label.name);
		return selected.has(NO_LABEL_FILTER_ID) ? [...names, localize('noLabel', "No Label")] : names;
	}

	private showMenu(): void {
		const element = this.element;
		if (!element) {
			return;
		}
		const { labels, selected } = this.getSelection();
		// The modifiers of the click or key that picks an item: a native menu passes those of its click before it runs the
		// item, but an HTML menu passes none, so the window's events tell them while it shows
		let modifiers: IContextMenuEvent | undefined;
		const record = (event: MouseEvent | KeyboardEvent) => modifiers = { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey };
		const targetWindow = DOM.getWindow(element);
		const listeners = this.menuListeners.value = new DisposableStore();
		listeners.add(DOM.addDisposableListener(targetWindow, DOM.EventType.MOUSE_UP, record, true));
		listeners.add(DOM.addDisposableListener(targetWindow, DOM.EventType.KEY_DOWN, event => {
			if (event.key === 'Enter' || event.key === ' ') {
				record(event);
			}
		}, true));
		const pick = (id: string, label: string, labelId: string) => toAction({
			id,
			label,
			checked: selected.has(labelId),
			run: () => this.pick(labelId, modifiers),
		});
		const actions: IAction[] = [
			toAction({ id: 'sessions.labelFilter.all', label: localize('allLabels', "All Labels"), checked: selected.size === 0, run: () => this.filters.clearSelectedLabels() }),
			new Separator(),
			...labels.map(label => pick(`sessions.labelFilter.${label.id}`, label.name, label.id)),
			pick('sessions.labelFilter.none', localize('noLabel', "No Label"), NO_LABEL_FILTER_ID),
			new Separator(),
			toAction({ id: MANAGE_SESSION_LABELS_COMMAND_ID, label: localize('manageLabels', "Manage Labels..."), run: () => this.commandService.executeCommand(MANAGE_SESSION_LABELS_COMMAND_ID) }),
		];
		element.setAttribute('aria-expanded', 'true');
		this.contextMenuService.showContextMenu({
			getAnchor: () => element,
			getActions: () => actions,
			getActionsContext: event => {
				if (event) {
					modifiers = event;
				}
				return undefined;
			},
			// Both menus hide before they run the picked item, which keeps the modifiers it picked with
			onHide: () => {
				element.setAttribute('aria-expanded', 'false');
				this.menuListeners.clear();
			},
		});
	}

	/** Shows the sessions of `labelId` alone, or with Ctrl (Cmd on macOS) or Shift held, adds it to the labels shown or removes it. */
	private pick(labelId: string, modifiers: IContextMenuEvent | undefined): void {
		const additive = !!modifiers?.shiftKey || (isMacintosh ? !!modifiers?.metaKey : !!modifiers?.ctrlKey);
		if (additive) {
			this.filters.setLabelSelected(labelId, !this.getSelection().selected.has(labelId));
		} else {
			this.filters.setSelectedLabels([labelId]);
		}
	}
}
