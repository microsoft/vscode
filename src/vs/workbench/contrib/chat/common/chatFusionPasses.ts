/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { formatElapsedTime } from './chatProgressFormatting.js';

/**
 * Copilot Fusion passes shown inline (`chat.experimental.fusionInlinePasses.enabled`): the wording, outcomes,
 * collapse rule and per-step AI credits, matching how the GitHub Copilot app presents a Fusion run.
 */

export type FusionPassStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

/** The runtime's kinds of pass. Unknown kinds read as a main pass. */
type FusionPassKind = 'primary' | 'judge' | 'repair' | 'draft' | 'critic' | 'revision' | 'follow_up';

function toKind(phaseKind: string | undefined): FusionPassKind {
	switch (phaseKind) {
		case 'judge':
		case 'repair':
		case 'draft':
		case 'critic':
		case 'revision':
		case 'follow_up':
			return phaseKind;
		default:
			return 'primary';
	}
}

/** The pass's name, for labels, tooltips and accessible names. */
export function getFusionPassLabel(phaseKind: string | undefined): string {
	switch (toKind(phaseKind)) {
		case 'primary': return localize('fusionPass.label.primary', "Main pass");
		case 'judge': return localize('fusionPass.label.judge', "Review pass");
		case 'repair': return localize('fusionPass.label.repair', "Fix pass");
		case 'draft': return localize('fusionPass.label.draft', "Draft pass");
		case 'critic': return localize('fusionPass.label.critic', "Critique pass");
		case 'revision': return localize('fusionPass.label.revision', "Revision pass");
		case 'follow_up': return localize('fusionPass.label.followUp', "Follow-up pass");
	}
}

/** The pass's step in the response details, such as "Answer" or "Review". */
export function getFusionPassStep(phaseKind: string | undefined): string {
	switch (toKind(phaseKind)) {
		case 'primary': return localize('fusionPass.step.primary', "Answer");
		case 'draft': return localize('fusionPass.step.draft', "Draft");
		case 'critic': return localize('fusionPass.step.critic', "Critique");
		case 'revision': return localize('fusionPass.step.revision', "Revision");
		case 'repair': return localize('fusionPass.step.repair', "Fix");
		case 'judge': return localize('fusionPass.step.judge', "Review");
		case 'follow_up': return localize('fusionPass.step.followUp', "Follow-up");
	}
}

/** The row's sentence: "Fusion is reviewing with {model}", "Fusion reviewed with {model}" or "Fusion was reviewing with {model}". */
export function getFusionPassSentence(phaseKind: string | undefined, status: FusionPassStatus, model: string): string {
	const kind = toKind(phaseKind);
	if (status === 'running') {
		switch (kind) {
			case 'primary': return localize('fusionPass.running.primary', "Fusion is responding with {0}", model);
			case 'judge': return localize('fusionPass.running.judge', "Fusion is reviewing with {0}", model);
			case 'repair': return localize('fusionPass.running.repair', "Fusion is applying fixes with {0}", model);
			case 'draft': return localize('fusionPass.running.draft', "Fusion is drafting with {0}", model);
			case 'critic': return localize('fusionPass.running.critic', "Fusion is reviewing the draft with {0}", model);
			case 'revision': return localize('fusionPass.running.revision', "Fusion is revising with {0}", model);
			case 'follow_up': return localize('fusionPass.running.followUp', "Fusion is continuing with {0}", model);
		}
	}
	if (status === 'succeeded') {
		switch (kind) {
			case 'primary': return localize('fusionPass.done.primary', "Fusion responded with {0}", model);
			case 'judge': return localize('fusionPass.done.judge', "Fusion reviewed with {0}", model);
			case 'repair': return localize('fusionPass.done.repair', "Fusion applied fixes with {0}", model);
			case 'draft': return localize('fusionPass.done.draft', "Fusion drafted with {0}", model);
			case 'critic': return localize('fusionPass.done.critic', "Fusion reviewed the draft with {0}", model);
			case 'revision': return localize('fusionPass.done.revision', "Fusion revised with {0}", model);
			case 'follow_up': return localize('fusionPass.done.followUp', "Fusion continued with {0}", model);
		}
	}
	switch (kind) {
		case 'primary': return localize('fusionPass.ended.primary', "Fusion was responding with {0}", model);
		case 'judge': return localize('fusionPass.ended.judge', "Fusion was reviewing with {0}", model);
		case 'repair': return localize('fusionPass.ended.repair', "Fusion was applying fixes with {0}", model);
		case 'draft': return localize('fusionPass.ended.draft', "Fusion was drafting with {0}", model);
		case 'critic': return localize('fusionPass.ended.critic', "Fusion was reviewing the draft with {0}", model);
		case 'revision': return localize('fusionPass.ended.revision', "Fusion was revising with {0}", model);
		case 'follow_up': return localize('fusionPass.ended.followUp', "Fusion was continuing with {0}", model);
	}
}

export interface IFusionPassOutcome {
	/** Text beside the sentence, such as "Approved", "Changes requested" or "Stopped". */
	readonly beside?: string;
	/** Text on its own line under the row, for a failure: "Failed: {reason}". */
	readonly line?: string;
}

/** Spells out a pass's outcome as text, so it never depends on the icon's color alone. */
export function getFusionPassOutcome(status: FusionPassStatus, verdict: 'approved' | 'changesRequested' | undefined, failureReason: string | undefined): IFusionPassOutcome {
	switch (status) {
		case 'cancelled':
			return { beside: localize('fusionPass.outcome.stopped', "Stopped") };
		case 'failed':
			return { line: failureReason ? localize('fusionPass.outcome.failedReason', "Failed: {0}", failureReason) : localize('fusionPass.outcome.failed', "Failed") };
		case 'succeeded':
			return verdict === 'approved' ? { beside: localize('fusionPass.outcome.approved', "Approved") }
				: verdict === 'changesRequested' ? { beside: localize('fusionPass.outcome.changesRequested', "Changes requested") }
					: {};
		default:
			return {};
	}
}

/** A pass's duration as the row shows it: "<1s" under a second, then "8s" or "1m 5s". */
export function formatFusionPassDuration(ms: number): string {
	return ms < 1000 ? localize('fusionPass.duration.underASecond', "<1s") : formatElapsedTime(ms);
}

export interface IFusionPassState {
	readonly id: string;
	readonly phaseKind?: string;
	readonly status: FusionPassStatus;
	/** Whether the pass has output to show under its row, its own or in the transcript after it. */
	readonly hasOutput: boolean;
	/** A `review` pass ran in an isolated conversation and adds nothing to the transcript. */
	readonly scope?: 'root' | 'review';
	/** The pass started or messaged another session or agent, so it is never closed on its own. */
	readonly handedOff?: boolean;
}

/**
 * The pass whose output became the answer: once the run ended, the last main-transcript pass that succeeded.
 * A review only judges another pass's output, so it never is.
 */
export function getFusionPassAnswerIndex(passes: readonly IFusionPassState[], runEnded: boolean): number | undefined {
	if (!runEnded) {
		return undefined;
	}
	for (let index = passes.length - 1; index >= 0; index--) {
		const pass = passes[index];
		if (pass.scope !== 'review' && pass.status === 'succeeded') {
			return index;
		}
	}
	return undefined;
}

/**
 * Whether the run has moved past a finished pass, so its row closes: the run ended, it committed another pass
 * as the answer, or, before a commit, a later pass in the main conversation is showing output. The running pass,
 * the answer and a pass that handed work to another session or agent stay open. A run that ended without an
 * answer, such as one stopped or failed during its only main pass, keeps its last main pass with output open.
 */
export function isFusionPassMovedPast(passes: readonly IFusionPassState[], index: number, runEnded: boolean): boolean {
	const pass = passes[index];
	if (!pass || pass.status === 'running' || !pass.hasOutput || pass.handedOff) {
		return false;
	}
	const answerIndex = getFusionPassAnswerIndex(passes, runEnded);
	if (answerIndex === index) {
		return false;
	}
	if (runEnded && answerIndex === undefined && pass.scope !== 'review' && !passes.slice(index + 1).some(later => later.hasOutput && later.scope !== 'review')) {
		return false;
	}
	if (runEnded || answerIndex !== undefined) {
		return true;
	}
	// A review judges the output before it, which may yet become the answer, so only a later pass in the main conversation moves the run on.
	return passes.slice(index + 1).some(later => later.hasOutput && later.scope !== 'review');
}

export interface IFusionPassCostInput {
	readonly phaseKind?: string;
	readonly status: FusionPassStatus;
	readonly model: string;
	readonly modelName: string;
	readonly credits?: number;
}

export interface IFusionPassCreditRow {
	/** "Answer", "Review", ... with " (failed)", " (stopped)" or " (running)" when the step did not finish. */
	readonly label: string;
	readonly model: string;
	readonly modelName: string;
	/** Credits rounded to one decimal so that the rows add up to the rounded total. */
	readonly credits: number;
	/** Cost outside any pass, such as routing, which is not a model's pass. */
	readonly isRouting?: boolean;
}

function getFusionPassStepLabel(pass: IFusionPassCostInput): string {
	const step = getFusionPassStep(pass.phaseKind);
	switch (pass.status) {
		case 'failed': return localize('fusionPass.step.failed', "{0} (failed)", step);
		case 'cancelled': return localize('fusionPass.step.stopped', "{0} (stopped)", step);
		case 'running': return localize('fusionPass.step.running', "{0} (running)", step);
		default: return step;
	}
}

/**
 * One row per step and model, in the order the work started, with the same step and model summed before formatting.
 * Cost the turn reported outside its passes gets its own row, so the rows add up to the total: when one finished
 * step reported no cost of its own, such as a step stopped before its usage arrived, that cost is its; otherwise it
 * is routing. The rows are rounded to one decimal by largest remainder, so the rounded rows add up to the rounded
 * total exactly. Shown only for two or more passes where at least one reported a cost.
 */
export function getFusionPassCreditRows(passes: readonly IFusionPassCostInput[], totalCredits: number | undefined): readonly IFusionPassCreditRow[] | undefined {
	if (passes.length < 2 || !passes.some(pass => pass.credits !== undefined)) {
		return undefined;
	}
	const rows: { label: string; model: string; modelName: string; credits: number; isRouting?: boolean }[] = [];
	const unreported: typeof rows = [];
	for (const pass of passes) {
		const label = getFusionPassStepLabel(pass);
		let row = rows.find(row => row.label === label && row.model === pass.model);
		if (row) {
			row.credits += pass.credits ?? 0;
		} else {
			row = { label, model: pass.model, modelName: pass.modelName, credits: pass.credits ?? 0 };
			rows.push(row);
		}
		if (pass.credits === undefined && pass.status !== 'running' && !unreported.includes(row)) {
			unreported.push(row);
		}
	}
	const passTotal = rows.reduce((sum, row) => sum + row.credits, 0);
	const total = totalCredits !== undefined && totalCredits >= passTotal ? totalCredits : passTotal;
	const outside = total - passTotal;
	if (outside > 0 && unreported.length === 1) {
		unreported[0].credits += outside;
	} else if (outside >= 0.05) {
		rows.push({ label: localize('fusionPass.step.routing', "Routing"), model: '', modelName: localize('fusionPass.routingModel', "Copilot Fusion"), credits: outside, isRouting: true });
	}
	// Largest remainder at one decimal: the rows' tenths add up to the total's tenths.
	const tenths = rows.map(row => row.credits * 10);
	const floors = tenths.map(value => Math.floor(value + 1e-9));
	let remaining = Math.round(total * 10) - floors.reduce((sum, value) => sum + value, 0);
	const order = tenths.map((value, index) => ({ index, remainder: value - floors[index] })).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
	for (const { index } of order) {
		if (remaining <= 0) {
			break;
		}
		floors[index]++;
		remaining--;
	}
	return rows.map((row, index) => ({ ...row, credits: floors[index] / 10 }));
}
