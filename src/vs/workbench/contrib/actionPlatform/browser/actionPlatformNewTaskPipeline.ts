/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { PIPELINE_ASK_STAGES, PIPELINE_PRESETS, validAskStages } from '../common/actionPlatformNewTaskPipeline.js';
import { LaneStage, PipelinePreset } from '../common/actionPlatformTasks.js';

export interface IPipelineSelection {
	preset: PipelinePreset;
	ask: Set<LaneStage>;
}

function presetTitle(preset: PipelinePreset): string {
	switch (preset) {
		case 'full': return localize('actionPlatform.newTask.pipeline.full', "Full delivery to production");
		case 'testRelease': return localize('actionPlatform.newTask.pipeline.testRelease', "Test release on dev");
		case 'pullRequest': return localize('actionPlatform.newTask.pipeline.pullRequest', "Pull request only");
		case 'agentOnly': return localize('actionPlatform.newTask.pipeline.agentOnly', "Agent only");
	}
}

function presetDescription(preset: PipelinePreset): string {
	switch (preset) {
		case 'full': return localize('actionPlatform.newTask.pipeline.fullDescription', "Runs every stage and ships the release to production.");
		case 'testRelease': return localize('actionPlatform.newTask.pipeline.testReleaseDescription', "Ships a release to dev and stops before the merge.");
		case 'pullRequest': return localize('actionPlatform.newTask.pipeline.pullRequestDescription', "Opens the pull request and stops before the review.");
		case 'agentOnly': return localize('actionPlatform.newTask.pipeline.agentOnlyDescription', "Runs the agent and its checks, nothing is committed.");
	}
}

function presetChain(preset: PipelinePreset): string {
	switch (preset) {
		case 'full': return localize('actionPlatform.newTask.pipeline.fullChain', "Agent, Commit, Pull Request, Merge, Release, Deploy");
		case 'testRelease': return localize('actionPlatform.newTask.pipeline.testReleaseChain', "Agent, Commit, Pull Request, Release Dev, Deploy Dev");
		case 'pullRequest': return localize('actionPlatform.newTask.pipeline.pullRequestChain', "Agent, Commit, Pull Request, CI");
		case 'agentOnly': return localize('actionPlatform.newTask.pipeline.agentOnlyChain', "Agent, Tests, Quality");
	}
}

function askLabel(stage: LaneStage): string {
	switch (stage) {
		case LaneStage.Commit: return localize('actionPlatform.newTask.pipeline.askCommit', "Commit");
		case LaneStage.PullRequest: return localize('actionPlatform.newTask.pipeline.askPullRequest', "Pull Request");
		case LaneStage.Merge: return localize('actionPlatform.newTask.pipeline.askMerge', "Merge");
		case LaneStage.ReleaseDev: return localize('actionPlatform.newTask.pipeline.askReleaseDev', "Release Dev");
		case LaneStage.ReleaseProd: return localize('actionPlatform.newTask.pipeline.askReleaseProd', "Release Prod");
		default: return stage;
	}
}

/**
 * Pipeline section of the New Task page: preset cards and the stages to approve before they run.
 */
export class NewTaskPipelineSelector extends Disposable {

	readonly element: HTMLElement;

	private readonly cards = new Map<PipelinePreset, HTMLButtonElement>();
	private readonly askHost: HTMLElement;
	private readonly askStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(parent: HTMLElement, private readonly selection: IPipelineSelection) {
		super();

		this.element = append(parent, $('.ap-nt-pipeline'));

		const label = append(this.element, $('.ap-nt-label'));
		const grid = append(this.element, $('.ap-nt-pipeline-grid'));

		label.id = 'ap-nt-pipeline-label';
		label.textContent = localize('actionPlatform.newTask.pipeline', "Pipeline");
		grid.setAttribute('role', 'group');
		grid.setAttribute('aria-labelledby', label.id);

		for (const preset of PIPELINE_PRESETS) {
			const card = append(grid, $<HTMLButtonElement>('button.ap-nt-pipeline-card'));

			card.type = 'button';
			append(card, $('span.ap-nt-pipeline-title')).textContent = presetTitle(preset);
			append(card, $('span.ap-nt-pipeline-description')).textContent = presetDescription(preset);
			append(card, $('span.ap-nt-pipeline-chain')).textContent = presetChain(preset);
			this.cards.set(preset, card);
			this._register(addDisposableListener(card, EventType.CLICK, () => this.choose(preset)));
		}

		this.askHost = append(this.element, $('.ap-nt-pipeline-ask'));
		this.update();
	}

	private choose(preset: PipelinePreset): void {
		this.selection.preset = preset;

		for (const stage of [...this.selection.ask]) {
			if (!validAskStages(preset).includes(stage)) {
				this.selection.ask.delete(stage);
			}
		}

		this.update();
	}

	private update(): void {
		for (const [preset, card] of this.cards) {
			const selected = preset === this.selection.preset;

			card.classList.toggle('selected', selected);
			card.setAttribute('aria-pressed', String(selected));
		}

		this.renderAsk();
	}

	private renderAsk(): void {
		const store = new DisposableStore();
		const valid = validAskStages(this.selection.preset);

		clearNode(this.askHost);

		const label = append(this.askHost, $('span.ap-nt-pipeline-ask-label'));

		this.askStore.value = store;
		label.textContent = localize('actionPlatform.newTask.pipeline.askBefore', "Ask before");

		for (const stage of PIPELINE_ASK_STAGES) {
			const item = append(this.askHost, $('label.ap-nt-check'));
			const input = append(item, $<HTMLInputElement>('input'));
			const enabled = valid.includes(stage);

			input.type = 'checkbox';
			input.disabled = !enabled;
			input.checked = enabled && this.selection.ask.has(stage);
			input.setAttribute('aria-checked', String(input.checked));
			item.classList.toggle('disabled', !enabled);
			append(item, $('span')).textContent = askLabel(stage);
			store.add(addDisposableListener(input, EventType.CHANGE, () => {
				if (input.checked) {
					this.selection.ask.add(stage);
				} else {
					this.selection.ask.delete(stage);
				}

				input.setAttribute('aria-checked', String(input.checked));
			}));
		}
	}
}
