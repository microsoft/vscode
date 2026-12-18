/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vObj, vString } from '../../../../../base/common/validation.js';
import { isValidAssignmentContext } from '../../../../telemetry/common/assignmentContext.js';

/**
 * Common telemetry property under which CAPI's secondary experiment assignment
 * context is attached to both Agent Host and connected workbench events.
 */
export const SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY = 'secondary.assignmentcontext';

// __GDPR__COMMON__ "secondary.assignmentcontext" : { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Secondary experiment assignment context assigned by CAPI during Copilot model calls." }

/**
 * In `initialize` and `reconnect` result `_meta`, the host's latest valid
 * secondary experiment assignment context so connecting/reconnecting clients
 * receive the current value without missing earlier updates.
 */
export const AgentHostSecondaryAssignmentContextMetaKey = 'vscode.secondaryAssignmentContext';

/**
 * Host → client notification carrying an updated secondary experiment
 * assignment context observed by the Agent Host.
 */
export const SecondaryAssignmentContextChangedNotification = 'vscode/secondaryAssignmentContextChanged';

export interface ISecondaryAssignmentContextChangedParams {
	readonly assignmentContext: string;
}

const secondaryAssignmentContextChangedParamsValidator = vObj({ assignmentContext: vString() });

/** Validates a non-empty secondary assignment context (`name:value` entries separated by `;`), rejecting whitespace, paths, URLs, and emails. */
export function readValidSecondaryAssignmentContext(value: unknown): string | undefined {
	return typeof value === 'string' && isValidAssignmentContext(value) && !/[\s@/\\]/.test(value) ? value : undefined;
}

export function getAgentHostSecondaryAssignmentContextMeta(assignmentContext: string | undefined): { readonly [AgentHostSecondaryAssignmentContextMetaKey]?: string } {
	const valid = readValidSecondaryAssignmentContext(assignmentContext);
	return valid !== undefined ? { [AgentHostSecondaryAssignmentContextMetaKey]: valid } : {};
}

export function readAgentHostSecondaryAssignmentContext(result: unknown): string | undefined {
	if (!result || typeof result !== 'object') {
		return undefined;
	}
	const meta = (result as { readonly _meta?: unknown })._meta;
	if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
		return undefined;
	}
	return readValidSecondaryAssignmentContext((meta as Readonly<Record<string, unknown>>)[AgentHostSecondaryAssignmentContextMetaKey]);
}

export function readSecondaryAssignmentContextChangedParams(params: unknown): string | undefined {
	return readValidSecondaryAssignmentContext(secondaryAssignmentContextChangedParamsValidator.validate(params).content?.assignmentContext);
}
