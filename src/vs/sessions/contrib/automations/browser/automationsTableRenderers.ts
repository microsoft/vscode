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
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IAutomationDescriptor } from '../../../../workbench/contrib/chat/common/automations/automation.js';

export type AutomationCategory = 'all' | 'personal' | 'cloud' | 'repository';
export type AutomationColumn = 'name' | 'schedule' | 'target' | 'lastRun' | 'enabled';

export interface AutomationRow {
	readonly automation: IAutomationDescriptor;
	readonly category: Exclude<AutomationCategory, 'all'>;
	readonly name: string;
	readonly schedule: string;
	readonly target: string;
	readonly lastRun: string;
	readonly lastRunTime: string;
	readonly enabled: string;
	readonly canUpdate: boolean;
	/** The latest run's state, as the row's status icon shows it. */
	readonly runState?: AutomationRunState;
}

/**
 * What the latest run of an automation did. `nothingToDo` and `needsAttention` are the
 * outcomes the Agent Host will report with run summaries; until then only sample data
 * (`chat.automations.sampleResults`) produces them.
 */
export type AutomationRunState = 'none' | 'unknown' | 'starting' | 'running' | 'needsInput' | 'succeeded' | 'nothingToDo' | 'failed' | 'needsAttention';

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
		case 'nothingToDo': return { icon: Codicon.circleSlash, label: localize('automations.modal.state.nothingToDo', "Nothing to do") };
		case 'failed': return { icon: Codicon.error, label: localize('automations.modal.state.failed', "Failed") };
		case 'needsAttention': return { icon: Codicon.warning, label: localize('automations.modal.state.needsAttention', "Needs attention") };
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
	private readonly toggles = new Map<string, Switch>();

	constructor(
		private readonly column: AutomationColumn,
		private readonly toggle: (automation: IAutomationDescriptor) => void,
		private readonly hoverService: IHoverService,
	) {
		this.templateId = `automation-${column}`;
	}

	renderTemplate(container: HTMLElement): CellTemplate {
		const label = dom.append(container, dom.$('.automations-modal-cell'));
		label.classList.toggle('toggle-cell', this.column === 'enabled');
		label.classList.toggle('status-cell', this.column === 'lastRun');
		return { label, disposables: new DisposableStore() };
	}

	renderElement(row: AutomationRow, _index: number, template: CellTemplate): void {
		template.disposables.clear();
		dom.clearNode(template.label);
		if (this.column === 'enabled') {
			const label = row.canUpdate
				? localize('automations.modal.toggle', "Turn on automation {0}", row.name)
				: localize('automations.modal.readOnly', "Automation {0} cannot be changed. {1}", row.name, row.automation.readOnlyReason ?? localize('automations.modal.providerUnavailable', "Its provider is unavailable."));
			const toggle = template.disposables.add(new Switch({ ariaLabel: label, checked: row.automation.enabled, disabled: !row.canUpdate, title: false }));
			template.label.appendChild(toggle.domNode);
			toggle.domNode.dataset.automationId = row.automation.id;
			this.toggles.set(row.automation.id, toggle);
			template.disposables.add(toDisposable(() => this.toggles.delete(row.automation.id)));
			template.disposables.add(this.hoverService.setupDelayedHover(toggle.domNode, { content: row.automation.enabled ? localize('automations.modal.isOn', "On") : localize('automations.modal.isOff', "Off") }));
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
			const hover = presentation.icon && row.lastRunTime ? `${presentation.label} \u00b7 ${new Date(row.lastRunTime).toLocaleString()}` : row.lastRun;
			template.disposables.add(this.hoverService.setupDelayedHover(template.label, { content: hover }));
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

	getToggle(id: string | undefined): HTMLElement | undefined {
		return id === undefined ? undefined : this.toggles.get(id)?.domNode;
	}
}

interface AutomationColumnDefinition {
	readonly id: AutomationColumn;
	readonly label: string;
	readonly weight: number;
	readonly minimumWidth: number;
	readonly sortOptions: readonly { descending: boolean; text: string }[];
}

export const automationTableColumns: readonly AutomationColumnDefinition[] = [
	{
		id: 'name', label: localize('automations.modal.name', "Name"), weight: 0.3, minimumWidth: 180,
		sortOptions: [
			{ descending: false, text: localize('automations.modal.sort.nameAscending', "Name (A-Z)") },
			{ descending: true, text: localize('automations.modal.sort.nameDescending', "Name (Z-A)") },
		],
	},
	{
		id: 'schedule', label: localize('automations.modal.schedule', "Schedule"), weight: 0.25, minimumWidth: 160,
		sortOptions: [
			{ descending: false, text: localize('automations.modal.sort.scheduleAscending', "Schedule (A-Z)") },
			{ descending: true, text: localize('automations.modal.sort.scheduleDescending', "Schedule (Z-A)") },
		],
	},
	{
		id: 'target', label: localize('automations.modal.target', "Runs on"), weight: 0.2, minimumWidth: 140,
		sortOptions: [
			{ descending: false, text: localize('automations.modal.sort.targetAscending', "Runs on (A-Z)") },
			{ descending: true, text: localize('automations.modal.sort.targetDescending', "Runs on (Z-A)") },
		],
	},
	{
		id: 'lastRun', label: localize('automations.modal.lastRun', "Last run"), weight: 0.2, minimumWidth: 160,
		sortOptions: [
			{ descending: true, text: localize('automations.modal.sort.newest', "Last Run (Newest First)") },
			{ descending: false, text: localize('automations.modal.sort.oldest', "Last Run (Oldest First)") },
		],
	},
	{
		id: 'enabled', label: localize('automations.modal.on', "On"), weight: 0.05, minimumWidth: 48,
		sortOptions: [
			{ descending: true, text: localize('automations.modal.sort.enabled', "On First") },
			{ descending: false, text: localize('automations.modal.sort.disabled', "Off First") },
		],
	},
];

export const automationTableSortOptions = automationTableColumns.flatMap(column => column.sortOptions.map(option => ({ column: column.id, ...option })));
