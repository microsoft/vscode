/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Action } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';

class FilterMenuActionViewItem extends ActionViewItem {
	get anchor(): HTMLElement | undefined { return this.label; }

	override render(container: HTMLElement): void {
		super.render(container);
		this.anchor?.setAttribute('aria-haspopup', 'menu');
		this.anchor?.setAttribute('aria-expanded', 'false');
	}

	protected override updateChecked(): void {
		if (!this.label) {
			return;
		}
		this.label.classList.toggle('checked', this.action.checked === true);
		if (this.action.checked) {
			this.label.setAttribute('aria-description', localize('additionalSessionFiltersActive', "Additional session filters are active."));
		} else {
			this.label.removeAttribute('aria-description');
		}
	}
}

export class SessionsFilterRow extends Disposable {
	readonly element: HTMLElement;
	readonly scopeContainer: HTMLElement;
	private readonly filter: Action;

	constructor(
		container: HTMLElement,
		openFilters: (anchor: HTMLElement, onHide: () => void) => void,
		openFind: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.element = DOM.append(container, DOM.$('.sessions-filter-row', { role: 'group', 'aria-label': localize('sessionFilters', "Session Filters") }));
		this.scopeContainer = DOM.append(this.element, DOM.$('.sessions-filter-row-scope'));
		const actions = DOM.append(this.element, DOM.$('.sessions-filter-row-actions'));
		let filterItem: FilterMenuActionViewItem | undefined;
		this.filter = this._register(new Action('sessionsViewPane.filter', localize('filterSessions', "Filter Sessions"), ThemeIcon.asClassName(Codicon.filter), true, () => {
			const anchor = filterItem?.anchor;
			if (anchor) {
				anchor.setAttribute('aria-expanded', 'true');
				openFilters(anchor, () => anchor.setAttribute('aria-expanded', 'false'));
			}
		}));
		this.filter.checked = false;
		const find = this._register(new Action('sessionsViewPane.find', localize('findSession', "Find Session"), ThemeIcon.asClassName(Codicon.search), true, openFind));
		const toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, actions, {
			ariaLabel: localize('sessionFilterActions', "Session Filter Actions"),
			highlightToggledItems: true,
			actionViewItemProvider: (action, options) => action === this.filter ? filterItem = new FilterMenuActionViewItem(undefined, action, { ...options, icon: true, label: false }) : undefined,
		}));
		toolbar.setActions([this.filter, find]);
	}

	setFiltering(active: boolean): void {
		this.filter.checked = active;
	}
}
