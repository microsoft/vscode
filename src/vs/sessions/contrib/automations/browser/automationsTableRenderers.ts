/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ITableRenderer } from '../../../../base/browser/ui/table/table.js';
import { Switch } from '../../../../base/browser/ui/toggle/switch.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ManagementModalRowControls, type IManagementModalRowAction } from '../../../../workbench/browser/managementModal/managementModal.js';
import { IAutomationDescriptor } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationActivity, AutomationSortColumn } from './automationsModalPresentation.js';

export type AutomationCategory = 'all' | 'personal' | 'cloud' | 'repository';
export type AutomationColumn = AutomationSortColumn;

/** Rows are a little taller than list rows so the catalogue scans comfortably. */
export const AUTOMATION_TABLE_ROW_HEIGHT = 32;

export interface AutomationRow {
	readonly automation: IAutomationDescriptor;
	readonly category: Exclude<AutomationCategory, 'all'>;
	readonly name: string;
	/** The cadence in words. */
	readonly schedule: string;
	/** The cadence, next run, raw expression and time zone, for the Schedule hover. */
	readonly scheduleDetails: string;
	/** When it next runs on its own, for sorting by Schedule. */
	readonly nextRunTime: number | undefined;
	readonly target: string;
	/** The folder, host and harness the automation runs with, for the top bar's filters. */
	readonly workspace?: string;
	readonly environment?: string;
	readonly harness?: string;
	readonly lastRun: string;
	readonly lastRunTime: string;
	/** The latest run's session, which Last run opens in one click. */
	readonly latestSession?: URI;
	/** A cloud run's page on GitHub, which Last run opens when the run has no session here. */
	readonly latestExternal?: URI;
	/** On, Off, Ended or Ran once. */
	readonly enabled: string;
	readonly activity: AutomationActivity;
	/** The On control shows the saved state but cannot be changed right now. */
	readonly locked: boolean;
	/** Why the On control looks as it does. */
	readonly enablementReason: string | undefined;
	readonly canUpdate: boolean;
	/** The latest run's state, as the row's status icon shows it. */
	readonly runState?: AutomationRunState;
}

/** The On column's hover and the state part of accessible summaries. */
export function getAutomationEnablementText(row: AutomationRow): string {
	return row.enablementReason ? localize('automations.modal.enablementText', "{0}. {1}", row.enabled, row.enablementReason) : row.enabled;
}

/** What the latest run of an automation did. */
export type AutomationRunState = 'none' | 'unknown' | 'starting' | 'running' | 'needsInput' | 'succeeded' | 'failed';

export interface IAutomationRunStatePresentation {
	readonly icon: ThemeIcon | undefined;
	readonly label: string;
}

export function getAutomationRunStatePresentation(state: AutomationRunState): IAutomationRunStatePresentation {
	switch (state) {
		case 'none': return { icon: undefined, label: localize('automations.modal.state.none', "Never") };
		case 'unknown': return { icon: undefined, label: localize('automations.modal.state.unknown', "Unknown") };
		case 'starting': return { icon: ThemeIcon.modify(Codicon.loading, 'spin'), label: localize('automations.modal.state.starting', "Starting") };
		case 'running': return { icon: Codicon.sessionInProgress, label: localize('automations.modal.state.running', "Running") };
		case 'needsInput': return { icon: Codicon.reportQuestion, label: localize('automations.modal.state.needsInput', "Needs input") };
		case 'succeeded': return { icon: Codicon.passFilled, label: localize('automations.modal.state.succeeded', "Succeeded") };
		case 'failed': return { icon: Codicon.error, label: localize('automations.modal.state.failed', "Failed") };
	}
}

/** The colored status icon for a run state, labeled for screen readers and on hover by its owner. */
export function renderAutomationRunStateIcon(container: HTMLElement, state: AutomationRunState): HTMLElement | undefined {
	const icon = getAutomationRunStatePresentation(state).icon;
	if (!icon) {
		return undefined;
	}
	const element = dom.append(container, renderIcon(icon));
	element.classList.add('automations-modal-run-state', `state-${state}`);
	element.setAttribute('aria-hidden', 'true');
	return element;
}

/** "2 hours ago", or the state alone when the run has no time yet. */
export function formatAutomationRunTime(time: string): string {
	return time ? fromNow(new Date(time), true, true) : '';
}

interface CellTemplate {
	readonly label: HTMLElement;
	readonly disposables: DisposableStore;
}

export class AutomationCellRenderer implements ITableRenderer<AutomationRow, CellTemplate> {
	readonly templateId: string;

	constructor(
		private readonly column: AutomationColumn,
		private readonly toggle: (automation: IAutomationDescriptor) => void,
		private readonly hoverService: IHoverService,
		private readonly rowControls: ManagementModalRowControls,
		private readonly openLatest?: (row: AutomationRow) => void,
	) {
		this.templateId = `automation-${column}`;
	}

	renderTemplate(container: HTMLElement): CellTemplate {
		const label = dom.append(container, dom.$('.management-modal-cell'));
		label.classList.toggle('toggle-cell', this.column === 'enabled');
		label.classList.toggle('status-cell', this.column === 'lastRun');
		return { label, disposables: new DisposableStore() };
	}

	renderElement(row: AutomationRow, _index: number, template: CellTemplate): void {
		template.disposables.clear();
		dom.clearNode(template.label);
		template.label.classList.remove('muted', 'can-open');
		if (this.column === 'enabled') {
			// The hover sits on the cell, which still receives the pointer when the switch is disabled.
			template.disposables.add(this.hoverService.setupDelayedHover(template.label, { content: getAutomationEnablementText(row) }));
			if (row.activity === 'completed') {
				// A one-time automation that already ran has no state to switch, so it shows no control.
				const none = dom.append(template.label, dom.$('span.automations-modal-cell-none'));
				none.textContent = '\u2014';
				none.setAttribute('aria-hidden', 'true');
				return;
			}
			const label = row.locked
				? localize('automations.modal.locked', "Automation {0}. {1}", row.name, getAutomationEnablementText(row))
				: localize('automations.modal.toggle', "Turn on automation {0}", row.name);
			const toggle = template.disposables.add(new Switch({ ariaLabel: label, checked: row.automation.enabled, disabled: row.locked, title: false }));
			template.label.appendChild(toggle.domNode);
			template.disposables.add(this.rowControls.register(row.automation.id, toggle.domNode));
			template.disposables.add(toggle.onChange(() => {
				toggle.checked = row.automation.enabled;
				this.toggle(row.automation);
			}));
		} else if (this.column === 'lastRun' && row.runState !== undefined) {
			const state = row.runState;
			const presentation = getAutomationRunStatePresentation(state);
			const time = formatAutomationRunTime(row.lastRunTime);
			renderAutomationRunStateIcon(template.label, state);
			const text = dom.append(template.label, dom.$('span.automations-modal-cell-text'));
			text.textContent = state === 'starting' ? row.lastRun : state === 'none' ? presentation.label : time || presentation.label;
			template.label.classList.toggle('muted', state === 'none' || state === 'unknown' && !time);
			const openLatest = this.openLatest;
			const canOpen = !!openLatest && (!!row.latestSession || !!row.latestExternal);
			template.label.classList.toggle('can-open', canOpen);
			const openHint = row.latestSession ? localize('automations.modal.lastRunOpenSession', "Select to open its session.") : localize('automations.modal.lastRunOpenGitHub', "Select to open it on GitHub.");
			template.disposables.add(this.hoverService.setupDelayedHover(template.label, { content: canOpen ? localize('automations.modal.lastRunHoverWithOpenHint', "{0}\n{1}", row.lastRun, openHint) : row.lastRun }));
			if (canOpen) {
				template.disposables.add(dom.addDisposableListener(template.label, dom.EventType.CLICK, event => {
					// One click opens the latest session instead of the details.
					dom.EventHelper.stop(event, true);
					openLatest(row);
				}));
			}
		} else if (this.column === 'schedule') {
			template.label.textContent = row.schedule;
			template.label.classList.toggle('muted', row.activity !== 'active');
			template.disposables.add(this.hoverService.setupDelayedHover(template.label, { content: row.scheduleDetails }));
		} else {
			template.label.textContent = row[this.column];
			template.disposables.add(this.hoverService.setupDelayedHover(template.label, { content: row[this.column] }));
		}
	}

	disposeElement(_row: AutomationRow, _index: number, template: CellTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: CellTemplate): void {
		template.disposables.dispose();
	}
}

/** What a row's trailing actions do. */
export interface IAutomationRowActions {
	run(automation: IAutomationDescriptor): void;
	edit(automation: IAutomationDescriptor): void;
	showMenu(automation: IAutomationDescriptor, anchor: HTMLElement): void;
	canRun(automation: IAutomationDescriptor): boolean;
}

/** Room for the three row actions, so the column never squeezes them. */
export const AUTOMATION_ACTIONS_COLUMN_WIDTH = 88;

/**
 * Run now, Edit and More at the end of a row, so the common actions take one click. They show when the row is pointed
 * at, selected or focused; the row's context menu offers the same actions from the keyboard.
 */
export function getAutomationRowActions(row: AutomationRow, actions: IAutomationRowActions): IManagementModalRowAction[] {
	const automation = row.automation;
	return [
		{ id: 'run', icon: Codicon.play, label: localize('automations.modal.rowRun', "Run Now"), ariaLabel: localize('automations.modal.rowRunLabel', "Run {0} now", row.name), enabled: actions.canRun(automation), run: () => actions.run(automation) },
		{ id: 'edit', icon: Codicon.edit, label: localize('automations.modal.rowEdit', "Edit"), ariaLabel: localize('automations.modal.rowEditLabel', "Edit {0}", row.name), enabled: row.canUpdate, run: () => actions.edit(automation) },
		{ id: 'more', icon: Codicon.ellipsis, label: localize('automations.modal.rowMore', "More Actions"), ariaLabel: localize('automations.modal.rowMoreLabel', "More actions for {0}", row.name), enabled: true, run: anchor => actions.showMenu(automation, anchor) },
	];
}

interface AutomationColumnDefinition {
	readonly id: AutomationColumn;
	readonly label: string;
	readonly weight: number;
	readonly minimumWidth: number;
	/** How the column reads when sorted ascending and descending, for its header and announcements; none when it doesn't sort. */
	readonly ascendingLabel?: string;
	readonly descendingLabel?: string;
}

export const automationTableColumns: readonly AutomationColumnDefinition[] = [
	{
		id: 'name', label: localize('automations.modal.name', "Name"), weight: 0.3, minimumWidth: 180,
		ascendingLabel: localize('automations.modal.sort.nameAscending', "A to Z"),
		descendingLabel: localize('automations.modal.sort.nameDescending', "Z to A"),
	},
	{
		id: 'schedule', label: localize('automations.modal.schedule', "Schedule"), weight: 0.25, minimumWidth: 160,
		ascendingLabel: localize('automations.modal.sort.scheduleAscending', "next run soonest first"),
		descendingLabel: localize('automations.modal.sort.scheduleDescending', "next run latest first"),
	},
	{
		id: 'target', label: localize('automations.modal.target', "Runs on"), weight: 0.2, minimumWidth: 140,
		ascendingLabel: localize('automations.modal.sort.targetAscending', "A to Z"),
		descendingLabel: localize('automations.modal.sort.targetDescending', "Z to A"),
	},
	{
		id: 'lastRun', label: localize('automations.modal.lastRun', "Last run"), weight: 0.2, minimumWidth: 160,
		ascendingLabel: localize('automations.modal.sort.oldest', "oldest first"),
		descendingLabel: localize('automations.modal.sort.newest', "newest first"),
	},
	// The Enabled, Disabled and All filters already sort out the switches, so that column doesn't sort.
	{ id: 'enabled', label: localize('automations.modal.enabledColumn', "Enabled"), weight: 0.05, minimumWidth: 72 },
];
