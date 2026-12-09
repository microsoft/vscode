/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
import { ExpTreatmentVariables } from '../../../extension/completions-core/vscode-node/lib/src/experiments/expConfig';
import { Features } from '../../../extension/completions-core/vscode-node/lib/src/experiments/features';
import { FakeCopilotTokenManager } from '../../../extension/completions-core/vscode-node/lib/src/test/copilotTokenManager';
import { DefaultsOnlyConfigurationService } from '../../../platform/configuration/common/defaultsOnlyConfigurationService';
import { NullExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { NullTelemetryService } from '../../../platform/telemetry/common/nullTelemetryService';
import { TelemetryEventProperties } from '../../../platform/telemetry/common/telemetry';
import { TestLogService } from '../../../platform/testing/common/testLogService';
import { InstantiationService } from '../../../util/vs/platform/instantiation/common/instantiationService';
import { SimpleExperimentationService } from '../../node/chatLibMain';

vi.mock('../../../extension/completions-core/vscode-node/lib/src/experiments/defaultExpFilters', () => ({ createCompletionsFilters: () => new Map() }));

class RecordingTelemetryService extends NullTelemetryService {
	readonly events: { eventName: string; properties: TelemetryEventProperties | undefined }[] = [];

	override sendGHTelemetryEvent(eventName: string, properties?: TelemetryEventProperties): void {
		this.events.push({ eventName, properties });
	}
}

class ReadRecordingExperimentationService extends NullExperimentationService {
	readonly reads: string[] = [];

	override getTreatmentVariable<T extends boolean | number | string>(name: string): T | undefined {
		this.reads.push(name);
		return undefined;
	}
}

function setup(variables: Record<string, boolean | number | string>) {
	const telemetry = new RecordingTelemetryService();
	const experimentation = new SimpleExperimentationService(false, new DefaultsOnlyConfigurationService(), telemetry, new TestLogService());
	experimentation.updateTreatmentVariables({ copilotexpexposureevents: true, ...variables });
	const features = new Features(new InstantiationService(), experimentation, new FakeCopilotTokenManager());
	const exposures = () => telemetry.events.map(e => [e.eventName, e.properties?.flag, e.properties?.value, e.properties?.value_type]);
	return { experimentation, features, exposures };
}

describe('Features exposure reporting', () => {
	it('should not expose flags when a snapshot is collected, only the ones read from it', async () => {
		const { features, exposures } = setup({
			[ExpTreatmentVariables.SuffixPercent]: 30,
			[ExpTreatmentVariables.CompletionsDelay]: 100,
			[ExpTreatmentVariables.ProgressiveReveal]: true,
		});

		const snapshot = await features.updateExPValuesAndAssignments();

		expect(snapshot.filtersAndExp.exp.variables).toEqual({
			[ExpTreatmentVariables.SuffixPercent]: 30,
			[ExpTreatmentVariables.CompletionsDelay]: 100,
			[ExpTreatmentVariables.ProgressiveReveal]: true,
		});
		expect(exposures()).toEqual([]);

		expect(features.suffixPercent(snapshot)).toBe(30);
		expect(features.suffixPercent(snapshot)).toBe(30);
		expect(exposures()).toEqual([['exp_exposure', 'CopilotSuffixPercent', '30', 'number']]);

		expect(features.completionsDelay(snapshot)).toBe(100);
		expect(exposures()).toEqual([
			['exp_exposure', 'CopilotSuffixPercent', '30', 'number'],
			['exp_exposure', 'copilotcompletionsdelay', '100', 'number'],
		]);
	});

	it('should expose only the unset flag that is read when the null gate is on', async () => {
		const { features, exposures } = setup({ copilotexpnullexposureevents: true });

		const snapshot = await features.updateExPValuesAndAssignments();
		expect(exposures()).toEqual([]);

		expect(features.maxMultilineTokens(snapshot)).toBe(200);
		expect(features.maxMultilineTokens(snapshot)).toBe(200);
		expect(exposures()).toEqual([['exp_exposure', 'copilotmaxmultilinetokens', 'null', 'null']]);
	});

	it('should expose the value of the snapshot that a read used', async () => {
		const { experimentation, features, exposures } = setup({ [ExpTreatmentVariables.SuffixPercent]: 30 });
		const snapshot = await features.updateExPValuesAndAssignments();

		experimentation.updateTreatmentVariables({ copilotexpexposureevents: true, [ExpTreatmentVariables.SuffixPercent]: 50 });
		expect(features.suffixPercent(snapshot)).toBe(30);

		expect(exposures()).toEqual([['exp_exposure', 'CopilotSuffixPercent', '30', 'number']]);
	});

	it('should dedupe each snapshot against its own update, so a newer snapshot does not suppress an older one', async () => {
		const { experimentation, features, exposures } = setup({ [ExpTreatmentVariables.SuffixPercent]: 30 });
		const snapshotA = await features.updateExPValuesAndAssignments();

		experimentation.updateTreatmentVariables({ copilotexpexposureevents: true, [ExpTreatmentVariables.SuffixPercent]: 50 });
		const snapshotB = await features.updateExPValuesAndAssignments();

		expect(features.suffixPercent(snapshotB)).toBe(50);
		expect(features.suffixPercent(snapshotA)).toBe(30);
		expect(features.suffixPercent(snapshotB)).toBe(50);
		expect(features.suffixPercent(snapshotA)).toBe(30);

		expect(exposures()).toEqual([
			['exp_exposure', 'CopilotSuffixPercent', '50', 'number'],
			['exp_exposure', 'CopilotSuffixPercent', '30', 'number'],
		]);
	});

	it('should not expose reads from a snapshot taken while the gate was off', async () => {
		const telemetry = new RecordingTelemetryService();
		const experimentation = new SimpleExperimentationService(false, new DefaultsOnlyConfigurationService(), telemetry, new TestLogService());
		experimentation.updateTreatmentVariables({ [ExpTreatmentVariables.SuffixPercent]: 30 });
		const features = new Features(new InstantiationService(), experimentation, new FakeCopilotTokenManager());
		const snapshot = await features.updateExPValuesAndAssignments();

		experimentation.updateTreatmentVariables({ copilotexpexposureevents: true, [ExpTreatmentVariables.SuffixPercent]: 30 });
		expect(features.suffixPercent(snapshot)).toBe(30);

		expect(telemetry.events).toEqual([]);
	});

	it('should read every variable from a service that does not report exposures', async () => {
		const experimentation = new ReadRecordingExperimentationService();
		const features = new Features(new InstantiationService(), experimentation, new FakeCopilotTokenManager());

		await features.updateExPValuesAndAssignments();

		expect(experimentation.reads).toEqual(Object.values(ExpTreatmentVariables));
	});
});
