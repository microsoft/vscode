/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equalsIgnoreCase } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';

export interface IGitHubRemoteInfo {
	readonly owner: string;
	readonly repo: string;
}

const DEFAULT_GITHUB_HOSTS = ['github.com', 'www.github.com'];

export function getGitHubRepositoryFromRemoteUrl(remoteUrl: string, supportedHosts: readonly string[] = DEFAULT_GITHUB_HOSTS): IGitHubRemoteInfo | undefined {
	const remote = parseRemoteUrl(remoteUrl);
	if (!remote) {
		return undefined;
	}
	const host = equalsIgnoreCase(remote.scheme, 'ssh') ? remote.host : remote.rawHost;
	if (!supportedHosts.map(normalizeHost).some(supportedHost => equalsIgnoreCase(host, supportedHost))) {
		return undefined;
	}
	const segments = remote.path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '').split('/');
	return segments.length === 2 && segments[0] && segments[1]
		? { owner: segments[0], repo: segments[1] }
		: undefined;
}

function normalizeHost(host: string): string {
	return host.trim().replace(/:\d+$/, '');
}

function parseRemoteUrl(fetchUrl: string): { scheme: string; host: string; rawHost: string; path: string } | undefined {
	fetchUrl = fetchUrl.trim();
	try {
		// Normalize git shorthand syntax (git@github.com:user/repo.git) into an explicit ssh:// url
		// See https://git-scm.com/docs/git-clone/2.35.0#_git_urls
		if (/^[\w\d\-]+@/i.test(fetchUrl)) {
			const parts = fetchUrl.split(':');
			if (parts.length !== 2) {
				return undefined;
			}
			fetchUrl = 'ssh://' + parts[0] + '/' + parts[1];
		}

		const repoUrl = URI.parse(fetchUrl);
		const authority = repoUrl.authority;
		const path = repoUrl.path;
		if (!(equalsIgnoreCase(repoUrl.scheme, 'ssh') || equalsIgnoreCase(repoUrl.scheme, 'https') || equalsIgnoreCase(repoUrl.scheme, 'http'))) {
			return;
		}

		const splitAuthority = authority.split('@');
		if (splitAuthority.length > 2) { // Invalid, too many @ symbols
			return undefined;
		}

		const extractedHost = splitAuthority.at(-1);
		if (!extractedHost) {
			return;
		}

		const rawHost = extractedHost
			.toLowerCase()
			.replace(/:\d+$/, ''); // Remove optional port

		const normalizedHost = rawHost
			.replace(/^[\w\-]+-/, '') // Remove common ssh syntax: abc-github.com
			.replace(/-[\w\-]+$/, '');// Remove common ssh syntax: github.com-abc

		return { scheme: repoUrl.scheme, host: normalizedHost, rawHost, path: path };
	} catch (err) {
		return undefined;
	}
}
