/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, describe, expect, it } from 'vitest';
import type { IExperimentationService as ITASExperimentationService } from 'vscode-tas-client';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { ICopilotTokenStore } from '../../../authentication/common/copilotTokenStore';
import { ConfigKey, IConfigurationService } from '../../../configuration/common/configurationService';
import { packageJson } from '../../../env/common/packagejson';
import { IVSCodeExtensionContext } from '../../../extContext/common/extensionContext';
import { ILogService } from '../../../log/common/logService';
import { TestLogService } from '../../../testing/common/testLogService';
import { createPlatformServices } from '../../../test/node/services';
import { ExperimentExposureLogger } from '../../common/experimentExposure';
import { isExposureReportingExperimentationService } from '../../common/nullExperimentationService';
import { ITelemetryService, TelemetryDestination, TelemetryEventProperties, TelemetryTrustedValue } from '../../common/telemetry';
import { BaseExperimentationService } from '../../node/baseExperimentationService';

type Treatment = boolean | number | string;

class MapTASService implements ITASExperimentationService {
	readonly initializePromise = Promise.resolve();
	readonly initialFetch = Promise.resolve();

	constructor(private readonly _treatments: Map<string, Treatment>) { }

	isFlightEnabled(): boolean { return false; }
	isCachedFlightEnabled(): Promise<boolean> { return Promise.resolve(false); }
	isFlightEnabledAsync(): Promise<boolean> { return Promise.resolve(false); }
	getTreatmentVariable<T extends Treatment>(_configId: string, name: string): T | undefined {
		return this._treatments.get(name) as T | undefined;
	}
	getTreatmentVariableAsync<T extends Treatment>(configId: string, name: string): Promise<T | undefined> {
		return Promise.resolve(this.getTreatmentVariable<T>(configId, name));
	}
	dispose(): void { }
}

class ExposingExperimentationService extends BaseExperimentationService {
	constructor(
		treatments: Map<string, Treatment>,
		logger: ExperimentExposureLogger,
		@IVSCodeExtensionContext extensionContext: IVSCodeExtensionContext,
		@ICopilotTokenStore tokenStore: ICopilotTokenStore,
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService logService: ILogService
	) {
		super(() => new MapTASService(treatments), extensionContext, tokenStore, configurationService, logService);
		this.enableExposureEvents(logger);
	}

	override flushExposures(): void {
		super.flushExposures();
	}
}

class RecordingLogService extends TestLogService {
	readonly messages: string[] = [];

	override debug(message: string): void {
		this.messages.push(`debug: ${message}`);
	}

	override error(error: string | Error, message?: string): void {
		this.messages.push(`error: ${message}`);
	}
}

const ContextA = 'exp-a:1;';
const ContextB = 'exp-b:2;';
const TrackingId = 'tid-1';

describe('BaseExperimentationService exp_exposure', () => {
	const store = new DisposableStore();

	afterEach(() => store.clear());

	function setup(treatments: Record<string, Treatment>, sendTelemetryEvent?: ITelemetryService['sendTelemetryEvent']) {
		const sent: { eventName: string; destination: TelemetryDestination; properties: Record<string, string> }[] = [];
		const state: { trackingId: string | undefined; assignmentContext: string } = { trackingId: TrackingId, assignmentContext: ContextA };
		const logService = new RecordingLogService();
		const logger = new ExperimentExposureLogger({
			sendTelemetryEvent: sendTelemetryEvent ?? ((eventName: string, destination: TelemetryDestination, properties?: TelemetryEventProperties) => {
				sent.push({ eventName, destination, properties: Object.fromEntries(Object.entries(properties ?? {}).map(([key, value]) => [key, value instanceof TelemetryTrustedValue ? value.value : value])) });
			}),
		}, logService, () => state.trackingId, () => state.assignmentContext);
		const variables = new Map(Object.entries(treatments).map(([name, value]) => [`/vscode/${name}`, value]));
		const accessor = store.add(createPlatformServices().createTestingAccessor());
		const service = store.add(accessor.get(IInstantiationService).createInstance(ExposingExperimentationService, variables, logger));
		const set = (name: string, value: Treatment | undefined) => value === undefined ? variables.delete(`/vscode/${name}`) : variables.set(`/vscode/${name}`, value);
		const exposures = () => sent.filter(e => e.destination.microsoft).map(e => [e.properties.flag, e.properties.flag_value, e.properties.value_type]);
		return { service, configurationService: accessor.get(IConfigurationService), state, set, sent, exposures, logService };
	}

	it('sends the exposure schema to GitHub, and to Microsoft with value renamed', () => {
		const { service, sent, exposures } = setup({
			copilotexpexposureevents: true,
			'bool': false,
			'int': 100,
			'float': 1.5,
			'str': 'treatment',
			'empty': '',
			'json': { a: [1, 'x'] } as unknown as string,
		});

		for (const name of ['bool', 'int', 'float', 'str', 'empty', 'json']) {
			service.getTreatmentVariable(name);
		}

		const properties = {
			flag: 'bool',
			value_type: 'bool',
			trigger: 'automatic',
			sdk: 'copilot-chat',
			sdk_version: packageJson.version,
			surface: 'vscode',
			'abexp.assignmentcontext': ContextA,
		};
		expect(sent.slice(0, 2)).toEqual([
			{ eventName: 'exp_exposure', destination: { github: true, microsoft: false }, properties: { ...properties, value: 'false' } },
			{ eventName: 'exp_exposure', destination: { github: false, microsoft: true }, properties: { ...properties, flag_value: 'false' } },
		]);
		expect(exposures()).toEqual([
			['bool', 'false', 'bool'],
			['int', '100', 'number'],
			['float', '1.5', 'number'],
			['str', 'treatment', 'string'],
			['empty', '', 'string'],
			['json', '{"a":[1,"x"]}', 'json'],
		]);
	});

	it('keeps reads made before the tracking ID and assignment context are known, and sends each once with its value when they are', async () => {
		const { service, state, set, exposures } = setup({ 'a': 'control', 'b': 1 });

		state.assignmentContext = '';
		service.getTreatmentVariable('a');
		state.assignmentContext = ContextA;
		state.trackingId = undefined;
		service.getTreatmentVariable('b');
		state.trackingId = TrackingId;
		state.assignmentContext = '';
		service.createExposureReporter()('c', undefined);
		set('a', 'treatment');
		set('copilotexpexposureevents', true);
		expect(exposures()).toEqual([]);

		state.assignmentContext = ContextA;
		service.flushExposures();
		await Promise.resolve();
		expect(exposures()).toEqual([
			['a', 'treatment', 'string'],
			['b', '1', 'number'],
			['c', 'null', 'null'],
		]);

		service.getTreatmentVariable('a');
		expect(exposures()).toHaveLength(3);
	});

	it('does not send unless the gate is exactly true, and never for the gate', () => {
		const { service, set, sent } = setup({ 'a': true });

		service.getTreatmentVariable('a');
		service.getTreatmentVariable('missing');
		set('copilotexpexposureevents', 'true');
		service.getTreatmentVariable('a');
		set('copilotexpexposureevents', true);
		service.getTreatmentVariable('copilotexpexposureevents');

		expect(sent).toEqual([]);
	});

	it('sends unset reads as null', () => {
		const { service, exposures } = setup({ copilotexpexposureevents: true });

		service.getTreatmentVariable('missing');
		service.getTreatmentVariable('missing');

		expect(exposures()).toEqual([['missing', 'null', 'null']]);
	});

	it('sends one exposure per experiment-based setting, under the name that assigned it or else its first name', () => {
		const key = ConfigKey.GitHubMcpEnabled;
		const control = setup({ copilotexpexposureevents: true });
		const treatment = setup({ copilotexpexposureevents: true, [`copilotchat.config.${key.id}`]: true });
		const alias = setup({ copilotexpexposureevents: true, [`config.${key.fullyQualifiedId}`]: true });

		for (const { configurationService, service } of [control, treatment, alias]) {
			configurationService.getExperimentBasedConfig(key, service);
			configurationService.getExperimentBasedConfig(key, service);
		}

		expect([control.exposures(), treatment.exposures(), alias.exposures()]).toEqual([
			[[`copilotchat.config.${key.id}`, 'null', 'null']],
			[[`copilotchat.config.${key.id}`, 'true', 'bool']],
			[[`config.${key.fullyQualifiedId}`, 'true', 'bool']],
		]);
	});

	it('sends once per assignment context, flag and value, and again when the context, value or account changes', () => {
		const { service, state, set, sent } = setup({ copilotexpexposureevents: true, 'a': 'control' });
		const read = () => service.getTreatmentVariable('a');

		read();
		read();
		set('a', 'treatment');
		read();
		state.assignmentContext = ContextB;
		read();
		read();
		state.trackingId = 'tid-2';
		read();
		state.trackingId = undefined;
		read();
		state.trackingId = TrackingId;
		read();

		expect(sent.map(e => [e.destination.github ? 'github' : 'microsoft', e.properties.value ?? e.properties.flag_value, e.properties['abexp.assignmentcontext']])).toEqual([
			['github', 'control', ContextA],
			['microsoft', 'control', ContextA],
			['github', 'treatment', ContextA],
			['microsoft', 'treatment', ContextA],
			['github', 'treatment', ContextB],
			['microsoft', 'treatment', ContextB],
			['github', 'treatment', ContextB],
			['microsoft', 'treatment', ContextB],
			['github', 'treatment', ContextB],
			['microsoft', 'treatment', ContextB],
		]);
	});

	it('does not expose a peeked value, and reports a snapshot with the gates and assignment context it was taken with', () => {
		const { service, state, set, sent } = setup({ copilotexpexposureevents: true, 'a': 1 });
		expect(isExposureReportingExperimentationService(service)).toBe(true);

		expect(service.peekTreatmentVariable('a')).toBe(1);
		const report = service.createExposureReporter();
		set('copilotexpexposureevents', false);
		const reportWhileOff = service.createExposureReporter();
		state.assignmentContext = ContextB;
		expect(sent).toEqual([]);

		reportWhileOff('a', 1);
		report('a', 1);
		report('a', 1);

		expect(sent.filter(e => e.destination.microsoft).map(e => [e.properties.flag, e.properties.flag_value, e.properties['abexp.assignmentcontext']])).toEqual([['a', '1', ContextA]]);
	});

	it('reports a snapshot taken for an account only for that account, and one taken before sign-in for the signed-in account', () => {
		const sends: string[][] = [];
		const { service, state } = setup({ copilotexpexposureevents: true, 'a': 1, 'b': 2, 'c': 3 }, (_eventName: string, destination: TelemetryDestination, properties?: TelemetryEventProperties) => {
			const unwrap = (value: unknown) => value instanceof TelemetryTrustedValue ? String(value.value) : String(value);
			sends.push([destination.github ? 'github' : 'microsoft', unwrap(properties?.flag), unwrap(properties?.['abexp.assignmentcontext']), String(state.trackingId)]);
		});
		const reportForA = service.createExposureReporter();
		state.trackingId = undefined;
		const reportBeforeSignIn = service.createExposureReporter();

		reportForA('a', 1);
		state.trackingId = 'tid-2';
		reportForA('b', 2);
		reportBeforeSignIn('c', 3);
		service.getTreatmentVariable('a');
		state.trackingId = TrackingId;
		reportBeforeSignIn('c', 3);
		reportForA('a', 1);

		expect(sends).toEqual([
			['github', 'c', ContextA, 'tid-2'],
			['microsoft', 'c', ContextA, 'tid-2'],
			['github', 'a', ContextA, 'tid-2'],
			['microsoft', 'a', ContextA, 'tid-2'],
			['github', 'c', ContextA, TrackingId],
			['microsoft', 'c', ContextA, TrackingId],
			['github', 'a', ContextA, TrackingId],
			['microsoft', 'a', ContextA, TrackingId],
		]);
	});

	it('returns the value and logs when an exposure cannot be sent to a destination, and sends it there on a later read', () => {
		let failures = 1;
		const { service, sent, logService } = setup({ copilotexpexposureevents: true, 'a': 42, 'nan': NaN }, (eventName: string, destination: TelemetryDestination) => {
			if (failures-- > 0) {
				throw new Error('sender failed');
			}
			sent.push({ eventName, destination, properties: {} });
		});

		expect(service.getTreatmentVariable('a')).toBe(42);
		expect(service.getTreatmentVariable('nan')).toBeNaN();
		service.getTreatmentVariable('a');

		expect({ messages: logService.messages, sent: sent.map(e => e.destination) }).toEqual({
			messages: [
				'error: Failed to report exp_exposure for "a"',
				'debug: Skipped exp_exposure for "nan": its value cannot be stringified',
			],
			sent: [{ github: false, microsoft: true }, { github: true, microsoft: false }],
		});
	});

	it('sends each exposure once per destination when sending reads flags', () => {
		const sends: string[] = [];
		const holder: { reader?: ExposingExperimentationService } = {};
		const { service } = setup({ copilotexpexposureevents: true, 'a': 1, 'b': 2 }, (_eventName: string, destination: TelemetryDestination, properties?: TelemetryEventProperties) => {
			const flag = properties?.flag;
			sends.push(`${destination.github ? 'github' : 'microsoft'} ${flag instanceof TelemetryTrustedValue ? flag.value : flag}`);
			holder.reader?.getTreatmentVariable('a');
			holder.reader?.getTreatmentVariable('b');
		});
		holder.reader = service;

		service.getTreatmentVariable('a');

		expect(sends.sort()).toEqual(['github a', 'github b', 'microsoft a', 'microsoft b']);
	});

	it('sends a null value as unset', () => {
		const { service, exposures } = setup({ copilotexpexposureevents: true, 'a': null as unknown as Treatment });

		expect(service.getTreatmentVariable('a')).toBeNull();
		service.createExposureReporter()('b', null as unknown as undefined);

		expect(exposures()).toEqual([['a', 'null', 'null'], ['b', 'null', 'null']]);
	});

	it('does not send again after returning to a recent assignment context', () => {
		const { service, state, sent } = setup({ copilotexpexposureevents: true, 'a': 1 });

		for (const assignmentContext of [ContextA, ContextB, ContextA]) {
			state.assignmentContext = assignmentContext;
			service.getTreatmentVariable('a');
		}

		expect(sent.filter(e => e.destination.microsoft).map(e => e.properties['abexp.assignmentcontext'])).toEqual([ContextA, ContextB]);
	});

	it('forgets pending reads when disposed', () => {
		const sent: string[] = [];
		const logger = new ExperimentExposureLogger({ sendTelemetryEvent: (eventName: string) => { sent.push(eventName); } }, new TestLogService(), () => TrackingId, () => ContextA);

		logger.report({ trackingId: undefined, assignmentContext: ContextA }, 'a', 1);
		logger.dispose();
		logger.flush(name => name === 'copilotexpexposureevents' ? true : 1);

		expect(sent).toEqual([]);
	});
});
