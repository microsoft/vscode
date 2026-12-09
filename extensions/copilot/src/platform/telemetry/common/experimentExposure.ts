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

export type ExposureAccount = { readonly signedIn: true; readonly trackingId: string } | { readonly signedIn: false };

/** The exposure gates, assignment context and account of a read, or of a snapshot that is read later. */
export interface IExposureScope {
	readonly assignmentContext: string;
	readonly includeUnset: boolean;
	/** Undefined when sign-in had not settled. */
	readonly account: ExposureAccount | undefined;
}

export interface IExperimentExposure {
	readonly flag: string;
	readonly exposure: IExposureValue;
	readonly assignmentContext: string;
	readonly account: ExposureAccount;
}

interface IExposureRead extends Omit<IExperimentExposure, 'account'> {
	readonly scopeAccount: ExposureAccount | undefined;
}

function accountKey(account: ExposureAccount): string {
	return account.signedIn ? `tid:${account.trackingId}` : 'signedOut';
}

const MaxAssignmentContexts = 8;
const MaxExposuresPerAssignmentContext = 4096;
const MaxPendingExposures = 1024;

/**
 * Sends `exp_exposure` once per account, assignment context, flag and value.
 */
export class ExperimentExposureLogger {
	private readonly _reported = new LRUCache<string, Set<string>>(MaxAssignmentContexts);
	private readonly _pending = new Map<string, IExposureRead>();
	private _account: string | undefined;

	/**
	 * @param _getAccount Returns undefined until sign-in settles.
	 * @param _getAssignmentContext The current TAS assignment context; empty until it loads.
	 */
	constructor(
		private readonly _telemetryService: Pick<ITelemetryService, 'sendTelemetryEvent'>,
		private readonly _logService: ILogService,
		private readonly _getAccount: () => ExposureAccount | undefined,
		private readonly _getAssignmentContext: () => string,
	) { }

	createScope(includeUnset: boolean): IExposureScope {
		return { assignmentContext: this._getAssignmentContext(), includeUnset, account: this._getAccount() };
	}

	report(scope: IExposureScope | undefined, flag: string, value: boolean | number | string | undefined): void {
		if (!scope || isExposureGate(flag)) {
			return;
		}
		try {
			const exposure = value === undefined || value === null ? (scope.includeUnset ? UnsetExposure : undefined) : toExposureValue(value);
			if (!exposure) {
				if (value !== undefined && value !== null) {
					this._logService.debug(`Skipped ${ExposureEventName} for "${flag}": its value cannot be stringified`);
				}
				return;
			}
			const read: IExposureRead = { flag, exposure, assignmentContext: scope.assignmentContext, scopeAccount: scope.account };
			const account = this._getAccount();
			if (account) {
				this._flushPending(account);
			}
			if (!account || !this._deliver(read, account)) {
				// Flags are often read only once, before sign-in settles, so keep the read until it does.
				const key = `${read.scopeAccount ? accountKey(read.scopeAccount) : ''}\0${read.assignmentContext}\0${flag}\0${exposure.valueType}:${exposure.value}`;
				if (this._pending.size < MaxPendingExposures || this._pending.has(key)) {
					this._pending.set(key, read);
				}
			}
		} catch (error) {
			this._logService.error(error, `Failed to report ${ExposureEventName} for "${flag}"`);
		}
	}

	/** Sends reads made before sign-in settled, once it has and its assignment has loaded. */
	flushPending(): void {
		if (this._pending.size === 0) {
			return;
		}
		try {
			const account = this._getAccount();
			if (account) {
				this._flushPending(account);
			}
		} catch (error) {
			this._logService.error(error, `Failed to report pending ${ExposureEventName} events`);
		}
	}

	private _flushPending(account: ExposureAccount): void {
		if (this._pending.size === 0) {
			return;
		}
		const pending = [...this._pending];
		this._pending.clear();
		for (const [key, read] of pending) {
			if (!this._deliver(read, account)) {
				this._pending.set(key, read);
			}
		}
	}

	/** Sends the read for the account, or drops it if it can't be attributed to it. Returns false to keep it. */
	private _deliver(read: IExposureRead, account: ExposureAccount): boolean {
		if (read.scopeAccount) {
			// A snapshot taken for another account (or before signing in or out) holds that account's assignment.
			if (accountKey(read.scopeAccount) === accountKey(account)) {
				this._send({ flag: read.flag, exposure: read.exposure, assignmentContext: read.assignmentContext, account });
			}
			return true;
		}
		const assignmentContext = this._getAssignmentContext();
		if (!assignmentContext) {
			return false;
		}
		// A read from another assignment (e.g. one cached for another account) can't be attributed to this account.
		if (read.assignmentContext === assignmentContext) {
			this._send({ flag: read.flag, exposure: read.exposure, assignmentContext: read.assignmentContext, account });
		}
		return true;
	}

	private _send(exposure: IExperimentExposure): void {
		const account = accountKey(exposure.account);
		if (account !== this._account) {
			this._account = account;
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
		sendExperimentExposureTelemetry(this._telemetryService, exposure);
	}
}

export function sendExperimentExposureTelemetry(telemetryService: Pick<ITelemetryService, 'sendTelemetryEvent'>, exposure: IExperimentExposure): void {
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
	if (exposure.account.signedIn) {
		telemetryService.sendTelemetryEvent(ExposureEventName, { github: true, microsoft: false }, { ...properties, value });
	}
	// 1DS collapses a property bag that has a `value` key into that one value, so the Microsoft copy renames it.
	// When signed out, the Microsoft sender would otherwise add the tracking ID cached from the last signed-in account.
	telemetryService.sendTelemetryEvent(ExposureEventName, { github: false, microsoft: true }, { ...properties, flag_value: value, ...(exposure.account.signedIn ? {} : { 'common.tid': '' }) });
}
