/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { localize } from '../../../../nls.js';
import {
	formatDuration,
	IActionPlatformLogPage,
	IActionPlatformMarkdown,
	IActionPlatformRunDetail,
	IActionPlatformTests,
	ILogState,
	lineCount,
	mergeLogChunk,
	paginate,
	RunAction,
	RunActionBlock,
	runActionBlock,
	statusTone,
} from '../common/actionPlatformApp.js';
import { CiState, ciStateOf, IActionPlatformPipelineRun, IActionPlatformPipelines } from '../common/actionPlatformPipelines.js';
import { AppTab, AppUi, badge, ILoadable, IPollResult, renderLoadState, sectionLabel, when } from './actionPlatformAppParts.js';

export function runStatusLabel(status: string): string {
	switch (ciStateOf({ job: '', number: 0, status })) {
		case CiState.Success: return localize('actionPlatform.app.passed', "Passed");
		case CiState.Failure: return localize('actionPlatform.app.failed', "Failed");
		case CiState.Running: return localize('actionPlatform.app.running', "Running");
		case CiState.Cancelled: return localize('actionPlatform.app.cancelled', "Cancelled");
		default: return status;
	}
}

function runKey(run: IActionPlatformPipelineRun): string {
	return `${run.job}#${run.number}`;
}

function branchRef(branch: string | null | undefined): string | undefined {
	return branch?.replace(/^refs\/heads\//, '').replace(/^origin\//, '') || undefined;
}

const RUNS_PER_PAGE = 12;

export class AppPipelinesTab extends AppTab {

	readonly id = 'pipelines';

	private runs: ILoadable<IActionPlatformPipelines> = { loading: false };
	private selected: string | undefined;
	private page = 0;
	private detail: ILoadable<IActionPlatformRunDetail> = { loading: false };
	private tests: ILoadable<IActionPlatformTests> = { loading: false };
	private log: ILogState | undefined;
	private logError: string | undefined;
	private logLoading = false;
	private follow = true;
	private logScroll = 0;
	private confirm: RunAction | undefined;
	private busy = false;
	private copied = false;
	private prompt: string | undefined;

	label(): string {
		return localize('actionPlatform.app.tabPipelines', "Pipelines");
	}

	private get current(): IActionPlatformPipelineRun | undefined {
		return this.runs.data?.runs.find(run => runKey(run) === this.selected);
	}

	async refresh(): Promise<IPollResult> {
		const result = await this.load(() => this.host.request<IActionPlatformPipelines>('ci/runs?limit=100'), this.runs, next => this.runs = next);
		const runs = this.runs.data?.runs ?? [];

		if (!this.current && runs.length) {
			this.select(runs[0], false);
		}

		const run = this.current;
		let changed = result.changed;
		let failed = result.failed;

		if (run) {
			const details = await this.loadRun(run);

			changed = changed || details.changed;
			failed = failed || details.failed;
		}

		const running = runs.some(r => ciStateOf(r) === CiState.Running);

		return { running, changed, failed };
	}

	private select(run: IActionPlatformPipelineRun, load: boolean): void {
		if (this.selected === runKey(run)) {
			return;
		}

		this.selected = runKey(run);
		this.detail = { loading: false };
		this.tests = { loading: false };
		this.log = undefined;
		this.logError = undefined;
		this.follow = true;
		this.logScroll = 0;
		this.confirm = undefined;
		this.prompt = undefined;
		this.copied = false;

		if (load) {
			this.host.render();
			this.loadRun(run);
		}
	}

	private runPath(run: IActionPlatformPipelineRun, suffix: string, query = ''): string {
		return `ci/runs/${run.number}${suffix}?job=${encodeURIComponent(run.job)}${query}`;
	}

	private async loadRun(run: IActionPlatformPipelineRun): Promise<IPollResult> {
		const key = runKey(run);
		const running = ciStateOf(run) === CiState.Running;
		const detail = await this.load(() => this.host.request<IActionPlatformRunDetail>(this.runPath(run, '')), this.detail, next => {
			if (this.selected === key) {
				this.detail = next;
			}
		});
		let testsResult: IPollResult | undefined;

		if (this.tests.data === undefined || running) {
			testsResult = await this.load(() => this.host.request<IActionPlatformTests>(this.runPath(run, '/tests')), this.tests, next => {
				if (this.selected === key) {
					this.tests = next;
				}
			});
		}

		const logChanged = !this.log || running || this.log.more ? await this.loadLog(run) : false;

		return { running, changed: detail.changed || !!testsResult?.changed || logChanged, failed: detail.failed };
	}

	private async loadLog(run: IActionPlatformPipelineRun): Promise<boolean> {
		const key = runKey(run);

		if (this.logLoading) {
			return false;
		}

		this.logLoading = true;

		try {
			const start = this.log?.next ?? 0;
			const chunk = await this.host.request<IActionPlatformLogPage>(this.runPath(run, '/log', `&start=${start}`));

			if (this.cancelled || this.selected !== key) {
				return false;
			}

			const before = this.log?.text;

			this.log = mergeLogChunk(this.log, { ...chunk, start: chunk.start ?? start });
			this.logError = undefined;

			return before !== this.log.text;
		} catch (err) {
			if (this.selected === key) {
				this.logError = toErrorMessage(err);
			}

			return true;
		} finally {
			this.logLoading = false;
			this.host.render();
		}
	}

	render(container: HTMLElement, ui: AppUi): void {
		const split = append(container, $('.ap-app-split'));
		const card = append(split, $('.ap-app-card'));

		sectionLabel(append(card, $('.ap-app-card-head')), localize('actionPlatform.app.pipelineRuns', "Pipeline runs"));

		if (!renderLoadState(card, this.runs, ui, 'runs:retry', () => this.refresh())) {
			return;
		}

		if (this.runs.error) {
			append(card, $('.ap-app-inline-error')).textContent = this.runs.error;
		}

		const runs = this.runs.data?.runs ?? [];

		if (!runs.length) {
			append(card, $('.ap-app-state')).textContent = localize('actionPlatform.app.noRuns', "No pipeline runs yet.");

			return;
		}

		const view = paginate(runs, this.page, RUNS_PER_PAGE);

		this.page = view.page;

		for (const run of view.items) {
			const key = runKey(run);
			const selected = key === this.selected;
			const item = ui.button(card, `.ap-app-item${selected ? '.selected' : ''}`, `run:${key}`, '', () => this.select(run, true));
			const title = append(item, $('span.ap-app-item-title'));

			item.setAttribute('aria-pressed', String(selected));
			item.setAttribute('aria-label', localize('actionPlatform.app.selectRun', "Select run {0}", run.number));
			append(title, $('span.ap-app-mono')).textContent = `#${run.number}`;
			badge(title, statusTone(run.status), runStatusLabel(run.status));
			append(title, $('span.ap-app-item-name')).textContent = run.name ?? run.job;
			append(item, $('span.ap-app-item-meta')).textContent = [run.branch, run.sha?.slice(0, 7), when(run.started_at), formatDuration(run.duration_ms)].filter(Boolean).join(' · ');
		}

		ui.pager(card, 'runs', view.page, view.pages, page => {
			this.page = page;
			this.host.render();
		});

		const run = this.current;

		if (run) {
			this.renderDetail(split, run, ui);
		}
	}

	private renderDetail(container: HTMLElement, run: IActionPlatformPipelineRun, ui: AppUi): void {
		const card = append(container, $('.ap-app-card.wide.ap-app-pad.ap-app-stack'));
		const head = append(card, $('.ap-app-row'));
		const failed = ciStateOf(run) === CiState.Failure;

		append(head, $('span.ap-app-strong.ap-app-mono')).textContent = localize('actionPlatform.app.runTitle', "Run #{0}", run.number);
		badge(head, statusTone(run.status), runStatusLabel(run.status));
		append(head, $('span.ap-app-mono.ap-app-muted.ap-app-small')).textContent = `${run.branch ?? '—'} @ ${run.sha?.slice(0, 7) ?? '—'}`;

		const stagesBox = append(card, $('div'));

		sectionLabel(stagesBox, localize('actionPlatform.app.stages', "Stages"));

		const stages = this.detail.data?.stages?.filter(stage => !stage.parent_id) ?? [];
		const pills = append(stagesBox, $('.ap-app-pills'));

		if (this.detail.error && !this.detail.data) {
			append(pills, $('span.ap-app-faint.ap-app-small')).textContent = this.detail.error;
		} else if (!this.detail.data) {
			append(pills, $('span.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.loading', "Loading…");
		} else if (!stages.length) {
			append(pills, $('span.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.noStages', "This pipeline reports no stages.");
		}

		for (const stage of stages) {
			const pill = badge(pills, statusTone(stage.status), stage.name);

			pill.title = `${stage.status} · ${formatDuration(stage.duration_ms)}`;
		}

		const failures = this.tests.data?.report?.failures ?? [];

		if (failures.length) {
			const tests = append(card, $('div'));

			sectionLabel(tests, localize('actionPlatform.app.failingTests', "Failing tests"));

			for (const failure of failures) {
				const line = append(tests, $('.ap-app-line'));

				append(line, $('span.ap-app-bad.ap-app-small')).textContent = localize('actionPlatform.app.fail', "FAIL");

				const name = append(line, $('span.ap-app-grow.ap-app-mono.ap-app-small'));

				name.textContent = failure.class_name ? `${failure.class_name} > ${failure.name}` : failure.name;
				name.title = failure.message ?? '';
			}
		}

		this.renderLog(card, run, ui);
		this.renderActions(card, run, failed, ui);
	}

	private renderLog(container: HTMLElement, run: IActionPlatformPipelineRun, ui: AppUi): void {
		const box = append(container, $('div'));
		const head = append(box, $('.ap-app-row'));
		const text = this.log?.text ?? '';

		sectionLabel(head, localize('actionPlatform.app.log', "Log"));
		append(head, $('span.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.lines', "{0} lines", lineCount(text));

		const more = ui.button(head, '.ap-app-btn.ap-app-btn-small.ap-app-end', 'log:more', localize('actionPlatform.app.loadMore', "Load more"), () => this.loadLog(run));

		ui.block(more, this.log && !this.log.more ? localize('actionPlatform.app.allLoaded', "All output loaded") : this.logLoading ? localize('actionPlatform.app.loading', "Loading…") : undefined);

		const scroller = append(box, $('.ap-app-log'));
		const pre = append(scroller, $('pre.ap-app-mono'));

		pre.tabIndex = 0;
		pre.setAttribute('aria-label', localize('actionPlatform.app.logLabel', "Run log output"));
		pre.textContent = this.logError && !text ? this.logUnavailable(run) : text || (this.log ? localize('actionPlatform.app.noLog', "No output yet.") : localize('actionPlatform.app.loading', "Loading…"));
		scroller.scrollTop = this.follow ? scroller.scrollHeight : this.logScroll;
		ui.listen(scroller, 'scroll', () => {
			this.logScroll = scroller.scrollTop;
			this.follow = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
		});
	}

	private logUnavailable(run: IActionPlatformPipelineRun): string {
		return ciStateOf(run) === CiState.Running
			? localize('actionPlatform.app.logPending', "The run is still starting: no log yet. It refreshes on its own.")
			: localize('actionPlatform.app.logGone', "No log available. The platform may no longer have it.");
	}

	private fixDescription(run: IActionPlatformPipelineRun): string {
		const failures = (this.tests.data?.report?.failures ?? []).slice(0, 10).map(failure => failure.class_name ? `${failure.class_name} > ${failure.name}` : failure.name);
		const lines = [localize('actionPlatform.app.fixRun', "Fix the failing CI run {0} #{1} on {2}.", run.name || run.job, run.number, branchRef(run.branch) ?? '-')];

		if (failures.length) {
			lines.push(localize('actionPlatform.app.fixTests', "Failing tests: {0}.", failures.join(', ')));
		}

		return lines.join('\n');
	}

	private renderActions(container: HTMLElement, run: IActionPlatformPipelineRun, failed: boolean, ui: AppUi): void {
		const bar = append(container, $('.ap-app-row'));
		const actions: [RunAction, string][] = [
			[RunAction.Rerun, localize('actionPlatform.app.rerun', "Rerun")],
			[RunAction.Retry, localize('actionPlatform.app.retry2', "Retry")],
			[RunAction.Cancel, localize('actionPlatform.app.cancelRun', "Cancel")],
		];

		for (const [action, label] of actions) {
			const button = ui.button(bar, '.ap-app-btn', `run:${action}`, label, () => {
				this.confirm = action;
				this.host.render();
			});

			ui.block(button, this.busy ? localize('actionPlatform.app.working', "Working…") : this.blockReason(action, run));
		}

		append(bar, $('span.ap-app-divider'));

		const noPrompt = failed ? undefined : localize('actionPlatform.app.onlyFailedPrompt', "Only failed runs have a fix prompt");
		const copy = ui.button(bar, `.ap-app-btn.primary${this.copied ? '.copied' : ''}`, 'run:copyPrompt', this.copied ? localize('actionPlatform.app.copied', "Copied") : localize('actionPlatform.app.copyFixPrompt', "Copy fix prompt"), () => this.copyPrompt(run));

		copy.setAttribute('aria-live', 'polite');
		ui.block(copy, noPrompt);

		const open = ui.button(bar, '.ap-app-btn', 'run:openPrompt', localize('actionPlatform.app.openPrompt', "Open prompt in editor"), () => this.openPrompt(run));

		ui.block(open, noPrompt);

		if (failed) {
			ui.button(bar, '.ap-app-btn', 'run:fixWithAgent', localize('actionPlatform.app.fixWithAgent', "Fix with Agent"), () => this.host.newTask(this.fixDescription(run)));
		}

		if (this.confirm) {
			this.renderConfirm(container, run, this.confirm, ui);
		}

		if (this.prompt && failed) {
			const preview = append(container, $('div'));

			sectionLabel(preview, localize('actionPlatform.app.promptPreview', "Prompt preview (read-only markdown)"));

			const pre = append(preview, $('pre.ap-app-preview.ap-app-mono'));

			pre.tabIndex = 0;
			pre.setAttribute('aria-label', localize('actionPlatform.app.promptPreviewLabel', "Fix prompt preview"));
			pre.textContent = this.prompt;
		}
	}

	private blockReason(action: RunAction, run: IActionPlatformPipelineRun): string | undefined {
		switch (runActionBlock(action, run.status, this.host.access().write)) {
			case RunActionBlock.Scope: return localize('actionPlatform.app.needsWrite', "Needs write scope");
			case RunActionBlock.Running: return localize('actionPlatform.app.runningNoRerun', "A running run cannot be rerun");
			case RunActionBlock.NotFailed: return localize('actionPlatform.app.onlyFailedRetry', "Only failed runs can be retried");
			case RunActionBlock.NotRunning: return localize('actionPlatform.app.onlyRunningCancel', "Only running runs can be cancelled");
		}

		return action === RunAction.Rerun && !branchRef(run.branch) ? localize('actionPlatform.app.noBranch', "This run has no branch to rerun") : undefined;
	}

	private renderConfirm(container: HTMLElement, run: IActionPlatformPipelineRun, action: RunAction, ui: AppUi): void {
		const panel = append(container, $('.ap-app-confirm'));
		const texts: Record<RunAction, [string, string]> = {
			[RunAction.Rerun]: [localize('actionPlatform.app.rerunTitle', "Rerun #{0}?", run.number), localize('actionPlatform.app.rerunText', "A new run starts on {0}.", branchRef(run.branch) ?? '—')],
			[RunAction.Retry]: [localize('actionPlatform.app.retryTitle', "Retry #{0}?", run.number), localize('actionPlatform.app.retryText', "The run starts again with the same parameters.")],
			[RunAction.Cancel]: [localize('actionPlatform.app.cancelTitle', "Cancel #{0}?", run.number), localize('actionPlatform.app.cancelText', "Stages in progress stop and cannot be resumed.")],
		};
		const [title, text] = texts[action];

		panel.setAttribute('role', 'alertdialog');
		panel.setAttribute('aria-label', localize('actionPlatform.app.confirmRun', "Confirm run action"));
		append(panel, $('.ap-app-confirm-title')).textContent = title;
		append(panel, $('.ap-app-muted.ap-app-small')).textContent = text;

		const buttons = append(panel, $('.ap-app-row'));
		const go = ui.button(buttons, '.ap-app-btn.primary', 'confirm:go', localize('actionPlatform.app.confirm', "Confirm"), () => this.runAction(run, action));

		ui.block(go, this.busy ? localize('actionPlatform.app.working', "Working…") : this.blockReason(action, run));
		ui.button(buttons, '.ap-app-btn', 'confirm:no', localize('actionPlatform.app.cancel', "Cancel"), () => {
			this.confirm = undefined;
			this.host.render();
		});
	}

	private async runAction(run: IActionPlatformPipelineRun, action: RunAction): Promise<void> {
		if (this.busy || this.blockReason(action, run)) {
			return;
		}

		this.busy = true;
		this.host.render();

		await this.act(async () => {
			if (action === RunAction.Rerun) {
				await this.host.request('ci/run', { method: 'POST', body: { ref: branchRef(run.branch) } });
				this.host.toast(localize('actionPlatform.app.rerunStarted', "Started a new run on {0}.", branchRef(run.branch) ?? ''));
			} else {
				await this.host.request(this.runPath(run, `/${action}`), { method: 'POST' });
				this.host.toast(action === RunAction.Retry
					? localize('actionPlatform.app.retryStarted', "Retrying run #{0}.", run.number)
					: localize('actionPlatform.app.cancelStarted', "Cancelling run #{0}.", run.number));
			}
		});

		this.busy = false;
		this.confirm = undefined;
		this.host.render();
		await this.refresh();
	}

	private async fetchPrompt(run: IActionPlatformPipelineRun): Promise<string> {
		const view = await this.host.request<IActionPlatformMarkdown>(this.runPath(run, '/prompt'));

		return view.markdown;
	}

	private async copyPrompt(run: IActionPlatformPipelineRun): Promise<void> {
		await this.act(async () => {
			this.prompt = await this.fetchPrompt(run);
			await this.host.copy(this.prompt);
			this.copied = true;
			this.host.render();
			disposableTimeout(() => {
				this.copied = false;
				this.host.render();
			}, 1800, this._store);
		});
	}

	private async openPrompt(run: IActionPlatformPipelineRun): Promise<void> {
		await this.act(async () => {
			const markdown = await this.fetchPrompt(run);

			await this.host.openDocument(`${this.host.app.app.name}/runs/${run.job || 'run'}-${run.number}-fix.md`, markdown, 'markdown');
		});
	}
}
