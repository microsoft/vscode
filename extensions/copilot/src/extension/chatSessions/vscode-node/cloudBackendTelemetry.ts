/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { GenAiMetrics } from '../../../platform/otel/common/genAiMetrics';
import { IOTelService } from '../../../platform/otel/common/otelService';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry';
import { LRUCache } from '../../../util/vs/base/common/map';

type CloudTaskOrigin = 'automation' | 'regular' | 'unknown';
type CloudTaskEntryPoint = 'automationHistory' | 'sessionsList' | 'other';
type CloudTaskOutcome = 'attempted' | 'loaded' | 'partial' | 'accepted' | 'failed' | 'cancelled';

interface CloudTaskAttribution {
	taskOrigin: CloudTaskOrigin;
	entryPoint: CloudTaskEntryPoint;
}

/** Window-local attribution for existing tasks. Never publish task keys. */
export class CloudTaskTelemetry {
	private readonly tasks = new LRUCache<string, CloudTaskAttribution>(50);

	constructor(private readonly telemetry: ITelemetryService) { }

	clear(): void {
		this.tasks.clear();
	}

	forTask(taskId: string | undefined): CloudTaskAttribution {
		const cached = taskId ? this.tasks.get(taskId) : undefined;
		if (cached) {
			return cached;
		}
		const attribution: CloudTaskAttribution = { taskOrigin: 'unknown', entryPoint: 'other' };
		if (taskId) {
			this.tasks.set(taskId, attribution);
		}
		return attribution;
	}

	begin(taskId: string | undefined, operation: 'open' | 'reply'): (outcome: Exclude<CloudTaskOutcome, 'attempted'>) => void {
		// Detail reads can fill in origin during the operation, but a subsequent open of the
		// same task must not relabel this attempt. Cleared/evicted slots stay detached.
		const attribution = this.forTask(taskId);
		const { entryPoint } = attribution;
		const send = (outcome: CloudTaskOutcome) => {
			/* __GDPR__
				"copilotcloud.chat.taskOperation" : {
					"owner": "osortega",
					"comment": "Measures existing task history loads and text replies handled by the Cloud extension.",
					"handler": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Implementation serving the conversation (extension)." },
					"entryPoint": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Last explicitly attributed open in this window: automationHistory, sessionsList, or other (including unknown)." },
					"taskOrigin": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Automation or regular from a successful task detail read, or unknown." },
					"operation": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Existing task history load (open) or text steer (reply)." },
					"outcome": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Attempted, loaded, partial history, accepted steer, failed, or cancelled. Accepted is the write acknowledgement, not subsequent progress." }
				}
			*/
			this.telemetry.sendMSFTTelemetryEvent('copilotcloud.chat.taskOperation', {
				handler: 'extension', operation, outcome, entryPoint, taskOrigin: attribution.taskOrigin,
			});
		};
		send('attempted');
		let finished = false;
		return outcome => {
			if (!finished) {
				finished = true;
				send(outcome);
			}
		};
	}
}

export type CloudBackendOutcome = 'success' | 'failure';

export type CloudBackendOperation =
	| 'createSession'
	| 'fetchSessionList'
	| 'fetchContent'
	| 'fetchEvents'
	| 'followUp'
	| 'createPullRequest';

const MAX_ERROR_MESSAGE_LENGTH = 300;

export interface ICloudBackendInstrumentation {
	sessionCreated(outcome: CloudBackendOutcome, durationMs: number, error?: unknown): void;
	followUp(outcome: CloudBackendOutcome, error?: unknown): void;
	operationFailed(operation: CloudBackendOperation, error: unknown, status?: number): void;
}

function cloudHttpStatus(error: unknown, status?: number): number | undefined {
	if (typeof status === 'number') {
		return status;
	}
	const ducked = (error && typeof error === 'object' && 'status' in error)
		? (error as { status?: unknown }).status
		: undefined;
	return typeof ducked === 'number' ? ducked : undefined;
}

export function cloudErrorType(error: unknown, status?: number): string {
	const resolvedStatus = cloudHttpStatus(error, status);
	if (typeof resolvedStatus === 'number') {
		return `http_${resolvedStatus}`;
	}
	if (error instanceof Error) {
		return error.name || 'Error';
	}
	return 'unknown';
}

function errorMessageOf(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.length > MAX_ERROR_MESSAGE_LENGTH ? message.slice(0, MAX_ERROR_MESSAGE_LENGTH) : message;
}

export class CloudBackendInstrumentation implements ICloudBackendInstrumentation {

	constructor(
		private readonly _telemetryService: ITelemetryService,
		private readonly _otelService: IOTelService,
	) { }

	sessionCreated(outcome: CloudBackendOutcome, durationMs: number, error?: unknown): void {
		if (outcome === 'failure') {
			/* __GDPR__
				"copilotcloud.chat.sessionCreate" : {
					"owner": "osortega",
					"comment": "Cloud agent task creation outcome.",
					"outcome": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Whether task creation succeeded or failed." },
					"errorType": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Low-cardinality error classifier (e.g. http_500) when creation failed." },
					"errorMessage": { "classification": "CallstackOrException", "purpose": "PerformanceAndHealth", "comment": "Error message when creation failed." },
					"durationMs": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Time in milliseconds from create attempt to success or failure." }
				}
			*/
			this._telemetryService.sendMSFTTelemetryErrorEvent('copilotcloud.chat.sessionCreate', {
				outcome,
				errorType: cloudErrorType(error),
				errorMessage: errorMessageOf(error),
			}, { durationMs });
		} else {
			/* __GDPR__
				"copilotcloud.chat.sessionCreate" : {
					"owner": "osortega",
					"comment": "Cloud agent task creation outcome.",
					"outcome": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Whether task creation succeeded or failed." },
					"durationMs": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Time in milliseconds from create attempt to success or failure." }
				}
			*/
			this._telemetryService.sendMSFTTelemetryEvent('copilotcloud.chat.sessionCreate', { outcome }, { durationMs });
		}
		GenAiMetrics.recordCloudOperation(this._otelService, 'createSession', outcome === 'success', durationMs);
	}

	followUp(outcome: CloudBackendOutcome, error?: unknown): void {
		if (outcome === 'failure') {
			/* __GDPR__
				"copilotcloud.chat.followup" : {
					"owner": "osortega",
					"comment": "Cloud agent steer outcome.",
					"outcome": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Whether the follow-up succeeded or failed." },
					"errorType": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Low-cardinality error classifier when the follow-up failed." },
					"errorMessage": { "classification": "CallstackOrException", "purpose": "PerformanceAndHealth", "comment": "Error message when the follow-up failed." }
				}
			*/
			this._telemetryService.sendMSFTTelemetryErrorEvent('copilotcloud.chat.followup', {
				outcome,
				errorType: cloudErrorType(error),
				errorMessage: errorMessageOf(error),
			});
		} else {
			/* __GDPR__
				"copilotcloud.chat.followup" : {
					"owner": "osortega",
					"comment": "Cloud agent steer outcome.",
					"outcome": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Whether the follow-up succeeded or failed." }
				}
			*/
			this._telemetryService.sendMSFTTelemetryEvent('copilotcloud.chat.followup', { outcome });
		}
		GenAiMetrics.recordCloudOperation(this._otelService, 'followUp', outcome === 'success');
	}

	operationFailed(operation: CloudBackendOperation, error: unknown, status?: number): void {
		const resolvedStatus = cloudHttpStatus(error, status);
		const errorType = cloudErrorType(error, resolvedStatus);
		/* __GDPR__
			"copilotcloud.chat.operationError" : {
				"owner": "osortega",
				"comment": "A cloud agent task operation failed.",
				"operation": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "The task operation that failed (e.g. fetchSessionList, createPullRequest)." },
				"errorType": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Low-cardinality error classifier (e.g. http_500)." },
				"errorMessage": { "classification": "CallstackOrException", "purpose": "PerformanceAndHealth", "comment": "The error message." },
				"status": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "HTTP status code when known." }
			}
		*/
		this._telemetryService.sendMSFTTelemetryErrorEvent('copilotcloud.chat.operationError', {
			operation,
			errorType,
			errorMessage: errorMessageOf(error),
		}, resolvedStatus !== undefined ? { status: resolvedStatus } : undefined);
		GenAiMetrics.incrementCloudError(this._otelService, operation, errorType);
	}
}

export const NullCloudBackendInstrumentation: ICloudBackendInstrumentation = {
	sessionCreated() { },
	followUp() { },
	operationFailed() { },
};
