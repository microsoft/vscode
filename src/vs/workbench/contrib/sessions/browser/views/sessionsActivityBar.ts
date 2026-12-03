/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../browser/parts/activitybar/media/menuActivityBar.css';
import { $, addDisposableListener, append, EventHelper, EventType, getActiveElement, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem, IActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { Action, IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, observableSignal, observableSignalFromEvent, observableValue, transaction } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { WorkbenchHoverDelegate } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { isHighContrast } from '../../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { ISessionLabelsService } from '../sessionLabelsService.js';
import { findSessionsActivityBarHost, SessionsActivityBarColumn } from '../../../../browser/parts/sessions/sessionsActivityBarHost.js';

/**
 * Window-local label shortcuts that scope the existing Sessions list. Shows in the window's Sessions Activity Bar column
 * when the window has one (see {@link SessionsActivityBarColumn}), otherwise at the left of the list.
 */
export class SessionsActivityBar extends Disposable {

	private static readonly STORAGE_KEY = 'sessionsViewPane.dockedLabels';

	readonly element: HTMLElement;
	private readonly docked = observableValue<readonly string[]>(this, []);
	private readonly selected = observableValue<string | undefined>(this, undefined);
	private readonly enabled = observableValue(this, true);
	readonly selectedLabel: IObservable<string | undefined> = derived(this, reader => this.enabled.read(reader) ? this.selected.read(reader) : undefined);
	readonly visible = derived(this, reader => this.enabled.read(reader) && this.docked.read(reader).length > 0);
	private readonly actions = this._register(new DisposableStore());
	private readonly toolbar: WorkbenchToolBar;
	private renderedActions: readonly Action[] = [];
	private host: SessionsActivityBarColumn | undefined;
	private readonly hostChanged = observableSignal(this);

	constructor(
		private readonly container: HTMLElement,
		private readonly focusList: () => void,
		private readonly onDidChooseLabel: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionLabelsService private readonly labelsService: ISessionLabelsService,
		@IStorageService private readonly storageService: IStorageService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
		@IThemeService themeService: IThemeService,
	) {
		super();
		const stored = storageService.getObject<{ labels: string[]; selected?: string }>(SessionsActivityBar.STORAGE_KEY, StorageScope.WORKSPACE);
		const labels = Array.isArray(stored?.labels) ? [...new Set(stored.labels)].filter(id => labelsService.getLabel(id)) : [];
		this.docked.set(labels, undefined);
		this.selected.set(labels.includes(stored?.selected ?? '') ? stored?.selected : undefined, undefined);

		this.element = append(container, $('.menu-activity-bar.sessions-activity-bar'));
		const hoverDelegate = this._register(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', { instantHover: true }, { position: { hoverPosition: HoverPosition.RIGHT } }));
		this.toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, this.element, {
			orientation: ActionsOrientation.VERTICAL,
			ariaLabel: localize('sessionsActivityBar', "Sessions Activity Bar"),
			hoverDelegate,
			actionViewItemProvider: (action, options) => {
				const labelId = this.docked.get().find(id => action.id === `sessions.dockedLabel.${id}`);
				const color = labelId && !isHighContrast(themeService.getColorTheme().type) ? labelsService.getLabel(labelId)?.color : undefined;
				return new SessionsLabelActionViewItem(action, options, labelId, color);
			},
		}));
		const labelsChanged = observableSignalFromEvent(this, Event.any(Event.filter(labelsService.onDidChange, e => e.labelsChanged), themeService.onDidColorThemeChange));
		this._register(autorun(reader => {
			labelsChanged.read(reader);
			const docked = this.docked.read(reader);
			const ids = docked.filter(id => labelsService.getLabel(id));
			if (ids.length !== docked.length) {
				this.setDocked(ids);
				return;
			}
			const hadFocus = this.element.contains(getActiveElement());
			this.actions.clear();
			this.renderedActions = [
				this.actions.add(new Action('sessions.allDockedLabels', localize('allSessions', "All Sessions"), ThemeIcon.asClassName(Codicon.listSelection), true, () => this.select(undefined))),
				...ids.map(id => this.actions.add(new Action(`sessions.dockedLabel.${id}`, labelsService.getLabel(id)!.name, ThemeIcon.asClassName(Codicon.tag), true, () => this.select(id)))),
			];
			const selected = this.selected.read(undefined);
			for (const action of this.renderedActions) {
				action.checked = action.id === (selected ? `sessions.dockedLabel.${selected}` : 'sessions.allDockedLabels');
			}
			this.toolbar.setActions(this.renderedActions);
			if (hadFocus) {
				if (ids.length) {
					this.toolbar.focus();
				} else {
					this.focusList();
				}
			}
		}));
		this._register(autorun(reader => {
			const selected = this.selected.read(reader);
			this.docked.read(reader);
			for (const action of this.renderedActions) {
				action.checked = action.id === (selected ? `sessions.dockedLabel.${selected}` : 'sessions.allDockedLabels');
			}
		}));
		this._register(autorun(reader => {
			const visible = this.visible.read(reader);
			this.host?.setOccupied(this, visible);
		}));
		this._register(autorun(reader => {
			this.hostChanged.read(reader);
			// The window's column shows one bar, of the Sessions list shown last
			const shown = this.visible.read(reader) && (!this.host || this.host.occupant.read(reader) === this);
			this.element.classList.toggle('hidden', !shown);
		}));
		this._register(toDisposable(() => {
			this.host?.setOccupied(this, false);
			this.element.remove();
		}));
		this._register(addDisposableListener(this.element, EventType.CONTEXT_MENU, e => {
			if (this.showContextMenu(e.target, new StandardMouseEvent(getWindow(this.element), e))) {
				EventHelper.stop(e, true);
			}
		}, true));
		this._register(addDisposableListener(this.element, EventType.KEY_DOWN, e => {
			if ((e.key === 'ContextMenu' || e.shiftKey && e.key === 'F10') && isHTMLElement(e.target) && this.showContextMenu(e.target, e.target)) {
				EventHelper.stop(e, true);
			}
		}, true));
	}

	isDocked(labelId: string): boolean {
		return this.docked.get().includes(labelId);
	}

	toggle(labelId: string): void {
		if (!this.labelsService.getLabel(labelId)) {
			return;
		}
		if (this.isDocked(labelId)) {
			this.setDocked(this.docked.get().filter(id => id !== labelId));
		} else {
			transaction(tx => {
				this.docked.set([...this.docked.get(), labelId], tx);
				this.selected.set(labelId, tx);
			});
			this.save();
			this.onDidChooseLabel();
		}
	}

	setEnabled(enabled: boolean): void {
		this.updateHost();
		this.enabled.set(enabled, undefined);
	}

	/** Moves the bar into the column of the window the list is in, once the list is in a window that has one. */
	private updateHost(): void {
		const host = findSessionsActivityBarHost(this.container);
		if (host === this.host) {
			return;
		}
		this.host?.setOccupied(this, false);
		this.host = host;
		(host?.element ?? this.container).prepend(this.element);
		host?.setOccupied(this, this.visible.get());
		this.hostChanged.trigger(undefined);
	}

	private select(labelId: string | undefined): void {
		if (labelId === this.selected.get()) {
			return;
		}
		this.selected.set(labelId, undefined);
		this.save();
		this.onDidChooseLabel();
	}

	private showContextMenu(target: EventTarget | null, anchor: StandardMouseEvent | HTMLElement): boolean {
		const id = isHTMLElement(target) ? target.closest<HTMLElement>('[data-label-id]')?.dataset.labelId : undefined;
		if (!id) {
			return false;
		}
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				toAction({
					id: 'sessions.openDockedLabelInNewWindow',
					label: localize('openDockedLabelInNewWindow', "Open in New Window"),
					run: () => this.commandService.executeCommand('sessions.openLabelInNewWindow', id),
				}),
				new Separator(),
				toAction({
					id: 'sessions.undockLabel',
					label: localize('undockLabel', "Undock from Sessions Activity Bar"),
					run: () => this.toggle(id),
				}),
			],
		});
		return true;
	}

	private setDocked(labels: readonly string[]): void {
		transaction(tx => {
			this.docked.set(labels, tx);
			if (!labels.includes(this.selected.get() ?? '')) {
				this.selected.set(undefined, tx);
			}
		});
		this.save();
	}

	private save(): void {
		this.storageService.store(SessionsActivityBar.STORAGE_KEY, { labels: this.docked.get(), selected: this.selected.get() }, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}

class SessionsLabelActionViewItem extends ActionViewItem {

	constructor(action: IAction, options: IActionViewItemOptions, private readonly labelId: string | undefined, private readonly color: string | undefined) {
		super(undefined, action, { ...options, icon: true, label: false });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.labelId) {
			container.dataset.labelId = this.labelId;
		}
		if (this.color) {
			this.label?.style.setProperty('color', this.color);
		}
	}
}
