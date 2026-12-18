/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { InitializeParams, ReconnectParams } from '../../state/protocol/common/commands.js';

/** A client that answers `vscode/listRecentFolders` with the folders it recently used on this host. */
export const AgentHostClientRecentFoldersCapabilityMetaKey = 'vscode.recentFolders';

export function supportsAgentHostClientRecentFolders(params: InitializeParams | ReconnectParams): boolean {
	return params._meta?.[AgentHostClientRecentFoldersCapabilityMetaKey] === true;
}
