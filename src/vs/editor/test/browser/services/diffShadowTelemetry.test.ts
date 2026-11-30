/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ITelemetryService, TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { DiffShadowSampler, DiffShadowTelemetry, IDiffShadowSamplingOptions } from '../../../browser/services/diffShadowTelemetry.js';
import { IDiffShadowMeasurement } from '../../../common/services/diffShadow.js';

suite('DiffShadowTelemetry', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const options: IDiffShadowSamplingOptions = { sampleRate: { dirtyDiff: 0.5, minimalEdits: 0.1 }, maxRunsPerSession: 2, minIntervalMs: 1000 };

	function createSampler(randomValues: number[], times: number[]) {
		return new DiffShadowSampler(options, () => randomValues.shift()!, () => times.shift()!);
	}

	test('samples by caller rate and respects the minimum interval', () => {
		const sampler = createSampler([0.05, 0.2, 0.05, 0.05, 0.4], [0, 500, 1000, 1500]);
		assert.deepStrictEqual([
			sampler.tryStart('minimalEdits'), // sampled
			sampler.tryStart('minimalEdits'), // above the rate
			sampler.tryStart('minimalEdits'), // too soon after the last start
			sampler.tryStart('minimalEdits'), // sampled
			sampler.tryStart('dirtyDiff'), // too soon after the last start
		], [0, undefined, undefined, 1, undefined]);
	});

	test('caps reported runs per caller and session', () => {
		const sampler = createSampler([0, 0, 0], [0, 10_000, 20_000]);
		sampler.recordReported('minimalEdits');
		sampler.recordReported('minimalEdits');
		assert.deepStrictEqual([
			sampler.tryStart('minimalEdits'), // capped, does not consume a random number or time
			sampler.tryStart('dirtyDiff'),
		], [undefined, 0]);
	});

	test('logs one event per measurement and counts it towards the cap', async () => {
		const events: { eventName: string; data: unknown }[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override readonly telemetryLevel = TelemetryLevel.USAGE;
			override publicLog2(eventName?: string, data?: unknown): void {
				events.push({ eventName: eventName!, data });
			}
		};
		const sampler = createSampler([0, 0], [0, 10_000]);
		const telemetry = new DiffShadowTelemetry(telemetryService, sampler);
		const measurement: IDiffShadowMeasurement = {
			caller: 'dirtyDiff', currentMs: 1.23456, candidateMs: 0.5, originalLength: 100, modifiedLength: 110, diffCount: 1,
			currentChanges: 2, candidateChanges: 3, changedCharsCurrent: 40, changedCharsCandidate: 42,
			candidateTimedOut: false, candidateError: false, wasm: true,
		};

		await telemetry.report(Promise.resolve(measurement));
		await telemetry.report(Promise.resolve(undefined));
		await telemetry.report(Promise.reject(new Error('worker stopped')));
		await telemetry.report(Promise.resolve(measurement));

		assert.deepStrictEqual({ events, next: telemetry.tryStart('dirtyDiff') }, {
			events: [
				{ eventName: 'editorWorker.diffShadow', data: { ...measurement, currentMs: 1.23 } },
				{ eventName: 'editorWorker.diffShadow', data: { ...measurement, currentMs: 1.23 } },
			],
			next: undefined,
		});
	});

	test('does not sample when usage telemetry is disabled', () => {
		const telemetry = new DiffShadowTelemetry(new NullTelemetryServiceShape(), createSampler([0], [0]));
		assert.deepStrictEqual(telemetry.tryStart('dirtyDiff'), undefined);
	});
});
