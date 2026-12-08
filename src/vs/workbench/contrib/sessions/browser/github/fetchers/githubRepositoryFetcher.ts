/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { isDefined } from '../../../../../../base/common/types.js';
import { IGitHubAccountClient } from '../../../../../../platform/github/common/account/account.js';
import { Repository } from '../../../../../../platform/github/common/core/repositories.js';
import { RepositorySearchItem } from '../../../../../../platform/github/common/core/search.js';
import { IGitHubRepository } from '../../../common/github/types.js';
import { GitHubApiClient } from '../../../../../services/github/browser/githubApiClient.js';

const PULL_REQUEST_SEARCH_TIMEOUT_MS = 5_000;

export class GitHubRepositoryFetcher {
	constructor(private readonly client: GitHubApiClient) { }

	getRepositories(query: string, token: CancellationToken): Promise<readonly IGitHubRepository[]> {
		return this.client.withClient(async (client, cancellationToken) => {
			if (query.trim()) {
				const [user, organizations] = await Promise.all([
					client.users.getAuthenticated(cancellationToken, { caller: 'githubRepositoryFetcher' }),
					client.organizations.listForAuthenticatedUser(cancellationToken, { caller: 'githubRepositoryFetcher', query: { per_page: 100 } }),
				]);
				const scope = [`user:${user.login}`, ...organizations.map(organization => `org:${organization.login}`)].join(' ');
				const response = await client.search.repositories(`${query.trim()} in:name fork:true ${scope}`, cancellationToken, {
					caller: 'githubRepositoryFetcher',
					query: { sort: 'updated', per_page: 100 },
				});
				return response.items.map(toGitHubRepository);
			}
			const [repositories, pullRequestRepositories] = await Promise.all([
				client.repositories.listForAuthenticatedUser(cancellationToken, {
					caller: 'githubRepositoryFetcher',
					query: { per_page: 100, sort: 'updated', affiliation: 'owner,collaborator,organization_member' },
				}),
				this.getRecentPullRequestRepositories(client, cancellationToken),
			]);
			return rankFirst(repositories.map(toGitHubRepository), pullRequestRepositories);
		}, token);
	}

	/**
	 * Full names of the repositories the viewer recently opened pull requests in,
	 * most recent first. Organization membership alone lists many repositories
	 * someone else changed, so this is what tells the viewer's own work apart.
	 * Best effort: search has a far lower rate limit than listing repositories,
	 * so a short deadline keeps a cooling-down search quota from holding up the list.
	 */
	private async getRecentPullRequestRepositories(client: IGitHubAccountClient, cancellationToken: CancellationToken): Promise<readonly string[]> {
		try {
			const page = await client.search.issuesAndPullRequests('is:pr author:@me', cancellationToken, {
				caller: 'githubRepositoryFetcher',
				deadline: Date.now() + PULL_REQUEST_SEARCH_TIMEOUT_MS,
				query: { sort: 'updated', order: 'desc', per_page: 100 },
			});
			return page.items.map(item => /\/repos\/(?<fullName>[^/]+\/[^/]+)$/.exec(item.repository_url)?.groups?.fullName).filter(isDefined);
		} catch (error) {
			if (cancellationToken.isCancellationRequested) {
				throw error;
			}
			return [];
		}
	}
}

/** Moves the repositories named in `first` to the front, in that order, keeping the rest in their given order. */
function rankFirst(repositories: readonly IGitHubRepository[], first: readonly string[]): readonly IGitHubRepository[] {
	const byName = new Map(repositories.map(repository => [repository.fullName.toLowerCase(), repository]));
	const front = new Set<IGitHubRepository>();
	for (const fullName of first) {
		const repository = byName.get(fullName.toLowerCase());
		if (repository) {
			front.add(repository);
		}
	}
	return [...front, ...repositories.filter(repository => !front.has(repository))];
}

function toGitHubRepository(repository: Repository | RepositorySearchItem): IGitHubRepository {
	return {
		owner: repository.owner?.login ?? repository.full_name.split('/')[0],
		name: repository.name,
		fullName: repository.full_name,
		defaultBranch: repository.default_branch,
		isPrivate: repository.private,
		description: repository.description ?? '',
	};
}
