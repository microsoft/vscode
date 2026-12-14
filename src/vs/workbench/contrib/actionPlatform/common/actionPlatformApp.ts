/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CiState, ciStateOf, IActionPlatformPipelineRun } from './actionPlatformPipelines.js';

export const enum Tone {
	Ok = 'ok',
	Warn = 'warn',
	Bad = 'bad',
	Info = 'info',
	Muted = 'muted',
}

export interface IActionPlatformMe {
	readonly scope?: readonly string[] | null;
	readonly permissions?: Readonly<Record<string, boolean>>;
}

export interface IScopeAccess {
	readonly known: boolean;
	readonly read: boolean;
	readonly write: boolean;
	readonly release: boolean;
	readonly admin: boolean;
}

export const TOKEN_SCOPES = ['read', 'write', 'release', 'admin'] as const;

export function scopeAccess(me: IActionPlatformMe | undefined): IScopeAccess {
	const scope = me?.scope;

	if (!scope) {
		return { known: false, read: true, write: true, release: true, admin: true };
	}

	const has = (name: string) => scope.includes(name) || scope.includes('admin');

	return { known: true, read: true, write: has('write'), release: has('release'), admin: scope.includes('admin') };
}

export interface IActionPlatformRunDetail {
	readonly run: IActionPlatformPipelineRun;
	readonly stages?: readonly IActionPlatformStage[] | null;
	readonly causes?: readonly string[];
}

export interface IActionPlatformStage {
	readonly id: string;
	readonly name: string;
	readonly status: string;
	readonly duration_ms?: number | null;
	readonly parent_id?: string | null;
}

export interface IActionPlatformTestFailure {
	readonly name: string;
	readonly class_name?: string;
	readonly message?: string;
}

export interface IActionPlatformTests {
	readonly report?: {
		readonly total: number;
		readonly passed: number;
		readonly failed: number;
		readonly skipped: number;
		readonly failures: readonly IActionPlatformTestFailure[];
	} | null;
}

export interface IActionPlatformLogPage {
	readonly text: string;
	readonly next_start: number;
	readonly more: boolean;
	readonly truncated?: boolean;
	readonly start?: number;
}

export interface ILogState {
	readonly text: string;
	readonly next: number;
	readonly more: boolean;
	readonly truncated: boolean;
}

export interface IActionPlatformMarkdown {
	readonly markdown: string;
}

export function statusTone(status: string | undefined | null): Tone {
	const value = (status ?? '').toLowerCase();

	if (['healthy', 'live', 'deployed', 'verified', 'done', 'approved', 'merged', 'published'].includes(value)) {
		return Tone.Ok;
	}

	if (['rolled_back', 'rollback', 'blocked', 'frozen', 'warning', 'stale'].includes(value)) {
		return Tone.Warn;
	}

	switch (ciStateOf({ job: '', number: 0, status: value })) {
		case CiState.Success: return Tone.Ok;
		case CiState.Failure: return Tone.Bad;
		case CiState.Running: return Tone.Info;
		default: return Tone.Muted;
	}
}

export function eventTone(kind: string): Tone {
	const value = kind.toLowerCase();

	if (/fail|error|abort/.test(value)) {
		return Tone.Bad;
	}

	if (/warn|rollback|rolled|freeze|skip|retry/.test(value)) {
		return Tone.Warn;
	}

	if (/succe|finish|pass|healthy|approv|complete|verified|done|merged|published/.test(value)) {
		return Tone.Ok;
	}

	return Tone.Info;
}

export function formatDuration(ms: number | null | undefined): string {
	if (ms === null || ms === undefined || ms < 0 || !isFinite(ms)) {
		return '—';
	}

	const seconds = Math.round(ms / 1000);
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const rest = seconds % 60;

	if (hours > 0) {
		return `${hours}h ${String(minutes).padStart(2, '0')}m`;
	}

	return `${minutes}m ${String(rest).padStart(2, '0')}s`;
}

export function durationBetween(start: string | null | undefined, end: string | null | undefined): number | undefined {
	if (!start || !end) {
		return undefined;
	}

	const ms = Date.parse(end) - Date.parse(start);

	return isNaN(ms) ? undefined : ms;
}

export function mergeLogChunk(state: ILogState | undefined, chunk: IActionPlatformLogPage): ILogState {
	const start = chunk.start ?? 0;
	let text: string;

	if (!state || (start === 0 && state.next === 0)) {
		text = chunk.text;
	} else if (start >= state.next) {
		text = state.text + chunk.text;
	} else {
		text = state.text + chunk.text.slice(state.next - start);
	}

	return { text, next: Math.max(chunk.next_start, state?.next ?? 0), more: chunk.more, truncated: !!state?.truncated || !!chunk.truncated };
}

export function lineCount(text: string): number {
	if (!text) {
		return 0;
	}

	return text.replace(/\n$/, '').split('\n').length;
}

export const enum RunAction {
	Rerun = 'rerun',
	Retry = 'retry',
	Cancel = 'cancel',
}

export const enum RunActionBlock {
	None = 'none',
	Scope = 'scope',
	Running = 'running',
	NotFailed = 'notFailed',
	NotRunning = 'notRunning',
}

export function runActionBlock(action: RunAction, status: string, canWrite: boolean): RunActionBlock {
	if (!canWrite) {
		return RunActionBlock.Scope;
	}

	const state = ciStateOf({ job: '', number: 0, status });

	switch (action) {
		case RunAction.Rerun: return state === CiState.Running ? RunActionBlock.Running : RunActionBlock.None;
		case RunAction.Retry: return state === CiState.Failure ? RunActionBlock.None : RunActionBlock.NotFailed;
		case RunAction.Cancel: return state === CiState.Running ? RunActionBlock.None : RunActionBlock.NotRunning;
	}
}

export function nextTabIndex(current: number, key: string, count: number): number | undefined {
	if (count <= 0) {
		return undefined;
	}

	switch (key) {
		case 'ArrowRight':
		case 'ArrowDown':
			return (current + 1) % count;
		case 'ArrowLeft':
		case 'ArrowUp':
			return (current - 1 + count) % count;
		case 'Home':
			return 0;
		case 'End':
			return count - 1;
		default:
			return undefined;
	}
}

export interface IBriefingNote {
	readonly title: string;
	readonly body: string;
	readonly tags: readonly string[];
	readonly updated_at?: string;
}

export function buildBriefing(heading: string, notes: readonly IBriefingNote[]): string {
	const parts = [`# Context briefing: ${heading}`, '', `Notes: ${notes.length}`, ''];

	for (const note of notes) {
		parts.push(`## ${note.title}`);

		if (note.tags.length) {
			parts.push(`Tags: ${note.tags.join(', ')}`);
		}

		if (note.updated_at) {
			parts.push(`Updated: ${note.updated_at}`);
		}

		parts.push('', note.body.trim(), '');
	}

	return parts.join('\n');
}

export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

export function parseTags(value: string): string[] {
	const tags = value.split(',').map(tag => tag.trim().toLowerCase()).filter(Boolean);

	return [...new Set(tags)];
}

export function matchesNote(note: IBriefingNote, query: string): boolean {
	const needle = query.trim().toLowerCase();

	if (!needle) {
		return true;
	}

	return `${note.title} ${note.tags.join(' ')} ${note.body}`.toLowerCase().includes(needle);
}

export interface IReleaseFlags {
	readonly tag: string;
	readonly prerelease: boolean;
	readonly draft: boolean;
	readonly published_at?: string | null;
}

export function latestReleaseTag(releases: readonly IReleaseFlags[]): string | undefined {
	return releases
		.filter(release => !release.draft && !release.prerelease && release.published_at)
		.sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''))[0]?.tag;
}

export interface IReadinessCheck {
	readonly id: string;
	readonly ok: boolean;
	readonly detail?: string;
	readonly severity?: string;
	readonly fix?: string | null;
}

export interface IReadinessRow {
	readonly stage: string;
	readonly status: string;
	readonly verdict: string;
	readonly ok?: boolean | null;
	readonly checks: readonly IReadinessCheck[];
	readonly checked_at?: string | null;
}

export interface IStageCheck extends IReadinessCheck {
	readonly stage: string;
}

export function readinessChecks(rows: readonly IReadinessRow[]): { checks: IStageCheck[]; passed: number } {
	const checks = rows.flatMap(row => row.checks.map(check => ({ ...check, stage: row.stage })));

	return { checks, passed: checks.filter(check => check.ok).length };
}

export const enum TimelineKind {
	Released = 'released',
	PullRequest = 'pullRequest',
	CiRun = 'ciRun',
	Deployment = 'deployment',
}

export interface ITimelineSource {
	readonly release: { readonly tag: string; readonly published_at?: string | null };
	readonly pull_requests: readonly { readonly number: number; readonly title: string; readonly merged_at?: string | null; readonly created_at: string }[];
	readonly ci_runs: readonly { readonly number: number; readonly status: string; readonly name?: string | null; readonly started_at?: string | null }[];
	readonly deployments: readonly { readonly target: string; readonly stage?: string | null; readonly status: string; readonly started_at?: string | null; readonly finished_at?: string | null }[];
}

export interface ITimelineEntry {
	readonly at: string;
	readonly kind: TimelineKind;
	readonly subject: string;
	readonly status: string;
	readonly tone: Tone;
}

export function releaseTimeline(source: ITimelineSource): ITimelineEntry[] {
	const entries: ITimelineEntry[] = [];

	for (const pr of source.pull_requests) {
		entries.push({ at: pr.merged_at ?? pr.created_at, kind: TimelineKind.PullRequest, subject: `#${pr.number} ${pr.title}`, status: pr.merged_at ? 'merged' : 'open', tone: pr.merged_at ? Tone.Ok : Tone.Info });
	}

	for (const run of source.ci_runs) {
		if (run.started_at) {
			entries.push({ at: run.started_at, kind: TimelineKind.CiRun, subject: `#${run.number}${run.name ? ` ${run.name}` : ''}`, status: run.status, tone: statusTone(run.status) });
		}
	}

	if (source.release.published_at) {
		entries.push({ at: source.release.published_at, kind: TimelineKind.Released, subject: source.release.tag, status: 'published', tone: Tone.Info });
	}

	for (const deployment of source.deployments) {
		const at = deployment.finished_at ?? deployment.started_at;

		if (at) {
			entries.push({ at, kind: TimelineKind.Deployment, subject: deployment.stage ? `${deployment.stage} · ${deployment.target}` : deployment.target, status: deployment.status, tone: statusTone(deployment.status) });
		}
	}

	return entries.sort((a, b) => a.at.localeCompare(b.at));
}

export interface IPage<T> {
	readonly items: readonly T[];
	readonly page: number;
	readonly pages: number;
}

export function paginate<T>(items: readonly T[], page: number, size: number): IPage<T> {
	const pages = Math.max(1, Math.ceil(items.length / size));
	const current = Math.min(Math.max(0, page), pages - 1);

	return { items: items.slice(current * size, (current + 1) * size), page: current, pages };
}
