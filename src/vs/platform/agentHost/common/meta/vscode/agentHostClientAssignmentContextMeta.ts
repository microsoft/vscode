/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vObj, vString } from '../../../../../base/common/validation.js';
import { isValidAssignmentContext } from '../../../../telemetry/common/assignmentContext.js';
import type { InitializeParams, InitializeResult, ReconnectParams } from '../../state/protocol/common/commands.js';

/**
 * In `initialize` and `reconnect` params, the client's experiment assignment context, which
 * the host puts on the telemetry events that client initiates. The host confirms with `true`
 * in its initialize result that it accepts the context and its updates.
 */
export const AgentHostClientAssignmentContextMetaKey = 'vscode.clientAssignmentContext';

/**
 * Client → host notification with the client's updated assignment context; sent only to hosts
 * that confirmed {@link AgentHostClientAssignmentContextMetaKey} in their initialize result.
 */
export const ClientAssignmentContextChangedNotification = 'vscode/clientAssignmentContextChanged';

export interface IClientAssignmentContextChangedParams {
	readonly assignmentContext: string;
}

const clientAssignmentContextChangedParamsValidator = vObj({ assignmentContext: vString() });

/** Validates a client-supplied assignment context: an empty context or `name:value` entries. */
function readValidAssignmentContext(value: unknown): string | undefined {
	return typeof value === 'string' && (value === '' || isValidAssignmentContext(value)) ? value : undefined;
}

export function withAgentHostClientAssignmentContext(meta: Record<string, unknown>, assignmentContext: string | undefined): Record<string, unknown> {
	return assignmentContext === undefined ? meta : { ...meta, [AgentHostClientAssignmentContextMetaKey]: assignmentContext };
}

export function readAgentHostClientAssignmentContext(params: Pick<InitializeParams | ReconnectParams, '_meta'> | undefined): string | undefined {
	return readValidAssignmentContext(params?._meta?.[AgentHostClientAssignmentContextMetaKey]);
}

export function readClientAssignmentContextChangedParams(params: unknown): string | undefined {
	return readValidAssignmentContext(clientAssignmentContextChangedParamsValidator.validate(params).content?.assignmentContext);
}

/** Whether the host accepts the client's assignment context and its updates. */
export function servesAgentHostClientAssignmentContext(result: InitializeResult | undefined): boolean {
	return result?._meta?.[AgentHostClientAssignmentContextMetaKey] === true;
}
