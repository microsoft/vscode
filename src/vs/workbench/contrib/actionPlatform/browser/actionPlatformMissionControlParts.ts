/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { compactTokens, IMissionCounters, StageState } from '../common/actionPlatformMissionControl.js';
import { ITaskApp, LaneStage, LaneStatus } from '../common/actionPlatformTasks.js';

export function button(container: HTMLElement, classes: string, label: string, store: DisposableStore, run: () => unknown): HTMLButtonElement {
	const element = append(container, $(`button${classes}`)) as HTMLButtonElement;

	element.textContent = label;
	store.add(addDisposableListener(element, EventType.CLICK, e => {
		e.stopPropagation();
		run();
	}));

	return element;
}

export function stageLabel(stage: LaneStage): string {
	switch (stage) {
		case LaneStage.Draft: return localize('actionPlatform.mc.stage.draft', "Draft");
		case LaneStage.Issue: return localize('actionPlatform.mc.stage.issue', "Issue");
		case LaneStage.Worktree: return localize('actionPlatform.mc.stage.worktrees', "Worktrees");
		case LaneStage.Agent: return localize('actionPlatform.mc.stage.agents', "Agents");
		case LaneStage.Tests: return localize('actionPlatform.mc.stage.tests', "Tests");
		case LaneStage.Quality: return localize('actionPlatform.mc.stage.quality', "Quality");
		case LaneStage.Commit: return localize('actionPlatform.mc.stage.commits', "Commits");
		case LaneStage.Push: return localize('actionPlatform.mc.stage.push', "Push");
		case LaneStage.PullRequest: return localize('actionPlatform.mc.stage.pullRequest', "Pull Request");
		case LaneStage.Ci: return localize('actionPlatform.mc.stage.ci', "CI");
		case LaneStage.AutoReview: return localize('actionPlatform.mc.stage.autoReview', "Auto Review");
		case LaneStage.ReleaseDev: return localize('actionPlatform.mc.stage.releaseDev', "Release Dev");
		case LaneStage.DeployDev: return localize('actionPlatform.mc.stage.deployDev', "Deploy Dev");
		case LaneStage.Merge: return localize('actionPlatform.mc.stage.merge', "Merge");
		case LaneStage.ReleaseProd: return localize('actionPlatform.mc.stage.releaseProd', "Release Prod");
		case LaneStage.DeployProd: return localize('actionPlatform.mc.stage.deployProd', "Deploy Prod");
		case LaneStage.Review: return localize('actionPlatform.mc.stage.review', "Review");
		case LaneStage.Merged: return localize('actionPlatform.mc.stage.merged', "Merged");
	}
}

export function stageStateLabel(state: StageState): string {
	switch (state) {
		case 'pending': return localize('actionPlatform.mc.state.pending', "Pending");
		case 'running': return localize('actionPlatform.mc.state.running', "Running");
		case 'done': return localize('actionPlatform.mc.state.done', "Done");
		case 'failed': return localize('actionPlatform.mc.state.failed', "Failed");
		case 'blocked': return localize('actionPlatform.mc.state.blocked', "Blocked");
	}
}

export function laneStatusLabel(status: LaneStatus): string {
	switch (status) {
		case 'idle': return localize('actionPlatform.mc.lane.idle', "Idle");
		case 'queued': return localize('actionPlatform.mc.lane.queued', "Queued");
		case 'running': return localize('actionPlatform.mc.lane.running', "Running");
		case 'waiting': return localize('actionPlatform.mc.lane.waiting', "Waiting for you");
		case 'blocked': return localize('actionPlatform.mc.lane.blocked', "Blocked");
		case 'failed': return localize('actionPlatform.mc.lane.failed', "Failed");
		case 'stopped': return localize('actionPlatform.mc.lane.stopped', "Stopped");
		case 'done': return localize('actionPlatform.mc.lane.done', "Ready for review");
	}
}

export function laneStatusClass(status: LaneStatus): string {
	switch (status) {
		case 'running':
		case 'queued': return 'warn';
		case 'waiting': return 'review';
		case 'done': return 'pass';
		case 'blocked':
		case 'failed': return 'fail';
		default: return '';
	}
}

export function formatTokens(value: number): string {
	return compactTokens(value);
}

export function formatElapsed(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	const minutes = Math.floor(seconds / 60);

	if (minutes >= 60) {
		return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
	}

	return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function laneElapsed(lane: ITaskApp, now: number): number | undefined {
	const stages = lane.stages ?? [];

	if (!stages.length) {
		return undefined;
	}

	const last = stages[stages.length - 1];
	const active = lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting';

	return (active ? now : last.finishedAt ?? last.startedAt) - stages[0].startedAt;
}

export function laneUsageLabel(lane: ITaskApp): string {
	if (!lane.usage) {
		return '';
	}

	const tokens = formatTokens(lane.usage.inputTokens + lane.usage.outputTokens);

	return lane.usage.costEstimate ? localize('actionPlatform.mc.usageCost', "{0} tokens, ~${1}", tokens, lane.usage.costEstimate.toFixed(2)) : localize('actionPlatform.mc.usage', "{0} tokens", tokens);
}

export function renderCounters(container: HTMLElement, counters: IMissionCounters): void {
	const row = append(container, $('.ap-mc-counters'));
	const entries: [string, number, string][] = [
		[localize('actionPlatform.mc.running', "Running"), counters.running, 'warn'],
		[localize('actionPlatform.mc.waiting', "Waiting for you"), counters.waiting, 'review'],
		[localize('actionPlatform.mc.review', "Ready for review"), counters.review, 'pass'],
		[localize('actionPlatform.mc.blocked', "Blocked"), counters.blocked, 'fail'],
		[localize('actionPlatform.mc.failed', "Failed"), counters.failed, 'fail'],
	];

	row.setAttribute('role', 'group');
	row.setAttribute('aria-label', localize('actionPlatform.mc.countersLabel', "Agent counters"));

	for (const [label, value, tone] of entries) {
		const cell = append(row, $(`.ap-mc-counter.${tone}`));

		append(cell, $('.ap-mc-counter-value')).textContent = String(value);
		append(cell, $('.ap-mc-counter-label')).textContent = label;
	}

	const usage = append(row, $('.ap-mc-counter'));

	append(usage, $('.ap-mc-counter-value')).textContent = formatTokens(counters.inputTokens + counters.outputTokens);
	append(usage, $('.ap-mc-counter-label')).textContent = counters.cost
		? localize('actionPlatform.mc.usageAcrossCost', "Usage across {0} worktrees, ~${1}", counters.worktrees, counters.cost.toFixed(2))
		: localize('actionPlatform.mc.usageAcross', "Usage across {0} worktrees", counters.worktrees);
}
