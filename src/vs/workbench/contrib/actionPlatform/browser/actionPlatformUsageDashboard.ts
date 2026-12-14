/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import './media/actionPlatformMissionControl.css';
import './media/actionPlatformTaskDetails.css';
import './media/actionPlatformUsageDashboard.css';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { buildUsageDashboard, IUsageRow, taskUsageRecords } from '../common/contextEngine/dashboard.js';
import { formatTokens } from './actionPlatformMissionControlParts.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

export const ACTION_PLATFORM_OPEN_USAGE_COMMAND = 'actionPlatform.openUsage';

class ActionPlatformUsageInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformUsage';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton;
	}

	override get typeId(): string {
		return ActionPlatformUsageInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformUsageInput;
	}

	override getName(): string {
		return localize('actionPlatform.usage.name', "Usage");
	}

	override getIcon(): ThemeIcon {
		return Codicon.graph;
	}
}

function rowTokens(row: IUsageRow): number {
	return row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
}

function formatCost(cost: number): string {
	return `$${cost.toFixed(2)}`;
}

class ActionPlatformUsageDashboard extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformUsage';

	private root: HTMLElement | undefined;
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 300));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
	) {
		super(ActionPlatformUsageDashboard.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-td.ap-usage'));
		this._register(this.tasksService.onDidChangeTasks(() => this.renderScheduler.schedule()));
	}

	override async setInput(input: ActionPlatformUsageInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		await this.tasksService.ready;

		if (!token.isCancellationRequested) {
			this.render();
		}
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		clearNode(this.root);

		const page = append(this.root, $('.ap-t-page.ap-usage-page'));
		const header = append(page, $('.ap-t-header'));

		append(header, $('h1.ap-usage-title')).textContent = localize('actionPlatform.usage.title', "Agent Usage");

		const dashboard = buildUsageDashboard(taskUsageRecords(this.tasksService.tasks));

		if (!dashboard.byTask.length) {
			append(page, $('.ap-t-empty.ap-usage-empty')).textContent = localize('actionPlatform.usage.empty', "No agent usage yet. Usage appears here once a task runs an agent.");

			return;
		}

		this.renderTotals(page, dashboard.total);
		this.renderGroup(page, localize('actionPlatform.usage.byTask', "By Task"), dashboard.byTask, key => {
			const task = this.tasksService.get(key);

			return task ? localize('actionPlatform.usage.taskKey', "{0} {1}", task.id, task.title) : key;
		});
		this.renderGroup(page, localize('actionPlatform.usage.byProvider', "By Provider"), dashboard.byProvider, key => key);
		this.renderGroup(page, localize('actionPlatform.usage.byDay', "By Day"), dashboard.byDay, key => key);
	}

	private renderTotals(container: HTMLElement, total: IUsageRow): void {
		const counters = append(container, $('.ap-mc-counters.ap-usage-totals'));
		const entries: [string, string][] = [
			[localize('actionPlatform.usage.input', "Input"), formatTokens(total.inputTokens)],
			[localize('actionPlatform.usage.output', "Output"), formatTokens(total.outputTokens)],
			[localize('actionPlatform.usage.cacheRead', "Cache Read"), formatTokens(total.cacheReadTokens)],
			[localize('actionPlatform.usage.cacheWrite', "Cache Write"), formatTokens(total.cacheWriteTokens)],
			[localize('actionPlatform.usage.requests', "Requests"), String(total.requests)],
			[localize('actionPlatform.usage.cost', "Cost"), formatCost(total.cost)],
		];

		for (const [label, value] of entries) {
			const counter = append(counters, $('.ap-mc-counter.ap-usage-counter'));

			append(counter, $('.ap-mc-counter-value')).textContent = value;
			append(counter, $('.ap-usage-counter-label')).textContent = label;
		}
	}

	private renderGroup(container: HTMLElement, title: string, rows: readonly IUsageRow[], labelOf: (key: string) => string): void {
		const section = append(container, $('section.ap-usage-section'));

		append(section, $('h2.ap-usage-heading')).textContent = title;

		const table = append(section, $('table.ap-usage-table'));
		const head = append(append(table, $('thead')), $('tr'));
		const columns = [
			localize('actionPlatform.usage.name.column', "Name"),
			localize('actionPlatform.usage.input', "Input"),
			localize('actionPlatform.usage.output', "Output"),
			localize('actionPlatform.usage.cacheRead', "Cache Read"),
			localize('actionPlatform.usage.cacheWrite', "Cache Write"),
			localize('actionPlatform.usage.requests', "Requests"),
			localize('actionPlatform.usage.cost', "Cost"),
			localize('actionPlatform.usage.share', "Share"),
		];

		for (const column of columns) {
			append(head, $('th')).textContent = column;
		}

		const body = append(table, $('tbody'));
		const max = Math.max(1, ...rows.map(rowTokens));

		for (const row of rows) {
			const line = append(body, $('tr'));
			const values = [labelOf(row.key), formatTokens(row.inputTokens), formatTokens(row.outputTokens), formatTokens(row.cacheReadTokens), formatTokens(row.cacheWriteTokens), String(row.requests), formatCost(row.cost)];

			for (const value of values) {
				append(line, $('td')).textContent = value;
			}

			const track = append(append(line, $('td.ap-usage-bar-cell')), $('.ap-usage-bar'));

			append(track, $('.ap-usage-bar-fill')).style.width = `${Math.round(rowTokens(row) / max * 100)}%`;
		}
	}

	override layout(_dimension: Dimension): void { }
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformUsageDashboard, ActionPlatformUsageDashboard.ID, localize('actionPlatform.usage.editor', "Action Platform Usage")),
	[new SyncDescriptor(ActionPlatformUsageInput)]
);

class ActionPlatformUsageInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): ActionPlatformUsageInput {
		return new ActionPlatformUsageInput();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformUsageInput.ID, ActionPlatformUsageInputSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ACTION_PLATFORM_OPEN_USAGE_COMMAND, title: localize2('actionPlatform.openUsage', "Open Usage"), category: localize2('actionPlatform.category', "Action Platform"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new ActionPlatformUsageInput(), { pinned: true });
	}
});
