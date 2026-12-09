/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, describe, expect, it } from 'vitest';
import type { IExperimentationService as ITASExperimentationService } from 'vscode-tas-client';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { ICopilotTokenStore } from '../../../authentication/common/copilotTokenStore';
import { IConfigurationService } from '../../../configuration/common/configurationService';
import { packageJson } from '../../../env/common/packagejson';
import { IVSCodeExtensionContext } from '../../../extContext/common/extensionContext';
import { ILogService } from '../../../log/common/logService';
import { TestLogService } from '../../../testing/common/testLogService';
import { createPlatformServices } from '../../../test/node/services';
import { ExperimentExposureLogger, ExposureAccount } from '../../common/experimentExposure';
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
const SignedIn: ExposureAccount = { signedIn: true, trackingId: 'tid-1' };

describe('BaseExperimentationService exp_exposure', () => {
	const store = new DisposableStore();

	afterEach(() => store.clear());

	function setup(treatments: Record<string, Treatment>, sendTelemetryEvent?: ITelemetryService['sendTelemetryEvent']) {
		const sent: { eventName: string; destination: TelemetryDestination; properties: Record<string, string> }[] = [];
		const state: { account: ExposureAccount | undefined; assignmentContext: string } = { account: SignedIn, assignmentContext: ContextA };
		const logService = new RecordingLogService();
		const logger = new ExperimentExposureLogger({
			sendTelemetryEvent: sendTelemetryEvent ?? ((eventName: string, destination: TelemetryDestination, properties?: TelemetryEventProperties) => {
				sent.push({ eventName, destination, properties: Object.fromEntries(Object.entries(properties ?? {}).map(([key, value]) => [key, value instanceof TelemetryTrustedValue ? value.value : value])) });
			}),
		}, logService, () => state.account, () => state.assignmentContext);
		const variables = new Map(Object.entries(treatments).map(([name, value]) => [`/vscode/${name}`, value]));
		const accessor = store.add(createPlatformServices().createTestingAccessor());
		const service = store.add(accessor.get(IInstantiationService).createInstance(ExposingExperimentationService, variables, logger));
		const set = (name: string, value: Treatment | undefined) => value === undefined ? variables.delete(`/vscode/${name}`) : variables.set(`/vscode/${name}`, value);
		const exposures = () => sent.filter(e => e.destination.microsoft).map(e => [e.properties.flag, e.properties.flag_value, e.properties.value_type]);
		return { service, logger, state, set, sent, exposures, logService };
	}

	it('sends the exposure schema to GitHub, and to Microsoft with value renamed, when signed in', () => {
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

	it('sends signed-out exposures to Microsoft only, without the cached tracking ID', () => {
		const { service, state, sent } = setup({ copilotexpexposureevents: true, 'a': true });
		state.account = { signedIn: false };

		service.getTreatmentVariable('a');

		expect(sent.map(e => [e.destination, e.properties.flag_value, e.properties['common.tid']])).toEqual([[{ github: false, microsoft: true }, 'true', '']]);
	});

	it('does not send unless the gate is exactly true, and never for the gates', () => {
		const { service, set, sent } = setup({ 'a': true, copilotexpnullexposureevents: true });

		service.getTreatmentVariable('a');
		service.getTreatmentVariable('missing');
		set('copilotexpexposureevents', 'true');
		service.getTreatmentVariable('a');
		set('copilotexpexposureevents', true);
		service.getTreatmentVariable('copilotexpexposureevents');
		service.getTreatmentVariable('copilotexpnullexposureevents');

		expect(sent).toEqual([]);
	});

	it('sends unset reads as null only when the null gate is on', () => {
		const { service, set, exposures } = setup({ copilotexpexposureevents: true });

		service.getTreatmentVariable('missing');
		set('copilotexpnullexposureevents', true);
		service.getTreatmentVariable('missing');
		service.getTreatmentVariable('missing');

		expect(exposures()).toEqual([['missing', 'null', 'null']]);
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
		state.account = { signedIn: true, trackingId: 'tid-2' };
		read();
		state.account = SignedIn;
		read();
		state.account = { signedIn: false };
		read();
		read();

		expect(sent.map(e => [e.destination.github ? 'github' : 'microsoft', e.properties.value ?? e.properties.flag_value, e.properties['abexp.assignmentcontext'], e.properties['common.tid']])).toEqual([
			['github', 'control', ContextA, undefined],
			['microsoft', 'control', ContextA, undefined],
			['github', 'treatment', ContextA, undefined],
			['microsoft', 'treatment', ContextA, undefined],
			['github', 'treatment', ContextB, undefined],
			['microsoft', 'treatment', ContextB, undefined],
			['github', 'treatment', ContextB, undefined],
			['microsoft', 'treatment', ContextB, undefined],
			['github', 'treatment', ContextB, undefined],
			['microsoft', 'treatment', ContextB, undefined],
			['microsoft', 'treatment', ContextB, ''],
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

	it('reports a snapshot only for the account it was taken for, even with the same assignment context', () => {
		const sends: string[][] = [];
		const { service, logger, state } = setup({ copilotexpexposureevents: true, 'a': 1, 'b': 2, 'c': 3, 'd': 4 }, (_eventName: string, destination: TelemetryDestination, properties?: TelemetryEventProperties) => {
			const unwrap = (value: unknown) => value instanceof TelemetryTrustedValue ? String(value.value) : String(value);
			sends.push([destination.github ? 'github' : 'microsoft', unwrap(properties?.flag), unwrap(properties?.['abexp.assignmentcontext']), state.account?.signedIn ? state.account.trackingId : 'signedOut']);
		});
		const reportForA = service.createExposureReporter();
		const OtherAccount: ExposureAccount = { signedIn: true, trackingId: 'tid-2' };

		state.account = undefined;
		reportForA('a', 1);
		state.account = OtherAccount;
		logger.flushPending();
		reportForA('b', 2);
		service.getTreatmentVariable('a');
		state.account = { signedIn: false };
		reportForA('d', 4);
		state.account = undefined;
		reportForA('c', 3);
		state.account = SignedIn;
		logger.flushPending();
		reportForA('a', 1);

		expect(sends).toEqual([
			['github', 'a', ContextA, 'tid-2'],
			['microsoft', 'a', ContextA, 'tid-2'],
			['github', 'c', ContextA, 'tid-1'],
			['microsoft', 'c', ContextA, 'tid-1'],
			['github', 'a', ContextA, 'tid-1'],
			['microsoft', 'a', ContextA, 'tid-1'],
		]);
	});

	it('keeps reads made before sign-in settles until the account\'s assignment context is known', () => {
		const { service, logger, state, exposures } = setup({ copilotexpexposureevents: true, 'a': true, 'b': 2 });
		state.account = undefined;

		service.getTreatmentVariable('a');
		state.assignmentContext = ContextB;
		service.getTreatmentVariable('b');
		logger.flushPending();
		expect(exposures()).toEqual([]);

		state.account = SignedIn;
		state.assignmentContext = '';
		logger.flushPending();
		expect(exposures()).toEqual([]);

		state.assignmentContext = ContextB;
		logger.flushPending();
		logger.flushPending();
		expect(exposures()).toEqual([['b', '2', 'number']]);
	});

	it('returns the value and logs when an exposure cannot be sent', () => {
		const { service, logService } = setup({ copilotexpexposureevents: true, 'a': 42, 'nan': NaN }, () => { throw new Error('sender failed'); });

		expect(service.getTreatmentVariable('a')).toBe(42);
		expect(service.getTreatmentVariable('nan')).toBeNaN();

		expect(logService.messages).toEqual([
			'error: Failed to report exp_exposure for "a"',
			'debug: Skipped exp_exposure for "nan": its value cannot be stringified',
		]);
	});
});
