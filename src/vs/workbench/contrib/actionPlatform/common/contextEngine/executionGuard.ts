/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AgentEvent, commandOf } from '../actionPlatformAgents.js';

export type GuardAction = 'continue' | 'warn' | 'stop';

export type GuardStepKind = 'command' | 'file' | 'error';

export interface IGuardStep {
	readonly kind: GuardStepKind;
	readonly key: string;
	readonly outputTokens?: number;
}

export interface IGuardLimits {
	readonly warnRepeats: number;
	readonly stopRepeats: number;
	readonly maxStepOutputTokens: number;
	readonly tokenBudget: number;
	readonly warnRatio: number;
}

export interface IGuardDecision {
	readonly action: GuardAction;
	readonly reason: string;
}

export const DEFAULT_GUARD_LIMITS: IGuardLimits = { warnRepeats: 3, stopRepeats: 5, maxStepOutputTokens: 20000, tokenBudget: 500000, warnRatio: 0.8 };

function trailingRepeats(steps: readonly IGuardStep[]): number {
	const last = steps[steps.length - 1];
	let count = 0;

	for (let i = steps.length - 1; i >= 0; i--) {
		if (steps[i].kind !== last.kind || steps[i].key !== last.key) {
			break;
		}

		count++;
	}

	return count;
}

/**
 * Decides whether an agent run should continue, from its recent steps and the tokens used so far.
 */
export function evaluateGuard(steps: readonly IGuardStep[], usedTokens: number, limits: IGuardLimits = DEFAULT_GUARD_LIMITS): IGuardDecision {
	if (usedTokens >= limits.tokenBudget) {
		return { action: 'stop', reason: `budget: ${usedTokens} of ${limits.tokenBudget} tokens used` };
	}

	if (!steps.length) {
		return usedTokens >= limits.tokenBudget * limits.warnRatio
			? { action: 'warn', reason: `budget: ${usedTokens} of ${limits.tokenBudget} tokens used` }
			: { action: 'continue', reason: '' };
	}

	const last = steps[steps.length - 1];
	const repeats = trailingRepeats(steps);

	if (repeats >= limits.stopRepeats) {
		return { action: 'stop', reason: `loop: ${last.kind} "${last.key}" repeated ${repeats} times` };
	}

	if ((last.outputTokens ?? 0) > limits.maxStepOutputTokens) {
		return { action: 'warn', reason: `output: ${last.outputTokens} tokens in one step` };
	}

	if (repeats >= limits.warnRepeats) {
		return { action: 'warn', reason: `loop: ${last.kind} "${last.key}" repeated ${repeats} times` };
	}

	if (usedTokens >= limits.tokenBudget * limits.warnRatio) {
		return { action: 'warn', reason: `budget: ${usedTokens} of ${limits.tokenBudget} tokens used` };
	}

	return { action: 'continue', reason: '' };
}

const MAX_GUARD_STEPS = 50;

function fileOf(input: Readonly<Record<string, unknown>>): string {
	const value = input.file_path ?? input.path ?? input.filePath;

	return typeof value === 'string' ? value : '';
}

/**
 * Maps an agent event to the step the execution guard tracks, if any.
 */
export function guardStepOf(event: AgentEvent): IGuardStep | undefined {
	if (event.kind === 'toolCall') {
		const command = commandOf(event.call.input);

		if (command) {
			return { kind: 'command', key: command };
		}

		const file = fileOf(event.call.input);

		return file ? { kind: 'file', key: `${event.call.name} ${file}` } : undefined;
	}

	if (event.kind === 'toolResult' && event.isError) {
		return { kind: 'error', key: event.output.trim().split('\n')[0].slice(0, 200) };
	}

	if (event.kind === 'error') {
		return { kind: 'error', key: event.message.trim().split('\n')[0].slice(0, 200) };
	}

	return undefined;
}

/**
 * Adds an agent event to the steps of one run and decides whether the run continues, warns or stops.
 */
export function guardEvent(steps: readonly IGuardStep[], event: AgentEvent, limits: IGuardLimits = DEFAULT_GUARD_LIMITS): { readonly steps: readonly IGuardStep[]; readonly decision: IGuardDecision } {
	const step = guardStepOf(event);

	if (!step) {
		return { steps, decision: { action: 'continue', reason: '' } };
	}

	const next = [...steps, step].slice(-MAX_GUARD_STEPS);

	return { steps: next, decision: evaluateGuard(next, 0, limits) };
}
