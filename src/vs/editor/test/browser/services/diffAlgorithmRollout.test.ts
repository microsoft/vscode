/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../base/test/common/mock.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ITelemetryService, TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { DiffAlgorithmRollout, DiffTimingSampler, IDiffTimingSamplingOptions } from '../../../browser/services/diffAlgorithmRollout.js';
import { IDiffTiming } from '../../../common/services/diffTiming.js';
import { ITextResourceConfigurationService } from '../../../common/services/textResourceConfiguration.js';

suite('DiffAlgorithmRollout', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const options: IDiffTimingSamplingOptions = { sampleRate: { dirtyDiff: 0.5, minimalEdits: 0.1 }, maxPerSession: 2, minIntervalMs: 1000 };
	const resource = URI.parse('file:///a.ts');

	function createSampler(randomValues: number[], times: number[]) {
		return new DiffTimingSampler(options, () => randomValues.shift()!, () => times.shift()!);
	}

	class TelemetryService extends mock<ITelemetryService>() {
		readonly triggers: unknown[] = [];
		readonly events: { eventName: string; data: unknown }[] = [];
		constructor(override readonly telemetryLevel: TelemetryLevel) { super(); }
		override publicLog2(eventName?: string, data?: object): void {
			if (eventName === 'experimentTrigger') {
				this.triggers.push(Object.entries(data ?? {}).find(([key]) => key === 'treatmentName')?.[1]);
			} else {
				this.events.push({ eventName: eventName!, data });
			}
		}
	}

	function configuration(values: Record<string, boolean>): ITextResourceConfigurationService {
		return new class extends mock<ITextResourceConfigurationService>() {
			override getValue<T>(_resource: URI | undefined, section?: unknown): T {
				return values[section as string] as T;
			}
		};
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

	test('caps measured calls per caller and session', () => {
		const sampler = createSampler([0, 0, 0, 0], [0, 10_000, 20_000, 30_000]);
		assert.deepStrictEqual([
			sampler.tryStart('minimalEdits'),
			sampler.tryStart('minimalEdits'),
			sampler.tryStart('minimalEdits'), // capped, does not consume a random number or time
			sampler.tryStart('dirtyDiff'),
		], [0, 1, undefined, 2]);
	});

	test('logs the experiment trigger in every arm and follows the setting', () => {
		const results = [false, true].map(usePackage => {
			const telemetry = new TelemetryService(TelemetryLevel.USAGE);
			const rollout = new DiffAlgorithmRollout(configuration({ 'editor.minimalEdits.useDiffPackage': usePackage }), telemetry, createSampler([0], [0]));
			const started = rollout.start('minimalEdits', resource);
			rollout.start('minimalEdits', resource);
			return { started, triggers: telemetry.triggers };
		});
		assert.deepStrictEqual(results, [
			{ started: { usePackage: false, measureId: 0 }, triggers: ['config.editor.minimalEdits.useDiffPackage'] },
			{ started: { usePackage: true, measureId: 0 }, triggers: ['config.editor.minimalEdits.useDiffPackage'] },
		]);
	});

	test('does not measure when usage telemetry is disabled', () => {
		const rollout = new DiffAlgorithmRollout(configuration({}), new TelemetryService(TelemetryLevel.ERROR), createSampler([0], [0]));
		assert.deepStrictEqual(rollout.start('dirtyDiff', resource), { usePackage: false, measureId: undefined });
	});

	test('logs one event per timing', () => {
		const telemetry = new TelemetryService(TelemetryLevel.USAGE);
		const rollout = new DiffAlgorithmRollout(configuration({}), telemetry, createSampler([], []));
		const timing: IDiffTiming = {
			caller: 'dirtyDiff', algorithm: 'package', computeMs: 1.23456, loadMs: 0, originalLength: 100, modifiedLength: 110, diffCount: 1,
			changes: 2, changedChars: 40, timedOut: false, packageFailed: false, wasm: true,
		};
		rollout.report(timing, 5.678);
		rollout.report(undefined, 1);
		assert.deepStrictEqual(telemetry.events, [{ eventName: 'editorWorker.diffTiming', data: { ...timing, computeMs: 1.23, totalMs: 5.68 } }]);
	});
});
