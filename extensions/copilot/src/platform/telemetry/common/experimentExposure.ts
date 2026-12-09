/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LRUCache } from '../../../util/vs/base/common/map';
import { packageJson } from '../../env/common/packagejson';
import { ILogService } from '../../log/common/logService';
import { ITelemetryService, TelemetryEventProperties, TelemetryTrustedValue } from './telemetry';

export const ExposureEventName = 'exp_exposure';
export const ExposureGate = 'copilotexpexposureevents';
export const NullExposureGate = 'copilotexpnullexposureevents';

export interface IExposureValue {
	readonly value: string;
	readonly valueType: 'bool' | 'number' | 'string' | 'json' | 'null';
}

export const UnsetExposure: IExposureValue = { value: 'null', valueType: 'null' };

export function isExposureGate(name: string): boolean {
	return name === ExposureGate || name === NullExposureGate;
}

export function toExposureValue(value: unknown): IExposureValue | undefined {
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

/** The exposure gates, assignment context and tracking ID of a read, or of a snapshot that is read later. */
export interface IExposureScope {
	readonly assignmentContext: string;
	readonly includeUnset: boolean;
	readonly trackingId: string | undefined;
}

interface IExperimentExposure {
	readonly flag: string;
	readonly exposure: IExposureValue;
	readonly assignmentContext: string;
}

const MaxAssignmentContexts = 8;
const MaxExposuresPerAssignmentContext = 4096;

/**
 * Sends `exp_exposure` once per tracking ID, assignment context, flag and value.
 * A read without a tracking ID or assignment context is dropped, not sent later.
 */
export class ExperimentExposureLogger {
	private readonly _reported = new LRUCache<string, Set<string>>(MaxAssignmentContexts);
	private _trackingId: string | undefined;

	/**
	 * @param _getTrackingId The signed-in account's tracking ID, once the telemetry senders attach it.
	 * @param _getAssignmentContext The current TAS assignment context; empty until it loads.
	 */
	constructor(
		private readonly _telemetryService: Pick<ITelemetryService, 'sendTelemetryEvent'>,
		private readonly _logService: ILogService,
		private readonly _getTrackingId: () => string | undefined,
		private readonly _getAssignmentContext: () => string,
	) { }

	createScope(includeUnset: boolean): IExposureScope {
		return { assignmentContext: this._getAssignmentContext(), includeUnset, trackingId: this._getTrackingId() };
	}

	report(scope: IExposureScope | undefined, flag: string, value: boolean | number | string | undefined): void {
		if (!scope?.trackingId || !scope.assignmentContext || isExposureGate(flag)) {
			return;
		}
		try {
			// A snapshot taken for another account holds that account's assignment.
			if (this._getTrackingId() !== scope.trackingId) {
				return;
			}
			const exposure = value === undefined || value === null ? (scope.includeUnset ? UnsetExposure : undefined) : toExposureValue(value);
			if (!exposure) {
				if (value !== undefined && value !== null) {
					this._logService.debug(`Skipped ${ExposureEventName} for "${flag}": its value cannot be stringified`);
				}
				return;
			}
			this._send(scope.trackingId, { flag, exposure, assignmentContext: scope.assignmentContext });
		} catch (error) {
			this._logService.error(error, `Failed to report ${ExposureEventName} for "${flag}"`);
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
		const key = `${exposure.flag}\0${exposure.exposure.valueType}:${exposure.exposure.value}`;
		if (reported.has(key)) {
			return;
		}
		if (reported.size >= MaxExposuresPerAssignmentContext) {
			reported.clear();
		}
		// Marked before sending: sending can read flags, and must not report this one again.
		reported.add(key);
		try {
			sendExperimentExposureTelemetry(this._telemetryService, exposure);
		} catch (error) {
			reported.delete(key);
			throw error;
		}
	}
}

function sendExperimentExposureTelemetry(telemetryService: Pick<ITelemetryService, 'sendTelemetryEvent'>, exposure: IExperimentExposure): void {
	/* __GDPR__
		"exp_exposure" : {
			"owner": "siddharth-ramesh",
			"comment": "Sent when an ExP treatment variable controls Copilot's behavior, once per account, assignment context, flag and value. The exposure event of triggered experiment scorecards.",
			"flag": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The treatment variable that was read." },
			"flag_value": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The value that was read, as a string, or null when it is unset. Named value in the GitHub copy." },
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
		'abexp.assignmentcontext': new TelemetryTrustedValue(exposure.assignmentContext),
	};
	const value = new TelemetryTrustedValue(exposure.exposure.value);
	telemetryService.sendTelemetryEvent(ExposureEventName, { github: true, microsoft: false }, { ...properties, value });
	// 1DS collapses a property bag that has a `value` key into that one value, so the Microsoft copy renames it.
	telemetryService.sendTelemetryEvent(ExposureEventName, { github: false, microsoft: true }, { ...properties, flag_value: value });
}
