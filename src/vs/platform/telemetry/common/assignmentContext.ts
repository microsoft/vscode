/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The common property by which ExP attributes an event to experiment arms. */
export const ASSIGNMENT_CONTEXT_TELEMETRY_PROPERTY = 'abexp.assignmentcontext';

/**
 * Carries an event's own assignment context on its data. It is a symbol rather than an event
 * property because {@link ASSIGNMENT_CONTEXT_TELEMETRY_PROPERTY} is declared as a common property,
 * which an event must not declare again. Spreads copy it, while property enumeration, JSON and
 * telemetry cleaning skip it, so event data reused for other telemetry does not leak it.
 */
const assignmentContextKey = Symbol('assignmentContext');

/**
 * Event data that attributes an event to the assignment context of the client or window it
 * belongs to, instead of the telemetry service's. Spread it into the event data.
 */
export function toAssignmentContextTelemetry(assignmentContext: string | undefined): object {
	return assignmentContext !== undefined ? { [assignmentContextKey]: assignmentContext } : {};
}

/**
 * Reads the assignment context that {@link toAssignmentContextTelemetry} put on event data.
 */
export function readAssignmentContextTelemetry(data: unknown): string | undefined {
	const value = typeof data === 'object' && data !== null ? (data as { readonly [assignmentContextKey]?: unknown })[assignmentContextKey] : undefined;
	return typeof value === 'string' ? value : undefined;
}

const MAX_ASSIGNMENT_CONTEXT_LENGTH = 8 * 1024;
const ASSIGNMENT_CONTEXT_ENTRY_PATTERN = /^[^:;\s\x00-\x1F\x7F]+:[^;\x00-\x1F\x7F]+$/;

/**
 * Validates an experiment assignment context before it is trusted onto telemetry events.
 */
export function isValidAssignmentContext(value: string): boolean {
	if (value.length === 0 || value.length > MAX_ASSIGNMENT_CONTEXT_LENGTH) {
		return false;
	}

	const entries = value.endsWith(';') ? value.slice(0, -1).split(';') : value.split(';');
	return entries.length > 0 && entries.every(entry => ASSIGNMENT_CONTEXT_ENTRY_PATTERN.test(entry));
}
