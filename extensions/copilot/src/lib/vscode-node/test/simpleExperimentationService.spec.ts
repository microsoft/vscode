/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { DefaultsOnlyConfigurationService } from '../../../platform/configuration/common/defaultsOnlyConfigurationService';
import { packageJson } from '../../../platform/env/common/packagejson';
import { ILogService } from '../../../platform/log/common/logService';
import { NullTelemetryService } from '../../../platform/telemetry/common/nullTelemetryService';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry';
import { TestLogService } from '../../../platform/testing/common/testLogService';
import { SimpleExperimentationService, SimpleTelemetryService } from '../../node/chatLibMain';

/** Records what chat-lib's telemetry service forwards to the host's telemetry sender. */
class RecordingTelemetryService extends SimpleTelemetryService {
	readonly events: { eventName: string; properties: Record<string, string | undefined> | undefined }[];

	constructor() {
		const events: { eventName: string; properties: Record<string, string | undefined> | undefined }[] = [];
		super({ sendTelemetryEvent: (eventName, properties) => { events.push({ eventName, properties }); } });
		this.events = events;
	}
}

class RecordingLogService extends TestLogService {
	readonly debugMessages: string[] = [];
	readonly errors: { error: string | Error; message: string | undefined }[] = [];

	override debug(message: string): void {
		this.debugMessages.push(message);
	}

	override error(error: string | Error, message?: string): void {
		this.errors.push({ error, message });
	}
}

function createService(waitForTreatmentVariables = false, telemetryService: ITelemetryService = new NullTelemetryService(), logService: ILogService = new TestLogService(), reportExposures = true) {
	return new SimpleExperimentationService(waitForTreatmentVariables, reportExposures, new DefaultsOnlyConfigurationService(), telemetryService, logService);
}

describe('SimpleExperimentationService', () => {
	it('should initialize with no treatment variables', async () => {
		const service = createService();
		await service.hasTreatments();

		expect(service.getTreatmentVariable('nonexistent')).toBeUndefined();

		service.dispose();
	});

	it('should update multiple treatment variables at once', () => {
		const service = createService();
		const variables: Record<string, boolean | number | string> = {
			'feature-a': true,
			'feature-b': false,
			'max-count': 100,
			'experiment-id': 'exp-123'
		};

		service.updateTreatmentVariables(variables);

		expect(service.getTreatmentVariable<boolean>('feature-a')).toBe(true);
		expect(service.getTreatmentVariable<boolean>('feature-b')).toBe(false);
		expect(service.getTreatmentVariable<number>('max-count')).toBe(100);
		expect(service.getTreatmentVariable<string>('experiment-id')).toBe('exp-123');

		service.dispose();
	});

	it('should fire onDidTreatmentsChange event with all changed variables', () => {
		const service = createService();
		const events: string[][] = [];

		service.onDidTreatmentsChange((event) => {
			events.push(event.affectedTreatmentVariables);
		});

		const variables: Record<string, boolean | number | string> = {
			'feature-a': true,
			'feature-b': 50,
			'feature-c': 'test'
		};
		service.updateTreatmentVariables(variables);

		expect(events).toHaveLength(1);
		expect(events[0]).toHaveLength(3);
		expect(events[0]).toContain('feature-a');
		expect(events[0]).toContain('feature-b');
		expect(events[0]).toContain('feature-c');

		service.dispose();
	});

	it('should not fire onDidTreatmentsChange event when no variables change', () => {
		const service = createService();
		const events: string[][] = [];

		// Set initial value
		const variables1: Record<string, boolean | number | string> = {
			'feature-flag': true
		};
		service.updateTreatmentVariables(variables1);

		service.onDidTreatmentsChange((event) => {
			events.push(event.affectedTreatmentVariables);
		});

		// Update with same value
		const variables2: Record<string, boolean | number | string> = {
			'feature-flag': true
		};
		service.updateTreatmentVariables(variables2);

		expect(events).toHaveLength(0);

		service.dispose();
	});

	it('should fire onDidTreatmentsChange event only for changed variables', () => {
		const service = createService();

		// Set initial values
		const variables1: Record<string, boolean | number | string> = {
			'feature-a': true,
			'feature-b': 50
		};
		service.updateTreatmentVariables(variables1);

		const events: string[][] = [];
		service.onDidTreatmentsChange((event) => {
			events.push(event.affectedTreatmentVariables);
		});

		// Update with one changed value and one unchanged
		const variables2: Record<string, boolean | number | string> = {
			'feature-a': true, // unchanged
			'feature-b': 100 // changed
		};
		service.updateTreatmentVariables(variables2);

		expect(events).toHaveLength(1);
		expect(events[0]).toEqual(['feature-b']);

		service.dispose();
	});

	it('should overwrite existing treatment variables', () => {
		const service = createService();

		const variables1: Record<string, boolean | number | string> = {
			'feature-flag': true
		};
		service.updateTreatmentVariables(variables1);

		expect(service.getTreatmentVariable<boolean>('feature-flag')).toBe(true);

		const variables2: Record<string, boolean | number | string> = {
			'feature-flag': false
		};
		service.updateTreatmentVariables(variables2);

		expect(service.getTreatmentVariable<boolean>('feature-flag')).toBe(false);

		service.dispose();
	});

	it('should wait for treatment variables when waitForTreatmentVariables = true', async () => {
		const service = createService(true);

		// hasTreatments() should not resolve until updateTreatmentVariables() is called
		let hasTreatmentsResolved = false;
		const hasTreatmentsPromise = service.hasTreatments().then(() => {
			hasTreatmentsResolved = true;
		});

		// Give a bit of time to ensure promise doesn't resolve immediately
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(hasTreatmentsResolved).toBe(false);

		// Now update treatment variables
		const variables: Record<string, boolean | number | string> = {
			'test-feature': true
		};
		service.updateTreatmentVariables(variables);

		// Wait for hasTreatments to resolve
		await hasTreatmentsPromise;
		expect(hasTreatmentsResolved).toBe(true);
		expect(service.getTreatmentVariable<boolean>('test-feature')).toBe(true);

		service.dispose();
	});

	it('should remove treatment variable when omitted from update', () => {
		const service = createService();

		// Set initial variables
		const variables1: Record<string, boolean | number | string> = {
			'feature-a': true,
			'feature-b': 50,
			'feature-c': 'test'
		};
		service.updateTreatmentVariables(variables1);

		expect(service.getTreatmentVariable<boolean>('feature-a')).toBe(true);
		expect(service.getTreatmentVariable<number>('feature-b')).toBe(50);
		expect(service.getTreatmentVariable<string>('feature-c')).toBe('test');

		const events: string[][] = [];
		service.onDidTreatmentsChange((event) => {
			events.push(event.affectedTreatmentVariables);
		});

		// Remove feature-b by omitting it
		const variables2: Record<string, boolean | number | string> = {
			'feature-a': true,
			'feature-c': 'test'
		};
		service.updateTreatmentVariables(variables2);

		expect(service.getTreatmentVariable<boolean>('feature-a')).toBe(true);
		expect(service.getTreatmentVariable<number>('feature-b')).toBeUndefined();
		expect(service.getTreatmentVariable<string>('feature-c')).toBe('test');

		expect(events).toHaveLength(1);
		expect(events[0]).toEqual(['feature-b']);

		service.dispose();
	});

	describe('exp_exposure telemetry', () => {
		const enabled = { copilotexpexposureevents: true };

		function setup(variables: Record<string, boolean | number | string> = {}) {
			const telemetry = new RecordingTelemetryService();
			const service = createService(false, telemetry);
			service.updateTreatmentVariables({ ...enabled, ...variables });
			return { telemetry, service };
		}

		it('should not emit before the first update', () => {
			const telemetry = new RecordingTelemetryService();
			const service = createService(false, telemetry);

			service.getTreatmentVariable('feature-a');

			expect(telemetry.events).toEqual([]);
			service.dispose();
		});

		it('should not emit when the exposure gate is off or unset', () => {
			const telemetry = new RecordingTelemetryService();
			const service = createService(false, telemetry);

			service.updateTreatmentVariables({ 'feature-a': true });
			service.getTreatmentVariable('feature-a');
			service.getTreatmentVariable('missing');
			service.updateTreatmentVariables({ 'feature-a': true, copilotexpexposureevents: false });
			service.getTreatmentVariable('feature-a');

			expect(telemetry.events).toEqual([]);
			service.dispose();
		});

		it('should emit the exposure contract for each value type', () => {
			const { telemetry, service } = setup({
				'bool-true': true,
				'bool-false': false,
				'int': 100,
				'float': 1.5,
				'str': 'abc',
				'empty': '',
				'obj': { a: 1, b: [true, 'x'] } as unknown as string,
				'arr': [1, 2] as unknown as string,
			});

			for (const name of ['bool-true', 'bool-false', 'int', 'float', 'str', 'empty', 'obj', 'arr']) {
				service.getTreatmentVariable(name);
			}

			const common = { trigger: 'automatic', sdk: 'chat-lib', sdk_version: packageJson.version };
			expect(telemetry.events).toEqual([
				{ eventName: 'exp_exposure', properties: { flag: 'bool-true', value: 'true', value_type: 'bool', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'bool-false', value: 'false', value_type: 'bool', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'int', value: '100', value_type: 'number', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'float', value: '1.5', value_type: 'number', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'str', value: 'abc', value_type: 'string', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'empty', value: '', value_type: 'string', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'obj', value: '{"a":1,"b":[true,"x"]}', value_type: 'json', ...common } },
				{ eventName: 'exp_exposure', properties: { flag: 'arr', value: '[1,2]', value_type: 'json', ...common } },
			]);
			service.dispose();
		});

		it('should not emit unless the host opted in', () => {
			const telemetry = new RecordingTelemetryService();
			const service = createService(false, telemetry, new TestLogService(), false);

			service.updateTreatmentVariables({ ...enabled, 'feature-a': true }, 'ctx;');
			service.getTreatmentVariable('feature-a');
			service.createExposureReporter()('feature-a', true);

			expect(telemetry.events).toEqual([]);
			service.dispose();
		});

		it('should emit once per flag until the variables or assignment context change', () => {
			const { telemetry, service } = setup({ 'feature-a': true, 'feature-b': 5 });
			const reportBeforeRefresh = service.createExposureReporter();

			service.getTreatmentVariable('feature-a');
			service.getTreatmentVariable('feature-a');
			service.updateTreatmentVariables({ ...enabled, 'feature-a': true, 'feature-b': 5 });
			service.getTreatmentVariable('feature-a');
			reportBeforeRefresh('feature-b', 5);
			expect(telemetry.events.map(e => e.properties?.flag)).toEqual(['feature-a', 'feature-b']);

			service.updateTreatmentVariables({ ...enabled, 'feature-a': true, 'feature-b': 5 }, 'ctx-b;');
			service.getTreatmentVariable('feature-a');
			service.updateTreatmentVariables({ ...enabled, 'feature-a': false }, 'ctx-b;');
			service.getTreatmentVariable('feature-a');
			expect(telemetry.events.map(e => e.properties?.value)).toEqual(['true', '5', 'true', 'false']);
			service.dispose();
		});

		it('should not emit after it is disposed', () => {
			const { telemetry, service } = setup({ 'feature-a': true });
			const report = service.createExposureReporter();

			service.dispose();
			service.getTreatmentVariable('feature-a');
			report('feature-a', true);

			expect(telemetry.events).toEqual([]);
		});

		it('should stop emitting when a later update drops the gate', () => {
			const { telemetry, service } = setup({ 'feature-a': true });

			service.updateTreatmentVariables({ 'feature-a': true });
			service.getTreatmentVariable('feature-a');

			expect(telemetry.events).toEqual([]);
			service.dispose();
		});

		it('should never emit for the gate itself', () => {
			const { telemetry, service } = setup();

			expect(service.getTreatmentVariable<boolean>('copilotexpexposureevents')).toBe(true);

			expect(telemetry.events).toEqual([]);
			service.dispose();
		});

		it('should emit unset reads as null', () => {
			const { telemetry, service } = setup();

			expect(service.getTreatmentVariable('missing')).toBeUndefined();
			service.getTreatmentVariable('missing');

			expect(telemetry.events.map(e => e.properties)).toEqual([
				{ flag: 'missing', value: 'null', value_type: 'null', trigger: 'automatic', sdk: 'chat-lib', sdk_version: packageJson.version },
			]);
			service.dispose();
		});

		it('should skip values that cannot be stringified and log why', () => {
			const logService = new RecordingLogService();
			const telemetry = new RecordingTelemetryService();
			const service = createService(false, telemetry, logService);
			const circular: Record<string, unknown> = {};
			circular.self = circular;
			service.updateTreatmentVariables({
				...enabled,
				'circular': circular as unknown as string,
				'bigint': BigInt(1) as unknown as number,
				'nan': NaN,
				'infinity': Infinity,
				'ok': 'fine',
			});

			expect(service.getTreatmentVariable('circular')).toBe(circular);
			service.getTreatmentVariable('bigint');
			service.getTreatmentVariable('nan');
			service.getTreatmentVariable('infinity');
			service.getTreatmentVariable('ok');

			expect(telemetry.events.map(e => e.properties?.flag)).toEqual(['ok']);
			expect(logService.errors.map(e => ({ isError: e.error instanceof Error, message: e.message }))).toEqual([
				{ isError: true, message: 'Failed to report exp_exposure for "circular"' },
			]);
			expect(logService.debugMessages).toEqual([
				'Skipped exp_exposure for "bigint": its value cannot be stringified',
				'Skipped exp_exposure for "nan": its value cannot be stringified',
				'Skipped exp_exposure for "infinity": its value cannot be stringified',
			]);
			service.dispose();
		});

		it('should return the value and log when the telemetry sender throws', () => {
			const logService = new RecordingLogService();
			const failure = new Error('sender failed');
			const telemetry = new class extends NullTelemetryService {
				override sendGHTelemetryEvent(): void {
					throw failure;
				}
			};
			const service = createService(false, telemetry, logService);
			service.updateTreatmentVariables({ ...enabled, 'feature-a': 42 });

			expect(service.getTreatmentVariable<number>('feature-a')).toBe(42);
			expect(logService.errors).toEqual([{ error: failure, message: 'Failed to report exp_exposure for "feature-a"' }]);
			service.dispose();
		});

		it('should not emit when peeking, and report through a reporter bound to its update', () => {
			const { telemetry, service } = setup({ 'feature-a': 1 });

			expect(service.peekTreatmentVariable<number>('feature-a')).toBe(1);
			expect(service.peekTreatmentVariable('missing')).toBeUndefined();
			expect(telemetry.events).toEqual([]);

			const reportA = service.createExposureReporter();
			service.updateTreatmentVariables({ ...enabled, 'feature-a': 2 });
			const reportB = service.createExposureReporter();
			reportB('feature-a', 2);
			reportB('feature-a', 2);
			service.getTreatmentVariable('feature-a');
			reportA('feature-a', 1);
			reportA('feature-a', 1);

			expect(telemetry.events.map(e => [e.properties?.flag, e.properties?.value])).toEqual([['feature-a', '2']]);
			service.dispose();
		});

		it('should drop stale reporter exposures after treatment variables update', () => {
			const { telemetry, service } = setup({ 'feature-a': 1 });
			const reportOld = service.createExposureReporter();

			service.updateTreatmentVariables({ ...enabled, 'feature-a': 2 });
			reportOld('feature-a', 1);
			expect(telemetry.events).toEqual([]);

			const reportCurrent = service.createExposureReporter();
			reportCurrent('feature-a', service.peekTreatmentVariable('feature-a'));

			expect(telemetry.events.map(e => [e.properties?.flag, e.properties?.value])).toEqual([['feature-a', '2']]);
			service.dispose();
		});
	});
});
