/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';

export const enum GitHubItemPicker {
	Issue = 'github.copilot.chat.cloudSessions.openIssue',
	PullRequest = 'github.copilot.chat.cloudSessions.openPullRequest',
}

interface IGitHubItemSelection {
	readonly repoId: string;
	readonly url: string;
	readonly label: string;
}

/** Opens the same searchable issue or pull request picker used to attach GitHub context to a session. */
export function pickGitHubItem(commands: ICommandService, picker: GitHubItemPicker, repository: string | URI, scope?: 'assignedToMe'): Promise<IGitHubItemSelection | undefined> {
	return commands.executeCommand<IGitHubItemSelection | undefined>(picker, repository, scope);
}
