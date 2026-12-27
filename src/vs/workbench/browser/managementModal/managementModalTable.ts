/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { HoverStyle, IHoverLifecycleOptions } from '../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../base/browser/ui/iconLabel/iconLabels.js';
import { ITableRenderer } from '../../../base/browser/ui/table/table.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';

/** How a sortable column reads and orders its rows. */
export interface IManagementModalColumnSort<T> {
	/** Orders two rows; `descending` is passed so a comparator can keep its own tie-breaks in a fixed direction. */
	compare(a: T, b: T, descending: boolean): number;
	/** How the column reads when sorted ascending and descending, for its header and announcements, such as "A to Z". */
	readonly ascendingLabel: string;
	readonly descendingLabel: string;
	/** The direction the column sorts in when it's first chosen. */
	readonly defaultDescending?: boolean;
}

/** A column of the management modal's table. The consumer renders its cells. */
export interface IManagementModalColumn<T> {
	readonly id: string;
	readonly label: string;
	readonly weight: number;
	readonly minimumWidth: number;
	readonly maximumWidth?: number;
	readonly renderer: ITableRenderer<T, unknown>;
	/** Omit to keep the column from sorting; its header then shows the label only. */
	readonly sort?: IManagementModalColumnSort<T>;
}

/** One button in a row's trailing actions. The row's context menu must offer the same action for keyboard users. */
export interface IManagementModalRowAction {
	readonly id: string;
	readonly icon: ThemeIcon;
	/** Shown on hover. */
	readonly label: string;
	/** Names the action and its row for screen readers, such as "Run Daily triage now". */
	readonly ariaLabel: string;
	readonly enabled: boolean;
	run(anchor: HTMLElement): void;
}

interface IRowActionsTemplate {
	readonly container: HTMLElement;
	readonly disposables: DisposableStore;
}

/**
 * Renders a row's trailing actions. They show when the row is pointed at, selected or focused; the row's context menu
 * offers the same actions from the keyboard, so the buttons themselves stay out of the tab order.
 */
export class ManagementModalRowActionsRenderer<T> implements ITableRenderer<T, IRowActionsTemplate> {
	static readonly TEMPLATE_ID = 'management-modal-row-actions';
	readonly templateId = ManagementModalRowActionsRenderer.TEMPLATE_ID;

	constructor(
		private readonly getActions: (row: T) => readonly IManagementModalRowAction[],
		private readonly beforeRun: (row: T) => void,
		private readonly hoverService: IHoverService,
		private readonly hoverLifecycleOptions?: IHoverLifecycleOptions,
	) { }

	renderTemplate(container: HTMLElement): IRowActionsTemplate {
		return { container: dom.append(container, dom.$('.management-modal-row-actions')), disposables: new DisposableStore() };
	}

	renderElement(row: T, _index: number, template: IRowActionsTemplate): void {
		template.disposables.clear();
		dom.clearNode(template.container);
		for (const action of this.getActions(row)) {
			const button = dom.append(template.container, dom.$<HTMLButtonElement>('button.management-modal-row-action', { type: 'button' }));
			button.tabIndex = -1;
			button.disabled = !action.enabled;
			button.dataset.action = action.id;
			button.setAttribute('aria-label', action.ariaLabel);
			dom.append(button, renderIcon(action.icon)).setAttribute('aria-hidden', 'true');
			template.disposables.add(this.hoverService.setupDelayedHover(button, { content: action.label, style: HoverStyle.Pointer }, this.hoverLifecycleOptions));
			template.disposables.add(dom.addDisposableListener(button, dom.EventType.CLICK, event => {
				// Without this the row would also open its details.
				dom.EventHelper.stop(event, true);
				if (!button.disabled) {
					this.beforeRun(row);
					action.run(button);
				}
			}));
		}
	}

	disposeElement(_row: T, _index: number, template: IRowActionsTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: IRowActionsTemplate): void {
		template.disposables.dispose();
	}
}
