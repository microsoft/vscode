/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { InitializeResult } from '../../state/protocol/common/commands.js';

export const AgentHostWindowedChatHistoryCapability = 'vscode.windowedChatHistory';

/** Older hosts decline windowed delivery whenever the client requests a history view. */
export function supportsWindowedChatHistory(result: InitializeResult | undefined): boolean {
	return result?._meta?.[AgentHostWindowedChatHistoryCapability] === true;
}
