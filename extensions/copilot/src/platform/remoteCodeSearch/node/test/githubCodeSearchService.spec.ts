/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test } from 'vitest';
import { TelemetryCorrelationId } from '../../../../util/common/telemetryCorrelationId';
import { mock } from '../../../../util/common/test/simpleMock';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../util/common/test/testUtils';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { URI } from '../../../../util/vs/base/common/uri';
import { InstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiationService';
import { ServiceCollection } from '../../../../util/vs/platform/instantiation/common/serviceCollection';
import { IAuthenticationService } from '../../../authentication/common/authentication';
import { EmbeddingType } from '../../../embeddings/common/embeddingsComputer';
import { BaseCAPIClientService, ICAPIClientService } from '../../../endpoint/common/capiClient';
import { NullEnvService } from '../../../env/common/nullEnvService';
import { GithubRepoId } from '../../../git/common/gitService';
import { NullIgnoreService } from '../../../ignore/common/ignoreService';
import { FetchOptions, HeadersImpl, IFetcherService, Response } from '../../../networking/common/fetcherService';
import { NullTelemetryService } from '../../../telemetry/common/nullTelemetryService';
import { ITelemetryService } from '../../../telemetry/common/telemetry';
import { TestLogService } from '../../../testing/common/testLogService';
import { GithubCodeSearchRepo } from '../../../workspaceChunkSearch/node/codeSearch/codeSearchRepo';
import { GithubCodeSearchRepoInfo, GithubCodeSearchService, parseGithubCodeSearchResponse, parseLexicalSearchResponse } from '../../common/githubCodeSearchService';

const repo: GithubCodeSearchRepoInfo = {
	kind: 'repo',
	githubRepoId: new GithubRepoId('old-owner', 'old-name'),
	localRepoRoot: URI.file('/workspace'),
	indexedCommit: 'indexed-commit',
	resolvedRepository: { id: 123, nwo: 'new-owner/new-name' },
};

function semanticResult(id: number | undefined, nwo: string) {
	return {
		chunk: {
			hash: 'hash',
			text: 'const renamed = true;',
			range: { start: 0, end: 21 },
			line_range: { start: 1, end: 1 },
		},
		distance: 0.1,
		location: {
			path: 'file.ts',
			commit_sha: 'indexed-commit',
			ref_name: 'refs/heads/main',
			repo: { id, nwo, url: `https://api.github.com/repos/${nwo}` },
		},
	};
}

describe('GitHub code search repository verification', () => {
	test.each([
		{ id: 123, nwo: 'another-owner/another-name', accepted: true },
		{ id: undefined, nwo: 'NEW-OWNER/NEW-NAME', accepted: true },
		{ id: 456, nwo: 'new-owner/new-name', accepted: false },
		{ id: undefined, nwo: 'old-owner/old-name', accepted: false },
		{ id: 456, nwo: 'unrelated/repo', accepted: false },
	])('verifies renamed repositories by ID or canonical name: $id $nwo', async ({ id, nwo, accepted }) => {
		const semantic = await parseGithubCodeSearchResponse({
			embedding_model: 'test-model',
			results: [semanticResult(id, nwo)],
		}, repo, {}, NullIgnoreService.Instance);
		const lexical = await parseLexicalSearchResponse({
			total_count: 1,
			incomplete_results: false,
			items: [{ path: 'file.ts', repository: { id, full_name: nwo }, score: 1 }],
		}, repo, {}, NullIgnoreService.Instance);
		expect([semantic.chunks.length, lexical.chunks.length]).toEqual(accepted ? [1, 1] : [0, 0]);
	});

	test('still verifies the git remote when no status identity is available', async () => {
		const result = await parseGithubCodeSearchResponse({
			embedding_model: 'test-model',
			results: [semanticResult(123, 'OLD-OWNER/OLD-NAME'), semanticResult(456, 'unrelated/repo')],
		}, { ...repo, resolvedRepository: undefined }, {}, NullIgnoreService.Instance);
		expect(result.chunks.map(chunk => chunk.chunk.text)).toEqual(['const renamed = true;']);
	});
});

describe('GitHub remote indexing', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(fetcher: IFetcherService) {
		const env = new NullEnvService();
		const capi = new class extends BaseCAPIClientService { }(undefined, undefined, fetcher, env);
		const telemetry = new NullTelemetryService();
		const log = new TestLogService();
		const instantiation = disposables.add(new InstantiationService(new ServiceCollection(
			[IFetcherService, fetcher],
			[ICAPIClientService, capi],
			[ITelemetryService, telemetry],
		), true));
		const authentication = new class extends mock<IAuthenticationService>() {
			override async getGitHubSession() {
				return { id: 'test', accessToken: 'test-token', account: { id: 'test', label: 'test' }, scopes: [] };
			}
		}();
		const service = new GithubCodeSearchService(authentication, capi, env, fetcher, NullIgnoreService.Instance, log, telemetry, instantiation);
		return { service, capi, log, telemetry };
	}

	test('searches a renamed repo using the status identity', async () => {
		const fetcher = new class extends mock<IFetcherService>() {
			override makeAbortController() { return new AbortController(); }
			override async fetch(url: string, _options: FetchOptions) {
				if (url.endsWith('/copilot_internal/embeddings_index')) {
					const enterprise = url.startsWith('https://api.second.ghe.com/');
					return Response.fromText(200, '', new HeadersImpl({}), JSON.stringify({
						repository_id: enterprise ? 456 : 123,
						repository_nwo: enterprise ? 'enterprise-owner/new-name' : 'new-owner/new-name',
						semantic_code_search_ok: true,
						semantic_commit_sha: 'indexed-commit',
						semantic_indexing_enabled: true,
					}), 'test-stub');
				}
				if (url === 'https://api.github.com/repositories/123/embeddings/code/search') {
					return Response.fromText(200, '', new HeadersImpl({}), JSON.stringify({
						embedding_model: 'test-model',
						results: [semanticResult(123, 'new-owner/new-name'), semanticResult(456, 'unrelated/repo')],
					}), 'test-stub');
				}
				if (url === 'https://api.second.ghe.com/embeddings/code/search') {
					return Response.fromText(200, '', new HeadersImpl({}), JSON.stringify({
						embedding_model: 'test-model',
						results: [semanticResult(456, 'old-owner/old-name')],
					}), 'test-stub');
				}
				if (url === 'https://api.second.ghe.com/repositories/456/embeddings/code/search') {
					return Response.fromText(200, '', new HeadersImpl({}), JSON.stringify({
						embedding_model: 'test-model',
						results: [semanticResult(456, 'enterprise-owner/new-name')],
					}), 'test-stub');
				}
				throw new Error(`Unexpected request: ${url}`);
			}
		}();
		const { service, capi } = createService(fetcher);
		const telemetry = new TelemetryCorrelationId('test');
		await service.getRemoteIndexState({ silent: true }, repo.githubRepoId, telemetry, CancellationToken.None);
		const result = await service.semanticSearch(
			{ silent: true }, EmbeddingType.text3small_512, { ...repo, resolvedRepository: undefined },
			'find renamed', 10, {}, telemetry, CancellationToken.None,
		);
		capi.updateDomains(undefined, 'https://second.ghe.com');
		const enterpriseRepo = { ...repo, githubRepoId: new GithubRepoId('old-owner', 'old-name', 'second.ghe.com'), resolvedRepository: undefined };
		const beforeStatus = await service.semanticSearch(
			{ silent: true }, EmbeddingType.text3small_512, enterpriseRepo,
			'find renamed', 10, {}, telemetry, CancellationToken.None,
		);
		await service.getRemoteIndexState({ silent: true }, enterpriseRepo.githubRepoId, telemetry, CancellationToken.None);
		const otherHost = await service.semanticSearch(
			{ silent: true }, EmbeddingType.text3small_512, enterpriseRepo,
			'find renamed', 10, {}, telemetry, CancellationToken.None,
		);
		capi.updateDomains(undefined, undefined);
		const publicAgain = await service.semanticSearch(
			{ silent: true }, EmbeddingType.text3small_512, { ...repo, resolvedRepository: undefined },
			'find renamed', 10, {}, telemetry, CancellationToken.None,
		);
		expect([result, beforeStatus, otherHost, publicAgain].map(search => search.chunks.map(chunk => chunk.chunk.text))).toEqual([
			['const renamed = true;'],
			['const renamed = true;'],
			['const renamed = true;'],
			['const renamed = true;'],
		]);
	});

	test('lexical search respects the requested repo even when a status identity is cached', async () => {
		const queries: string[] = [];
		const fetcher = new class extends mock<IFetcherService>() {
			override async fetch(url: string, _options: FetchOptions) {
				if (url.endsWith('/copilot_internal/embeddings_index')) {
					return Response.fromText(200, '', new HeadersImpl({}), JSON.stringify({
						repository_id: 123,
						repository_nwo: 'new-owner/new-name',
						semantic_code_search_ok: true,
						semantic_commit_sha: 'indexed-commit',
					}), 'test-stub');
				}
				const request = new URL(url);
				if (request.pathname === '/search/code') {
					queries.push(request.searchParams.get('q')!);
					return Response.fromText(200, '', new HeadersImpl({}), JSON.stringify({
						total_count: 2,
						incomplete_results: false,
						items: [
							{ path: 'file.ts', repository: { id: 456, full_name: 'old-owner/old-name' }, score: 1 },
							{ path: 'file.ts', repository: { id: 123, full_name: 'new-owner/new-name' }, score: 1 },
						],
					}), 'test-stub');
				}
				throw new Error(`Unexpected request: ${url}`);
			}
		}();
		const { service } = createService(fetcher);
		const telemetry = new TelemetryCorrelationId('test');
		await service.getRemoteIndexState({ silent: true }, repo.githubRepoId, telemetry, CancellationToken.None);
		const requested = await service.lexicalSearch({ silent: true }, { ...repo, localRepoRoot: undefined, resolvedRepository: undefined }, 'find', 10, {}, telemetry, CancellationToken.None);
		const resolved = await service.lexicalSearch({ silent: true }, { ...repo, localRepoRoot: undefined }, 'find', 10, {}, telemetry, CancellationToken.None);
		expect({ queries, paths: [requested, resolved].map(result => result.chunks.map(chunk => chunk.file.path)) }).toEqual({
			queries: ['find repo:old-owner/old-name', 'find repo:new-owner/new-name'],
			paths: [['/old-owner/old-name/file.ts'], ['/new-owner/new-name/file.ts']],
		});
	});

	test.each([
		{ status: 401, body: JSON.stringify({ message: 'Requires authentication' }), reason: 'Requires authentication' },
		{ status: 403, body: JSON.stringify({ message: 'Copilot access is required to index this repository' }), reason: 'Copilot access is required to index this repository' },
		{ status: 401, body: '', reason: undefined },
		{ status: 403, body: '<html>Forbidden</html>', reason: undefined },
	])('surfaces policy guidance for $status with body $body', async ({ status, body, reason }) => {
		const fetcher = new class extends mock<IFetcherService>() {
			override async fetch(_url: string, _options: FetchOptions) {
				return Response.fromText(status, '', new HeadersImpl({}), body, 'test-stub');
			}
		}();
		const { service, log, telemetry } = createService(fetcher);
		const tracked = disposables.add(new GithubCodeSearchRepo(
			{ rootUri: repo.localRepoRoot! }, repo.githubRepoId, { repoId: repo.githubRepoId, fetchUrl: undefined },
			log, service, telemetry,
		));
		await tracked.initialize();
		const result = await tracked.triggerRemoteIndexingOfRepo('manual', new TelemetryCorrelationId('test'));
		expect(result.isError() ? result.err : undefined).toEqual({
			id: 'indexing-not-authorized',
			userMessage: [
				...(reason ? [reason] : []),
				'Remote indexing was denied. An organization or enterprise policy may be blocking indexing. Ask your administrator to check your Copilot access and policies.',
			].join('\n\n'),
		});
	});
});
