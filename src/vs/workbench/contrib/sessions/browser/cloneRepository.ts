/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isCancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDefaultAccountService } from '../../../../platform/defaultAccount/common/defaultAccount.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';

/**
 * Clones an `owner/repo` repository from the GitHub host of the default account, which is not github.com for GitHub Enterprise.
 */
export async function cloneGitHubRepository(commandService: ICommandService, notificationService: INotificationService, defaultAccountService: IDefaultAccountService, repositoryId: string): Promise<URI | undefined> {
	const url = defaultAccountService.resolveGitHubUrl(`${repositoryId}.git`);
	if (!url) {
		notificationService.error(localize('cloneRepository.enterpriseUrlUnavailable', "The GitHub Enterprise URL is unavailable. Sign in and try again."));
		return undefined;
	}
	return cloneRepository(commandService, notificationService, url);
}

export async function cloneRepository(commandService: ICommandService, notificationService: INotificationService, url: string): Promise<URI | undefined> {
	try {
		const repositoryPath = await commandService.executeCommand<string>(
			'git.clone',
			url,
			undefined,
			{ postCloneAction: 'none', returnRepositoryPath: true },
		);
		if (repositoryPath?.endsWith('.code-workspace')) {
			notificationService.error(localize('cloneRepository.workspaceFile', "The selected clone is a workspace file. Choose the repository again to select a repository folder."));
			return undefined;
		}
		return repositoryPath ? URI.file(repositoryPath) : undefined;
	} catch (error) {
		if (!isCancellationError(error)) {
			notificationService.error(error);
		}
		return undefined;
	}
}
