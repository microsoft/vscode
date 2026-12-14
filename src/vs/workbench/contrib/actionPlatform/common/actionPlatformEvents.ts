/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorktreeEntry } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { isSecretLine } from './actionPlatformBriefing.js';
import { ITaskApp, LaneStage } from './actionPlatformTasks.js';

export type EventSource = 'you' | 'engine' | 'agent';

export interface IActionPlatformEvent {
	readonly id: number;
	readonly at: number;
	readonly taskId: string;
	readonly appId?: string;
	readonly kind: string;
	readonly text: string;
	readonly source?: EventSource;
}

export interface IEventFilter {
	readonly taskId?: string;
	readonly appId?: string;
	readonly kinds?: readonly string[];
	readonly text?: string;
}

export const TIMELINE_KINDS: readonly string[] = ['issue', 'worktree', 'commit', 'push', 'pullRequest', 'ci', 'retry', 'permission', 'merged', 'review', 'blocked'];

export const REDACTED = '[redacted]';

/**
 * Replaces every line that looks like it carries a secret.
 */
export function redactSecrets(text: string): string {
	return text.split('\n').map(line => isSecretLine(line) ? REDACTED : line).join('\n');
}

export function matchesEvent(event: IActionPlatformEvent, filter: IEventFilter): boolean {
	const needle = filter.text?.trim().toLowerCase();

	return (!filter.taskId || event.taskId === filter.taskId)
		&& (!filter.appId || event.appId === filter.appId)
		&& (!filter.kinds?.length || filter.kinds.includes(event.kind))
		&& (!needle || event.text.toLowerCase().includes(needle) || event.taskId.toLowerCase().includes(needle));
}

/**
 * In-memory event store with one ring buffer per lane, so a chatty lane cannot evict the others.
 */
export class EventRing {

	private readonly lanes = new Map<string, IActionPlatformEvent[]>();

	constructor(private limit: number) { }

	setLimit(limit: number): void {
		this.limit = Math.max(1, limit);

		for (const events of this.lanes.values()) {
			events.splice(0, Math.max(0, events.length - this.limit));
		}
	}

	push(event: IActionPlatformEvent): void {
		const key = `${event.taskId}/${event.appId ?? ''}`;
		const events = this.lanes.get(key) ?? [];

		events.push(event);

		if (events.length > this.limit) {
			events.splice(0, events.length - this.limit);
		}

		this.lanes.set(key, events);
	}

	query(filter: IEventFilter, limit: number): IActionPlatformEvent[] {
		const matching: IActionPlatformEvent[] = [];

		for (const events of this.lanes.values()) {
			for (const event of events) {
				if (matchesEvent(event, filter)) {
					matching.push(event);
				}
			}
		}

		matching.sort((a, b) => a.at - b.at || a.id - b.id);

		return matching.slice(-limit);
	}

	get size(): number {
		let size = 0;

		for (const events of this.lanes.values()) {
			size += events.length;
		}

		return size;
	}
}

export const EVENT_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const EVENT_FILES_KEPT = 2;

export function shouldRotate(size: number, max = EVENT_FILE_MAX_BYTES): boolean {
	return size >= max;
}

export function isExpired(at: number, now: number, days: number): boolean {
	return now - at > days * 24 * 60 * 60 * 1000;
}

/**
 * Worktrees of a repository that no task lane owns; the main checkout is never an orphan.
 */
export function orphanWorktrees(entries: readonly IWorktreeEntry[], repo: string, linked: readonly string[]): IWorktreeEntry[] {
	const trim = (path: string) => path.replace(/[\\/]+$/, '');
	const known = new Set(linked.map(trim));

	return entries.filter(entry => trim(entry.path) !== trim(repo) && !known.has(trim(entry.path)));
}

export interface ITimelineChange {
	readonly kind: string;
	readonly text: string;
}

/**
 * Timeline events implied by a lane change: worktree added, commits, push, pull request, CI result, retry, permission, review and merge.
 */
export function laneTransitions(previous: ITaskApp | undefined, next: ITaskApp): ITimelineChange[] {
	const changes: ITimelineChange[] = [];
	const name = next.appName;

	if (next.worktreePath && next.worktreePath !== previous?.worktreePath) {
		changes.push({ kind: 'worktree', text: `${name}: worktree ${next.worktreePath} on ${next.branch ?? ''}`.trim() });
	}

	if (previous && previous.stage === LaneStage.Commit && next.stage !== LaneStage.Commit && next.stage !== LaneStage.Agent) {
		changes.push({ kind: 'commit', text: `${name}: commits checked` });
	}

	if (previous && previous.stage === LaneStage.Push && next.stage === LaneStage.PullRequest) {
		changes.push({ kind: 'push', text: `${name}: pushed ${next.branch ?? ''}`.trim() });
	}

	if (next.pullRequest && next.pullRequest.number !== previous?.pullRequest?.number) {
		changes.push({ kind: 'pullRequest', text: `${name}: pull request #${next.pullRequest.number} opened` });
	}

	if (next.ci && (next.ci.runNumber !== previous?.ci?.runNumber || next.ci.status !== previous?.ci?.status)) {
		changes.push({ kind: 'ci', text: `${name}: CI #${next.ci.runNumber} ${next.ci.status}` });
	}

	if (previous && next.attempt > previous.attempt) {
		changes.push({ kind: 'retry', text: `${name}: automatic retry ${next.attempt}` });
	}

	if (next.pendingPermission && next.pendingPermission.id !== previous?.pendingPermission?.id) {
		changes.push({ kind: 'permission', text: `${name}: permission asked for ${next.pendingPermission.tool}` });
	}

	if (next.stage === LaneStage.Review && next.status === 'done' && (previous?.stage !== LaneStage.Review || previous.status !== 'done')) {
		changes.push({ kind: 'review', text: `${name}: ready for review` });
	}

	if ((next.status === 'blocked' || next.status === 'failed') && previous?.status !== next.status) {
		changes.push({ kind: 'blocked', text: `${name}: ${next.status}${next.blockedReason ? ` (${next.blockedReason})` : ''}` });
	}

	if (next.stage === LaneStage.Merged && previous?.stage !== LaneStage.Merged) {
		changes.push({ kind: 'merged', text: `${name}: merged` });
	}

	return changes;
}

/**
 * The input that started or restarted the agent of a lane, when its Agent stage record gained a new input.
 */
export function agentInput(previous: ITaskApp | undefined, next: ITaskApp): string | undefined {
	const last = [...(next.stages ?? [])].reverse().find(record => record.stage === LaneStage.Agent);
	const before = [...(previous?.stages ?? [])].reverse().find(record => record.stage === LaneStage.Agent);

	return last?.input && (last.input !== before?.input || last.startedAt !== before?.startedAt) ? last.input : undefined;
}
