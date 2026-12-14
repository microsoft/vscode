/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IActionPlatformPipelineRun {
	readonly job: string;
	readonly number: number;
	readonly status: string;
	readonly name?: string | null;
	readonly url?: string | null;
	readonly branch?: string | null;
	readonly sha?: string | null;
	readonly trigger?: string | null;
	readonly started_at?: string | null;
	readonly duration_ms?: number | null;
}

export interface IActionPlatformPipelines {
	readonly kind: string;
	readonly runs: readonly IActionPlatformPipelineRun[];
	readonly errors?: readonly { readonly job: string; readonly error: string }[];
}

export interface IActionPlatformPullRequest {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly head: string;
	readonly base: string;
	readonly state: string;
	readonly draft: boolean;
}

export interface IActionPlatformPullRequestPage {
	readonly items: readonly IActionPlatformPullRequest[];
}

export interface IActionPlatformLogChunk {
	readonly text: string;
	readonly truncated?: boolean;
}

export const enum CiState {
	None = 'none',
	Running = 'running',
	Success = 'success',
	Failure = 'failure',
	Cancelled = 'cancelled',
	Unknown = 'unknown',
}

const RUNNING = new Set(['running', 'queued', 'pending', 'in_progress', 'waiting', 'building', 'started']);
const SUCCESS = new Set(['success', 'succeeded', 'passed', 'ok', 'completed', 'green']);
const FAILURE = new Set(['failure', 'failed', 'error', 'unstable', 'timed_out', 'red']);
const CANCELLED = new Set(['aborted', 'cancelled', 'canceled', 'skipped', 'not_built']);

export function ciStateOf(run: IActionPlatformPipelineRun | undefined): CiState {
	if (!run) {
		return CiState.None;
	}

	const status = run.status.toLowerCase();

	if (RUNNING.has(status)) {
		return CiState.Running;
	}

	if (SUCCESS.has(status)) {
		return CiState.Success;
	}

	if (FAILURE.has(status)) {
		return CiState.Failure;
	}

	return CANCELLED.has(status) ? CiState.Cancelled : CiState.Unknown;
}

export function latestRunFor(runs: readonly IActionPlatformPipelineRun[], branch: string | undefined): IActionPlatformPipelineRun | undefined {
	const sorted = [...runs].sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? '') || b.number - a.number);

	if (!branch) {
		return sorted[0];
	}

	return sorted.find(run => run.branch === branch || run.branch === `refs/heads/${branch}` || run.branch === `origin/${branch}`);
}

export function openPullRequestFor(items: readonly IActionPlatformPullRequest[], branch: string | undefined): IActionPlatformPullRequest | undefined {
	if (!branch) {
		return undefined;
	}

	return items.find(pr => pr.head === branch && pr.state.toLowerCase() === 'open');
}

export interface IBackoff {
	readonly min: number;
	readonly max: number;
}

export function nextPollDelay(current: number, state: { readonly running: boolean; readonly changed: boolean; readonly failed: boolean }, backoff: IBackoff): number {
	if (state.running || state.changed) {
		return backoff.min;
	}

	const factor = state.failed ? 4 : 2;

	return Math.min(backoff.max, Math.max(backoff.min, current * factor));
}
