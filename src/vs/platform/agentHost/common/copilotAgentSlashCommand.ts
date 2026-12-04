/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseLeadingSlashCommand } from './agentHostSlashCommand.js';

/** Returns the name given to `/agent`, an empty string without one, or undefined for another command. */
export function parseCopilotAgentSlashCommand(input: string): string | undefined {
	const command = parseLeadingSlashCommand(input.trimStart());
	return command?.command.toLowerCase() === 'agent' ? command.rest : undefined;
}
