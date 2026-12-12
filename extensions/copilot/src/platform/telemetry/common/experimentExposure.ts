/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../util/vs/base/common/lifecycle';
import { LRUCache } from '../../../util/vs/base/common/map';
import { packageJson } from '../../env/common/packagejson';
import { ILogService } from '../../log/common/logService';
import { ITelemetryService, TelemetryEventProperties, TelemetryTrustedValue } from './telemetry';

export const ExposureEventName = 'exp_exposure';
export const ExposureGate = 'copilotexpexposureevents';
export const AssignmentContextProperty = 'abexp.assignmentcontext';

export interface IExposureValue {
	readonly value: string;
	readonly valueType: 'bool' | 'number' | 'string' | 'json' | 'null';
}

const UnsetExposure: IExposureValue = { value: 'null', valueType: 'null' };

/** The exposure of a value that was read; an unset value is null. Undefined when the value cannot be stringified. */
export function resolveExposureValue(value: unknown): IExposureValue | undefined {
	return value === undefined || value === null ? UnsetExposure : toExposureValue(value);
}

function toExposureValue(value: unknown): IExposureValue | undefined {
	if (value === null) {
		return undefined;
	}
	switch (typeof value) {
		case 'boolean':
			return { value: String(value), valueType: 'bool' };
		case 'number':
			return Number.isFinite(value) ? { value: String(value), valueType: 'number' } : undefined;
		case 'string':
			return { value, valueType: 'string' };
		case 'object': {
			const json = JSON.stringify(value);
			return json === undefined ? undefined : { value: json, valueType: 'json' };
		}
		default:
			return undefined;
	}
}

/** The assignment context and tracking ID of a read, or of a snapshot that is read later. */
export interface IExposureScope {
	readonly assignmentContext: string;
	readonly trackingId: string | undefined;
}

interface IExperimentExposure {
	readonly flag: string;
	readonly exposure: IExposureValue;
	readonly assignmentContext: string;
}

const MaxAssignmentContexts = 8;
const MaxExposuresPerAssignmentContext = 4096;
const MaxPendingExposures = 1024;
const ExposureDestinations = ['github', 'microsoft'] as const;
type ExposureDestination = typeof ExposureDestinations[number];

/**
 * Sends `exp_exposure` to each destination once per tracking ID, assignment context, flag and value; an unset flag is
 * sent as null. A read made before the tracking ID and assignment context are known is kept by flag name, and sent with
 * the flag's value at the time they are.
 */
export class ExperimentExposureLogger implements IDisposable {
	private readonly _reported = new LRUCache<string, Set<string>>(MaxAssignmentContexts);
	/** The flags read before the tracking ID or assignment context was known, with the tracking ID they were read with. */
	private readonly _pending = new Map<string, string | undefined>();
	private _trackingId: string | undefined;

	/**
	 * @param _getTrackingId The signed-in account's tracking ID, once the telemetry senders attach it.
	 * @param _getAssignmentContext The current TAS assignment context; empty until exposures can be attributed to it.
	 */
	constructor(
		private readonly _telemetryService: Pick<ITelemetryService, 'sendTelemetryEvent'>,
		private readonly _logService: ILogService,
		private readonly _getTrackingId: () => string | undefined,
		private readonly _getAssignmentContext: () => string,
	) { }

	createScope(): IExposureScope {
		return { assignmentContext: this._getAssignmentContext(), trackingId: this._getTrackingId() };
	}

	report(scope: IExposureScope | undefined, flag: string, value: boolean | number | string | undefined): void {
		if (!scope || flag === ExposureGate) {
			return;
		}
		if (!scope.trackingId || !scope.assignmentContext) {
			if (this._pending.size < MaxPendingExposures || this._pending.has(flag)) {
				this._pending.set(flag, scope.trackingId);
			}
			return;
		}
		try {
			// A snapshot taken for another account holds that account's assignment.
			if (this._getTrackingId() !== scope.trackingId) {
				return;
			}
			const exposure = resolveExposureValue(value);
			if (!exposure) {
				this._logService.debug(`Skipped ${ExposureEventName} for "${flag}": its value cannot be stringified`);
				return;
			}
			this._send(scope.trackingId, { flag, exposure, assignmentContext: scope.assignmentContext });
		} catch (error) {
			this._logService.error(error, `Failed to report ${ExposureEventName} for "${flag}"`);
		}
	}

	/**
	 * Sends the pending reads with the flags' current values once the tracking ID and assignment context are known,
	 * if the gate is on then. A read made with another account's tracking ID is dropped.
	 */
	flush(read: (flag: string) => boolean | number | string | undefined): void {
		if (this._pending.size === 0) {
			return;
		}
		const scope = this.createScope();
		if (!scope.trackingId || !scope.assignmentContext) {
			return;
		}
		const pending = [...this._pending];
		this._pending.clear();
		if (read(ExposureGate) !== true) {
			return;
		}
		for (const [flag, trackingId] of pending) {
			if (!trackingId || trackingId === scope.trackingId) {
				this.report(scope, flag, read(flag));
			}
		}
	}

	private _send(trackingId: string, exposure: IExperimentExposure): void {
		if (trackingId !== this._trackingId) {
			this._trackingId = trackingId;
			this._reported.clear();
		}
		let reported = this._reported.get(exposure.assignmentContext);
		if (!reported) {
			reported = new Set();
			this._reported.set(exposure.assignmentContext, reported);
		}
		for (const destination of ExposureDestinations) {
			const key = `${destination}\0${exposure.flag}\0${exposure.exposure.valueType}:${exposure.exposure.value}`;
			if (reported.has(key)) {
				continue;
			}
			if (reported.size >= MaxExposuresPerAssignmentContext) {
				reported.clear();
			}
			// Marked before sending: sending can read flags, and must not report this one again.
			reported.add(key);
			try {
				sendExperimentExposureTelemetry(this._telemetryService, destination, exposure);
			} catch (error) {
				reported.delete(key);
				this._logService.error(error, `Failed to report ${ExposureEventName} for "${exposure.flag}"`);
			}
		}
	}

	dispose(): void {
		this._pending.clear();
		this._reported.clear();
	}
}

function sendExperimentExposureTelemetry(telemetryService: Pick<ITelemetryService, 'sendTelemetryEvent'>, destination: ExposureDestination, exposure: IExperimentExposure): void {
	/* __GDPR__
		"exp_exposure" : {
			"owner": "siddharth-ramesh",
			"comment": "Sent when Copilot reads an ExP treatment variable, once per account, assignment context, flag and value. The exposure event of triggered experiment scorecards.",
			"flag": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The treatment variable that was read." },
			"flag_value": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The value that was read, as a string, or null when it is unset. The GitHub copy of the event names it value." },
			"value_type": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The type of the value: bool, number, string, json or null." },
			"trigger": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "How the exposure was logged. Always automatic." },
			"sdk": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The component that logged the exposure." },
			"sdk_version": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The version of the component that logged the exposure." },
			"surface": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The client the exposure happened in." },
			"abexp.assignmentcontext": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The ExP assignment context the value came from." }
		}
	*/
	const properties: TelemetryEventProperties = {
		flag: new TelemetryTrustedValue(exposure.flag),
		value_type: exposure.exposure.valueType,
		trigger: 'automatic',
		sdk: 'copilot-chat',
		sdk_version: packageJson.version,
		surface: 'vscode',
		[AssignmentContextProperty]: new TelemetryTrustedValue(exposure.assignmentContext),
	};
	const value = new TelemetryTrustedValue(exposure.exposure.value);
	// The GitHub copy uses `value` from the cross-SDK exposure schema. 1DS collapses a property bag that has a
	// `value` key into that one value, so the Microsoft copy names it `flag_value`.
	if (destination === 'github') {
		telemetryService.sendTelemetryEvent(ExposureEventName, { github: true, microsoft: false }, { ...properties, value });
	} else {
		telemetryService.sendTelemetryEvent(ExposureEventName, { github: false, microsoft: true }, { ...properties, flag_value: value });
	}
}
