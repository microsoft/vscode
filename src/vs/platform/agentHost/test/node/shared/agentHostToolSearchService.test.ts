/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { AgentHostStorageService } from '../../../node/agentHostStorageService.js';
import { AgentHostToolSearchService } from '../../../node/shared/agentHostToolSearchService.js';
import { ICopilotApiService, type CopilotEmbeddingInputType, type ICopilotApiServiceRequestOptions } from '../../../node/shared/copilotApiService.js';

/** Embeds text as eight topic signs, so a query is closest to the tools that share its topic. */
const TOPICS = ['browser', 'click', 'issue', 'pull', 'notebook', 'task', 'session', 'mail'];

class TestCopilotApiService extends mock<ICopilotApiService>() {
	readonly requests: { readonly type: CopilotEmbeddingInputType; readonly inputs: readonly string[] }[] = [];
	error: Error | undefined;
	hang = false;
	readonly signals: (AbortSignal | undefined)[] = [];
	failsFor: ((inputs: readonly string[], type: CopilotEmbeddingInputType) => boolean) | undefined;
	/** Models endpoint discovery, which does not observe the request's signal. */
	stalled: DeferredPromise<void> | undefined;

	override async embeddings(_githubToken: string, inputs: readonly string[], type: CopilotEmbeddingInputType, options?: ICopilotApiServiceRequestOptions): Promise<readonly (readonly number[])[]> {
		this.requests.push({ type, inputs });
		this.signals.push(options?.signal);
		if (this.error || this.failsFor?.(inputs, type)) {
			throw this.error ?? new Error('failed');
		}
		await this.stalled?.p;
		if (this.hang) {
			await new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true }));
		}
		return inputs.map(input => TOPICS.map(topic => input.includes(topic) ? 1 : -1));
	}
}

suite('AgentHostToolSearchService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const candidates = [
		{ name: 'openBrowserPage', description: 'Open a browser page' },
		{ name: 'clickElement', description: 'click an element in the browser page' },
		{ name: 'create_issue', description: 'File a new issue' },
	];

	function createService() {
		const logService = new NullLogService();
		const api = new TestCopilotApiService();
		const storage = disposables.add(new AgentHostStorageService(undefined, logService));
		return { api, storage, service: disposables.add(new AgentHostToolSearchService(api, storage, logService)) };
	}

	test('ranks by embeddings and only embeds tools it has not seen, across restarts', async () => {
		const { api, storage, service } = createService();
		const first = await service.search('click in the browser', candidates, 'token', CancellationToken.None);
		const restarted = disposables.add(new AgentHostToolSearchService(api, storage, new NullLogService()));
		const changed = [...candidates.slice(0, 2), { name: 'create_issue', description: 'File an issue or pull request' }];
		await restarted.search('click in the browser', changed, 'token', CancellationToken.None);

		assert.deepStrictEqual({
			first: { strategy: first.strategy, best: first.toolNames[0] },
			embeddedTools: api.requests.filter(request => request.type === 'document').map(request => request.inputs),
		}, {
			first: { strategy: 'embeddings', best: 'clickElement' },
			embeddedTools: [
				candidates.map(tool => `${tool.name}\n\n${tool.description}`),
				['create_issue\n\nFile an issue or pull request'],
			],
		});
	});

	test('returns at most five tools', async () => {
		const { service } = createService();
		const many = Array.from({ length: 8 }, (_, index) => ({ name: `browser_${index}`, description: 'browser' }));
		const results = [
			await service.search('browser', many, 'token', CancellationToken.None),
			await service.search(many.map(tool => tool.name).join(' '), many, undefined, CancellationToken.None),
			await service.search('browser', many, undefined, CancellationToken.None),
		];
		assert.deepStrictEqual(results.map(({ strategy, toolNames }) => ({ strategy, count: toolNames.length })), [
			{ strategy: 'embeddings', count: 5 },
			{ strategy: 'name', count: 5 },
			{ strategy: 'keywords', count: 5 },
		]);
	});

	test('falls back to names, then keywords, without a token or when embeddings fail', async () => {
		const { api, service } = createService();
		api.error = new Error('offline');
		const search = (query: string, token?: string) => service.search(query, candidates, token, CancellationToken.None);
		assert.deepStrictEqual({
			named: await search('Use `CREATE_ISSUE`, then openBrowserPage.', 'token'),
			keywords: await search('file a bug', 'token'),
			signedOut: await search('elements to click'),
			nothing: await search('quarterly revenue'),
			noCandidates: await service.search('browser', [], 'token', CancellationToken.None),
		}, {
			named: { toolNames: ['create_issue', 'openBrowserPage'], strategy: 'name' },
			keywords: { toolNames: ['create_issue'], strategy: 'keywords' },
			signedOut: { toolNames: ['clickElement'], strategy: 'keywords' },
			nothing: { toolNames: [], strategy: 'none' },
			noCandidates: { toolNames: [], strategy: 'none' },
		});
	});

	test('keyword search is not misled by long descriptions that repeat common words', async () => {
		const { service } = createService();
		const tools = [
			{ name: 'configureAutomation', description: 'Create a tool run for a schedule. Use it for daily work, for weekly work, for reminders, for reports, for a number of days, and for every tool that has to run for longer.' },
			{ name: 'set_workspace', description: 'Choose the folder for the session, for example for a new project, for a repository, or for a number of related folders used for the same task.' },
			...['invoice', 'payment', 'customer', 'refund'].map(kind => ({ name: `ledger_${kind}`, description: `Look up a ${kind}` })),
		];
		const { toolNames, strategy } = await service.search('ledger tool for fetching invoice number 42', tools, undefined, CancellationToken.None);
		assert.deepStrictEqual({ best: toolNames[0], strategy }, { best: 'ledger_invoice', strategy: 'keywords' });
	});

	test('keyword search matches compound names whole and by part, whatever their case', async () => {
		const { service } = createService();
		const tools = [
			{ name: 'rerunAgentMergeWorkflow', description: 'Rerun a GitHub Actions workflow' },
			{ name: 'openBrowserPage', description: 'Open a page' },
		];
		const search = async (query: string) => (await service.search(query, tools, undefined, CancellationToken.None)).toolNames;
		assert.deepStrictEqual({
			lowerCase: await search('github'),
			camelCase: await search('GitHub'),
			part: await search('browser'),
		}, {
			lowerCase: ['rerunAgentMergeWorkflow'],
			camelCase: ['rerunAgentMergeWorkflow'],
			part: ['openBrowserPage'],
		});
	});

	test('falls back at the deadline when the request ignores its signal', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { api, service } = createService();
		api.stalled = new DeferredPromise<void>();
		const result = await service.search('file a bug', candidates, 'token', CancellationToken.None);
		assert.deepStrictEqual(result, { toolNames: ['create_issue'], strategy: 'keywords' });
	}));

	test('concurrent searches share the request for the same tools, even when one is cancelled', async () => {
		const { api, service } = createService();
		api.stalled = new DeferredPromise<void>();
		const source = disposables.add(new CancellationTokenSource());
		const cancelled = service.search('click in the browser', candidates, 'token', source.token);
		const search = service.search('click in the browser', candidates, 'token', CancellationToken.None);
		source.cancel();
		await assert.rejects(cancelled, isCancellationError);
		await api.stalled.complete();
		assert.deepStrictEqual({
			best: (await search).toolNames[0],
			toolRequests: api.requests.filter(request => request.type === 'document').length,
		}, { best: 'clickElement', toolRequests: 1 });
	});

	test('keeps the batches that succeed when another fails, and cancels the query request', async () => {
		const { api, service } = createService();
		const many = Array.from({ length: 101 }, (_, index) => ({ name: `browser_${index}`, description: 'browser' }));
		api.failsFor = (inputs, type) => type === 'document' && inputs.length === 1;
		const first = await service.search('browser', many, 'token', CancellationToken.None);
		const querySignal = api.signals[api.requests.findIndex(request => request.type === 'query')];
		api.failsFor = undefined;
		const second = await service.search('browser', many, 'token', CancellationToken.None);
		assert.deepStrictEqual({
			strategies: [first.strategy, second.strategy],
			queryAborted: querySignal?.aborted,
			toolRequests: api.requests.filter(request => request.type === 'document').map(request => request.inputs.length),
		}, {
			strategies: ['keywords', 'embeddings'],
			queryAborted: true,
			toolRequests: [100, 1, 1],
		});
	});

	test('cancellation stops the search instead of falling back', async () => {
		const { api, service } = createService();
		api.hang = true;
		const source = disposables.add(new CancellationTokenSource());
		const search = service.search('browser', candidates, 'token', source.token);
		source.cancel();
		await assert.rejects(search, isCancellationError);
	});
});
