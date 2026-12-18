/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IAgentModelInfo } from '../../common/agent.js';

/** Prefer an exact model ID over a display name; callers handle ambiguity. */
export function matchServerToolModels(reference: string, models: readonly IAgentModelInfo[]): readonly IAgentModelInfo[] {
	const idMatches = models.filter(model => model.id === reference);
	return idMatches.length > 0 ? idMatches : models.filter(model => model.name === reference);
}
