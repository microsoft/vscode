/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { GitHubRateLimitCoordinator } from '../../common/githubRateLimitCoordinator.js';
import { GitHubTransport } from '../../common/githubTransport.js';
import { RequestAccount, RequestPriority } from '../../common/types.js';
import { FakeScheduler } from './fakeScheduler.js';


suite('GitHub HTTP rate limits', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const account = { host: 'github.example.test', accountId: '1' };
	const url = 'https://github.example.test/repos/owner/repo';
	const cancellationToken = () => CancellationToken.None;
	const healthyQuota = { 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '4600' };
	const spentQuota = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1120' };
	const graphQLQuota = (remaining: number) => ({ 'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '1000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '2000' });
	const restQuota = (remaining: number) => ({ 'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '2000' });

	test('keeps the last tenth of a quota from automatic refreshes only, until it resets', () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const limits = store.add(new GitHubRateLimitCoordinator(scheduler));
		const observe = (remaining: number) => limits.updateFromResponse(account, new Response(null, { headers: restQuota(remaining) }), undefined, 'core');
		observe(501);
		const aboveReserve = limits.getAdmissionDelay(account, 'core', 'background');
		observe(500);
		const priorities: readonly RequestPriority[] = ['background', 'enrichment', 'visible', 'mergeGate', 'interactive', 'mutation', 'mutationReconciliation'];
		const atReserve = Object.fromEntries(priorities.map(priority => [priority, limits.getAdmissionDelay(account, 'core', priority)]));
		const background = (resource: string, target: RequestAccount = account) => limits.getAdmissionDelay(target, resource, 'background');
		const resources = {
			checks: background('checks'),
			search: background('search'),
			graphql: background('graphql'),
			agents: background('agents'),
			bootstrap: background('core', { kind: 'bootstrap', host: account.host, origin: 'https://github.example.test', accountId: account.accountId }),
			otherAccount: background('core', { ...account, accountId: '2' }),
		};
		scheduler.advanceBy(1_000_000);
		assert.deepStrictEqual({ aboveReserve, atReserve, resources, afterReset: background('core') }, {
			aboveReserve: 0,
			atReserve: { background: 1_000_000, enrichment: 0, visible: 0, mergeGate: 0, interactive: 0, mutation: 0, mutationReconciliation: 0 },
			// Check runs draw from the REST quota; Mission Control and identity checks keep their own pacing.
			resources: { checks: 1_000_000, search: 0, graphql: 0, agents: 0, bootstrap: 0, otherAccount: 0 },
			afterReset: 0,
		});
	});

	test('keeps the reserve after its last client releases the account, and against counters GitHub reported earlier', () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const limits = store.add(new GitHubRateLimitCoordinator(scheduler));
		const owner = {};
		const observe = (remaining: number, reset = 2000) => limits.updateFromResponse(account, new Response(null, { headers: { ...restQuota(remaining), 'x-ratelimit-reset': String(reset) } }), undefined, 'core');
		const background = (resource: string) => limits.getAdmissionDelay(account, resource, 'background');
		limits.retainAccount(account, owner);
		observe(500);
		limits.releaseAccount(account, owner);
		const afterRelease = background('core');
		// Responses to requests sent before the one that reported 500 can arrive after it.
		observe(501);
		const afterLateResponse = background('core');
		observe(4_999, 900);
		const afterResponseFromResetWindow = background('core');
		limits.updateFromResponse(account, new Response(null, { headers: graphQLQuota(100) }), undefined, 'graphql');
		limits.updateFromGraphQL(account, { remaining: 101 });
		const afterGraphQLCounterWithoutReset = background('graphql');
		// A client keeps the account's quota state into the next window.
		limits.retainAccount(account, owner);
		scheduler.advanceBy(1_000_000);
		// The next window starts with a response that reports only its reset.
		limits.updateFromResponse(account, new Response(null, { headers: { 'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '5000' } }), undefined, 'core');
		observe(4_999, 5000);
		const nextWindow = background('core');
		limits.releaseAccount(account, owner);
		assert.deepStrictEqual({ afterRelease, afterLateResponse, afterResponseFromResetWindow, afterGraphQLCounterWithoutReset, nextWindow }, {
			afterRelease: 1_000_000, afterLateResponse: 1_000_000, afterResponseFromResetWindow: 1_000_000, afterGraphQLCounterWithoutReset: 1_000_000, nextWindow: 0,
		});
	});

	test('lets requests through again once a refusal\'s cooldown ends before the window resets', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		let refuse = true;
		const transport = store.add(new GitHubTransport(async () => refuse
			? Response.json({ errors: [{ type: 'RATE_LIMIT', message: 'API rate limit exceeded' }] }, { headers: { ...graphQLQuota(999), 'retry-after': '7' } })
			: Response.json({ data: {} }, { headers: graphQLQuota(998) }), scheduler));
		const graphql = (priority: RequestPriority) => transport.graphql(account, 'token', 'https://github.example.test/graphql', 'query Read { a }', {}, cancellationToken(), priority)
			.then(({ errors }) => errors.length ? 'refused by GitHub' : 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
		const refused = await graphql('interactive');
		const cooldown = transport.rateLimits.getDelay(account, 'graphql');
		scheduler.advanceBy(1_000);
		// A response GitHub sent before the refusal arrives during its cooldown.
		transport.rateLimits.updateFromResponse(account, new Response(null, { headers: graphQLQuota(50) }), undefined, 'graphql');
		// An automatic refresh during the cooldown learns that it ends in six seconds, not at the reset.
		const duringCooldown = await graphql('background');
		scheduler.advanceBy(6_000);
		refuse = false;
		// An automatic refresh is the first to ask again.
		const recovered = await graphql('background');
		assert.deepStrictEqual({ refused, cooldown, duringCooldown, recovered, delayAfterwards: transport.rateLimits.getDelay(account, 'graphql'), interactive: await graphql('interactive') }, {
			refused: 'refused by GitHub', cooldown: 7_000, duringCooldown: { kind: 'rateLimit', retryAfterMs: 6_000 }, recovered: 'sent', delayAfterwards: 0, interactive: 'sent',
		});
	});

	test('polling slows as a quota drains without waiting long past its reset', () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000, jitterValues: [1, 1, 1, 5_000] }));
		const limits = store.add(new GitHubRateLimitCoordinator(scheduler));
		const pollingDelay = (remaining: number) => {
			limits.updateFromResponse(account, new Response(null, { headers: graphQLQuota(remaining) }), undefined, 'graphql');
			return limits.getPollingDelay(account, 'graphql', 60_000);
		};
		const draining = [600, 250, 100, 50].map(pollingDelay);
		scheduler.advanceBy(900_000);
		assert.deepStrictEqual({ draining, nearReset: pollingDelay(50), rest: limits.getPollingDelay(account, 'core', 60_000) }, {
			draining: [60_000, 120_000, 300_000, 480_000],
			nearReset: 105_000,
			rest: 60_000,
		});
	});

	test('automatic refreshes fail at once instead of waiting in the queue for a spent quota', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		let remaining = 50;
		const sent: string[] = [];
		const transport = store.add(new GitHubTransport(async (_input, init) => {
			sent.push(JSON.parse(String(init?.body)).query);
			return Response.json({ data: {} }, { headers: graphQLQuota(remaining) });
		}, scheduler));
		const graphql = (query: string, priority: RequestPriority) => transport.graphql(account, 'token', 'https://github.example.test/graphql', query, {}, cancellationToken(), priority)
			.then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
		const outcomes = [];
		outcomes.push(await graphql('query Interactive { a }', 'interactive'));
		// The last tenth of the quota is kept for requests someone waits for.
		outcomes.push(await graphql('query Background { b }', 'background'));
		outcomes.push(await graphql('query Enrichment { c }', 'enrichment'));
		remaining = 0;
		outcomes.push(await graphql('query Spending { d }', 'interactive'));
		outcomes.push(await graphql('query Blocked { e }', 'background'));
		assert.deepStrictEqual({ outcomes, sent, timers: scheduler.pendingCount }, {
			outcomes: ['sent', { kind: 'rateLimit', retryAfterMs: 1_000_000 }, 'sent', 'sent', { kind: 'rateLimit', retryAfterMs: 1_000_000 }],
			sent: ['query Interactive { a }', 'query Enrichment { c }', 'query Spending { d }'],
			timers: 0,
		});
	});

	test('refuses a queued automatic refresh as soon as the reserve is reached, without failing a read someone waits for that joins it', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const sent: string[] = [];
		const release = new DeferredPromise<void>();
		const transport = store.add(new GitHubTransport(async input => {
			const path = new URL(String(input)).pathname;
			sent.push(path);
			if (path === '/slow') {
				await release.p;
			}
			return Response.json({}, { headers: restQuota(499) });
		}, scheduler, false, undefined, { queue: { maximumConcurrency: 1 } }));
		const read = (path: string, priority: RequestPriority) => transport.rest(account, 'token', { method: 'GET', url: `https://github.example.test${path}`, priority }, cancellationToken())
			.then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
		const slow = read('/slow', 'interactive');
		const background = read('/repos/o/r/pulls/1', 'background');
		// Another request reports the reserve while the refresh waits behind the slow read.
		transport.rateLimits.updateFromResponse(account, new Response(null, { headers: restQuota(500) }), undefined, 'core');
		const interactive = read('/repos/o/r/pulls/1', 'interactive');
		const refusedWhileQueued = await background;
		await release.complete();
		assert.deepStrictEqual({ refusedWhileQueued, slow: await slow, interactive: await interactive, sent }, {
			refusedWhileQueued: { kind: 'rateLimit', retryAfterMs: 1_000_000 },
			slow: 'sent',
			interactive: 'sent',
			sent: ['/slow', '/repos/o/r/pulls/1'],
		});
	});

	for (const api of ['REST', 'GraphQL'] as const) {
		for (const joiner of ['interactive', 'enrichment'] as const) {
			test(`${api}: sends a queued automatic refresh that a caller joined who may wait, once the reserve is reached`, async () => {
				const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
				const sent: string[] = [];
				const release = new DeferredPromise<void>();
				const transport = store.add(new GitHubTransport(async (input, init) => {
					const operation = api === 'REST' ? new URL(String(input)).pathname : JSON.parse(String(init?.body)).query;
					sent.push(operation);
					if (operation === '/slow' || operation === 'query Slow { a }') {
						await release.p;
					}
					// Every response reports the last tenth of its quota.
					return Response.json(api === 'REST' ? {} : { data: {} }, { headers: api === 'REST' ? restQuota(500) : graphQLQuota(100) });
				}, scheduler, false, undefined, { queue: { maximumConcurrency: 1 } }));
				const read = (name: 'slow' | 'refresh', priority: RequestPriority) => (api === 'REST'
					? transport.rest(account, 'token', { method: 'GET', url: `https://github.example.test/${name}`, priority }, cancellationToken())
					: transport.graphql(account, 'token', 'https://github.example.test/graphql', name === 'slow' ? 'query Slow { a }' : 'query Refresh { b }', {}, cancellationToken(), priority)
				).then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
				const slow = read('slow', 'interactive');
				const background = read('refresh', 'background');
				const joined = read('refresh', joiner);
				await release.complete();
				assert.deepStrictEqual({ slow: await slow, background: await background, joined: await joined, sent: sent.length }, {
					slow: 'sent', background: 'sent', joined: 'sent', sent: 2,
				});
			});
		}
	}

	const lateBodies = {
		'a RATE_LIMIT error': { errors: [{ type: 'RATE_LIMIT', message: 'API rate limit exceeded' }] },
		'a spent rateLimit': { data: { rateLimit: { remaining: 0, resetAt: new Date(1_000_000).toISOString() } } },
		'a spent rateLimit without its reset': { data: { rateLimit: { remaining: 0 } } },
		'a spent rateLimit with a malformed reset': { data: { rateLimit: { remaining: 0, resetAt: 'soon' } } },
		'a low rateLimit without its reset': { data: { rateLimit: { remaining: 50 } } },
	};

	test('accepts a successful GraphQL response whose reset header is out of range', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const transport = store.add(new GitHubTransport(async () => Response.json({ data: { rateLimit: { remaining: 4999 } } }, {
			headers: { 'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': String(Number.MAX_SAFE_INTEGER) },
		}), scheduler));
		const result = await transport.graphql(account, 'token', 'https://github.example.test/graphql', 'query Read { a }', {}, cancellationToken(), 'interactive')
			.then(() => 'sent', error => String(error));
		assert.strictEqual(result, 'sent');
	});
	for (const [exhaustion, lateBody] of Object.entries(lateBodies)) {
		test(`ignores the quota feedback (${exhaustion}) of a GraphQL response from a window that has reset since`, async () => {
			const scheduler = store.add(new FakeScheduler({ now: 999_000 }));
			const release = new DeferredPromise<void>();
			const sent: string[] = [];
			const transport = store.add(new GitHubTransport(async (_input, init) => {
				const query = JSON.parse(String(init?.body)).query as string;
				sent.push(query);
				if (query.startsWith('query Late')) {
					await release.p;
					// Sent at second 999, in the window that reset at second 1000.
					return Response.json(lateBody, { headers: { 'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1000' } });
				}
				return Response.json({ data: {} }, { headers: { 'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '4600' } });
			}, scheduler));
			const graphql = (query: string) => transport.graphql(account, 'token', 'https://github.example.test/graphql', query, {}, cancellationToken(), 'interactive')
				.then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
			const late = graphql('query Late { a }');
			scheduler.advanceBy(2_000);
			const current = await graphql('query Current { b }');
			await release.complete();
			await late;
			assert.deepStrictEqual({
				current,
				cooldown: transport.rateLimits.getDelay(account, 'graphql'),
				backgroundDelay: transport.rateLimits.getAdmissionDelay(account, 'graphql', 'background'),
				next: await graphql('query Next { c }'),
				sent: sent.length,
			}, { current: 'sent', cooldown: 0, backgroundDelay: 0, next: 'sent', sent: 3 });
		});
	}

	test('keeps a promotion for the later requests of the same operation, such as further pages', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const sent: string[] = [];
		const transport = store.add(new GitHubTransport(async input => {
			sent.push(new URL(String(input)).pathname);
			return Response.json({}, { headers: restQuota(500) });
		}, scheduler));
		const operation = store.add(new CancellationTokenSource()).token;
		const read = (path: string, token: CancellationToken) => transport.rest(account, 'token', { method: 'GET', url: `https://github.example.test${path}`, priority: 'background' }, token)
			.then(() => 'sent', error => error.kind);
		const firstPage = read('/repos/o/r/pulls/1/reviews', operation);
		transport.promote(operation, 'interactive');
		// The shared token belongs to no single operation.
		transport.promote(CancellationToken.None, 'interactive');
		const pages = { first: await firstPage, second: await read('/repos/o/r/pulls/1/reviews?page=2', operation), otherOperation: await read('/repos/o/r/pulls/2/reviews', CancellationToken.None) };
		// Enrichment ranks below background but may use the reserve, which every request of its operation keeps.
		const enrichment = store.add(new CancellationTokenSource()).token;
		transport.promote(enrichment, 'enrichment');
		const enrichmentPages = [await read('/repos/o/r/pulls/3/reviews', enrichment), await read('/repos/o/r/pulls/3/reviews?page=2', enrichment)];
		assert.deepStrictEqual({ pages, enrichmentPages, sent }, {
			pages: { first: 'sent', second: 'sent', otherOperation: 'rateLimit' },
			enrichmentPages: ['sent', 'sent'],
			sent: ['/repos/o/r/pulls/1/reviews', '/repos/o/r/pulls/1/reviews', '/repos/o/r/pulls/3/reviews', '/repos/o/r/pulls/3/reviews'],
		});
	});

	test('does not follow a download redirect into the reserve for an automatic refresh', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const sent: string[] = [];
		const transport = store.add(new GitHubTransport(async input => {
			const path = new URL(String(input)).pathname;
			sent.push(path);
			return path === '/repos/o/r/tarball'
				? new Response(null, { status: 302, headers: { ...restQuota(500), location: 'https://github.example.test/repos/o/r/tarball/main' } })
				: new Response('content', { headers: restQuota(499) });
		}, scheduler));
		const download = (priority: RequestPriority) => transport.download(account, 'token', { url: 'https://github.example.test/repos/o/r/tarball', maximumBytes: 1_000, timeout: 60_000, priority }, cancellationToken())
			.then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
		const background = await download('background');
		const backgroundSent = [...sent];
		sent.length = 0;
		scheduler.advanceBy(1_000_000);
		const interactive = await download('interactive');
		assert.deepStrictEqual({ background, backgroundSent, interactive, interactiveSent: sent }, {
			background: { kind: 'rateLimit', retryAfterMs: 1_000_000 },
			backgroundSent: ['/repos/o/r/tarball'],
			interactive: 'sent',
			interactiveSent: ['/repos/o/r/tarball', '/repos/o/r/tarball/main'],
		});
	});

	test('does not retry a failed automatic refresh into the reserve', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const sent: RequestPriority[] = [];
		let priority: RequestPriority = 'background';
		const transport = store.add(new GitHubTransport(async () => {
			sent.push(priority);
			return new Response('unavailable', { status: 503, headers: restQuota(500) });
		}, scheduler));
		const read = async (requestPriority: RequestPriority) => {
			priority = requestPriority;
			let outcome: string | undefined;
			const pending = transport.rest(account, 'token', { method: 'GET', url: `${url}/${requestPriority}`, priority: requestPriority }, cancellationToken())
				.then(() => 'sent', error => error.kind).then(result => outcome = result);
			// Lets a retry's backoff elapse.
			while (outcome === undefined) {
				await timeout(0);
				scheduler.advanceBy(1_000);
			}
			await pending;
			return outcome;
		};
		const background = await read('background');
		const interactive = await read('interactive');
		assert.deepStrictEqual({ background, interactive, sent }, {
			background: 'server', interactive: 'server', sent: ['background', 'interactive', 'interactive'],
		});
	});

	test('refuses background reads of an account under a secondary limit, and lets a read someone waits for wait it out', async () => {
		const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
		const sent: string[] = [];
		const transport = store.add(new GitHubTransport(async input => {
			const path = new URL(String(input)).pathname;
			sent.push(path);
			return path === '/limited'
				? Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403, headers: { 'retry-after': '60' } })
				: Response.json({});
		}, scheduler));
		const read = (path: string, priority: RequestPriority, target = account) => transport.rest(target, 'token', { method: 'GET', url: `https://github.example.test${path}`, priority }, cancellationToken())
			.then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
		const limited = await read('/limited', 'interactive');
		const background = await read('/repos/o/r/pulls/1', 'background');
		const graphql = await transport.graphql(account, 'token', 'https://github.example.test/graphql', 'query Background { a }', {}, cancellationToken(), 'background')
			.then(() => 'sent', error => ({ kind: error.kind, retryAfterMs: error.retryAfterMs }));
		const otherAccount = await read('/repos/o/r/pulls/1', 'background', { ...account, accountId: '2' });
		const waiting = read('/repos/o/r/pulls/1', 'interactive');
		scheduler.advanceBy(60_000);
		assert.deepStrictEqual({ limited, background, graphql, otherAccount, waiting: await waiting, sent }, {
			limited: { kind: 'rateLimit', retryAfterMs: undefined },
			background: { kind: 'rateLimit', retryAfterMs: 60_000 },
			graphql: { kind: 'rateLimit', retryAfterMs: 60_000 },
			otherAccount: 'sent',
			waiting: 'sent',
			sent: ['/limited', '/repos/o/r/pulls/1', '/repos/o/r/pulls/1'],
		});
	});

	test('lets background Mission Control requests wait for their own cooldown', async () => {
		const scheduler = store.add(new FakeScheduler());
		let calls = 0;
		const transport = store.add(new GitHubTransport(async () => ++calls === 1
			? Response.json({ error_code: 'rate_limit_exceeded' }, { status: 429, headers: { 'Retry-After': '5' } })
			: Response.json({}), scheduler));
		const request = { method: 'GET', url: 'https://github.example.test/agents/tasks', rateLimitResource: 'agents', priority: 'background' } as const;
		await assert.rejects(transport.restText(account, 'token', request, cancellationToken()), { statusCode: 429 });
		const waiting = transport.restText(account, 'token', request, cancellationToken());
		scheduler.advanceBy(4_999);
		await Promise.resolve();
		const beforeCooldownEnds = calls;
		scheduler.advanceBy(1);
		await waiting;
		assert.deepStrictEqual({ beforeCooldownEnds, calls, timers: scheduler.pendingCount }, { beforeCooldownEnds: 1, calls: 2, timers: 0 });
	});

	for (const limitedResource of ['sandbox', 'token_mint', 'api', 'future_resource', undefined] as const) {
		test(`Mission Control ${limitedResource ?? 'unclassified'} limits gate only the applicable resources`, async () => {
			const scheduler = store.add(new FakeScheduler());
			const transport = store.add(new GitHubTransport(async () => Response.json({
				error_code: 'rate_limit_exceeded', limited_resource: limitedResource,
			}, { status: 429, headers: { 'Retry-After': '5' } }), scheduler));
			await assert.rejects(transport.restText(account, 'token', {
				method: 'GET', url: 'https://github.example.test/agents/tasks', rateLimitResource: 'agents',
			}, cancellationToken()), { statusCode: 429 });
			const global = limitedResource !== 'sandbox' && limitedResource !== 'token_mint';
			assert.deepStrictEqual(['agents', 'agents:sandbox', 'agents:token_mint', 'core'].map(resource => transport.rateLimits.getRequestDelay(account, resource)), [
				global ? 5000 : 0, global || limitedResource === 'sandbox' ? 5000 : 0,
				global || limitedResource === 'token_mint' ? 5000 : 0, 0,
			]);
		});
	}

	for (const code of ['future_rate_limit', 'not_implemented', 'forbidden', undefined]) {
		test(`Mission Control HTTP 429 fallback respects semantic overrides: ${code ?? 'missing'}`, async () => {
			const scheduler = store.add(new FakeScheduler());
			const transport = store.add(new GitHubTransport(async () => Response.json({
				error_code: code,
			}, { status: 429, headers: { 'Retry-After': '5' } }), scheduler));
			await assert.rejects(transport.restText(account, 'token', {
				method: 'GET', url: 'https://github.example.test/agents/tasks', rateLimitResource: 'agents',
			}, cancellationToken()), { statusCode: 429 });
			const delay = code === 'not_implemented' || code === 'forbidden' ? 0 : 5000;
			assert.deepStrictEqual(['agents', 'agents:sandbox', 'agents:token_mint'].map(resource => transport.rateLimits.getRequestDelay(account, resource)), [delay, delay, delay]);
		});
	}

	const cases: {
		readonly name: string;
		readonly headers?: Readonly<Record<string, string>>;
		readonly status?: number;
		readonly message?: string;
		readonly limit?: 'primary' | 'secondary';
		readonly delay?: number;
	}[] = [
			{ name: 'generic denial without quota headers' },
			{ name: 'generic denial with healthy quota', headers: healthyQuota },
			{ name: 'generic denial with only a reset', headers: { 'x-ratelimit-reset': '4600' } },
			{ name: 'generic denial with invalid quota', headers: { 'x-ratelimit-remaining': 'invalid', 'x-ratelimit-reset': 'invalid' } },
			{ name: 'generic denial with a false secondary hint', headers: { ...healthyQuota, 'x-github-secondary-rate-limited': 'false' } },
			{ name: 'healthy quota overrides primary-sounding text', message: 'API rate limit exceeded for user ID 1.', headers: healthyQuota },
			...[' ', '0x0', '0.0', '0e0', '-0', '-1', '9007199254740992'].map(remaining => ({
				name: `generic denial with malformed remaining ${JSON.stringify(remaining)}`,
				headers: { 'x-ratelimit-remaining': remaining, 'x-ratelimit-reset': '4600' },
			})),
			...[' ', '-1', '0.5', '0x10', '1e3', '9007199254740992', '1970-01-01T00:20:00Z'].map(retryAfter => ({
				name: `generic denial with malformed Retry-After ${JSON.stringify(retryAfter)}`,
				headers: { ...healthyQuota, 'retry-after': retryAfter },
			})),
			{ name: 'primary 403 without rate-limit text', message: 'Forbidden', headers: spentQuota, limit: 'primary', delay: 120_000 },
			{ name: 'primary 403 without a reset', headers: { 'x-ratelimit-remaining': '0' }, limit: 'primary', delay: 60_000 },
			{ name: 'primary 403 with an expired reset', headers: { ...spentQuota, 'x-ratelimit-reset': '999' }, limit: 'primary', delay: 60_000 },
			{ name: 'primary 403 with a malformed reset', headers: { ...spentQuota, 'x-ratelimit-reset': '0x10000' }, limit: 'primary', delay: 60_000 },
			{ name: 'primary 403 with malformed Retry-After and a valid reset', headers: { ...spentQuota, 'retry-after': '-1' }, limit: 'primary', delay: 120_000 },
			{ name: 'explicit primary message without quota headers', message: 'API rate limit exceeded for user ID 1.', limit: 'primary', delay: 60_000 },
			{ name: '403 with Retry-After seconds', headers: { ...healthyQuota, 'retry-after': '5' }, limit: 'primary', delay: 5_000 },
			{ name: '403 with Retry-After date', headers: { ...healthyQuota, 'retry-after': new Date(1_008_000).toUTCString() }, limit: 'primary', delay: 8_000 },
			{ name: '403 with zero Retry-After', headers: { ...healthyQuota, 'retry-after': '0' }, limit: 'primary', delay: 60_000 },
			{ name: 'Retry-After takes precedence over the primary reset', headers: { ...spentQuota, 'retry-after': '5' }, limit: 'primary', delay: 5_000 },
			{ name: 'unhinted HTTP 429', status: 429, message: 'Too many requests', limit: 'primary', delay: 60_000 },
			{ name: 'HTTP 429 with Retry-After', status: 429, headers: { ...healthyQuota, 'retry-after': '5' }, limit: 'primary', delay: 5_000 },
			{ name: 'explicit secondary message with healthy primary quota', message: 'You have exceeded a secondary rate limit.', headers: healthyQuota, limit: 'secondary', delay: 60_000 },
			{ name: 'explicit secondary header', headers: { ...healthyQuota, 'x-github-secondary-rate-limited': 'true' }, limit: 'secondary', delay: 60_000 },
			{ name: 'legacy secondary message', message: 'You have triggered an abuse detection mechanism.', headers: healthyQuota, limit: 'secondary', delay: 60_000 },
			{ name: 'secondary limit with Retry-After', message: 'You have exceeded a secondary rate limit.', headers: { ...healthyQuota, 'retry-after': '120' }, limit: 'secondary', delay: 120_000 },
			{ name: 'secondary limit with spent primary quota', message: 'You have exceeded a secondary rate limit.', headers: spentQuota, limit: 'secondary', delay: 120_000 },
			{ name: 'HTTP 429 with a secondary header', status: 429, headers: { 'x-github-secondary-rate-limited': 'true' }, limit: 'secondary', delay: 60_000 },
		];

	for (const kind of ['REST read', 'REST mutation', 'GraphQL read', 'GraphQL mutation', 'download'] as const) {
		for (const entry of cases) {
			test(`${kind}: ${entry.name}`, async () => {
				const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
				let calls = 0;
				const transport = store.add(new GitHubTransport(async () => {
					calls++;
					return Response.json({ message: entry.message ?? 'Rate Limit Exceeded' }, { status: entry.status ?? 403, headers: entry.headers });
				}, scheduler));
				const request = kind === 'download'
					? transport.download(account, 'token', { url, timeout: 1_000, maximumBytes: 1 }, cancellationToken())
					: kind === 'REST read' || kind === 'REST mutation'
						? transport.rest(account, 'token', { method: kind === 'REST read' ? 'GET' : 'POST', url }, cancellationToken())
						: transport.graphql(account, 'token', 'https://github.example.test/graphql',
							kind === 'GraphQL read' ? 'query { viewer { login } }' : 'mutation Change { change { id } }', {}, cancellationToken());
				await assert.rejects(request, { kind: entry.limit ? 'rateLimit' : 'authorization', statusCode: entry.status ?? 403 });
				const resource = kind.startsWith('GraphQL') ? 'graphql' : 'core';
				assert.deepStrictEqual({
					calls,
					delay: transport.rateLimits.getDelay(account, resource),
					otherResource: transport.rateLimits.getDelay(account, resource === 'core' ? 'graphql' : 'core'),
					otherAccount: transport.rateLimits.getDelay({ ...account, accountId: '2' }, resource),
					otherHost: transport.rateLimits.getDelay({ ...account, host: 'other.example.test' }, resource),
					timers: scheduler.pendingCount,
				}, {
					calls: 1, delay: entry.delay ?? 0, otherResource: entry.limit === 'secondary' ? entry.delay : 0,
					otherAccount: 0, otherHost: 0, timers: 0,
				});
			});
		}
	}

	const exhaustedResponseCases: {
		readonly name: string;
		readonly headers: Readonly<Record<string, string>>;
		readonly delay: number;
	}[] = [
			{ name: 'extend the cooldown to a later reset', headers: { 'x-ratelimit-reset': '1240' }, delay: 240_000 },
			{ name: 'preserve the cooldown over an earlier reset', headers: { 'x-ratelimit-reset': '1060' }, delay: 120_000 },
			{ name: 'prefer Retry-After over the later reset', headers: { 'x-ratelimit-reset': '1240', 'retry-after': '180' }, delay: 180_000 },
			{ name: 'preserve the cooldown over a shorter Retry-After', headers: { 'x-ratelimit-reset': '1240', 'retry-after': '60' }, delay: 120_000 },
		];
	for (const entry of exhaustedResponseCases) {
		test(`successive exhausted REST responses ${entry.name}`, async () => {
			const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
			const started = new DeferredPromise<void>();
			const response = new DeferredPromise<Response>();
			const dispatchTimes: number[] = [];
			const transport = store.add(new GitHubTransport(async () => {
				dispatchTimes.push(scheduler.now());
				if (dispatchTimes.length === 1) {
					await started.complete();
					return response.p;
				}
				return Response.json({}, { headers: healthyQuota });
			}, scheduler));
			const inFlight = transport.rest(account, 'token', { method: 'GET', url }, cancellationToken());
			await started.p;
			transport.rateLimits.updateFromResponse(account, new Response(null, { headers: spentQuota }));
			const initialDelay = transport.rateLimits.getDelay(account, 'core');
			await response.complete(Response.json({}, { headers: { ...spentQuota, ...entry.headers } }));
			await inFlight;
			const updatedDelay = transport.rateLimits.getDelay(account, 'core');
			const pending = transport.rest(account, 'token', { method: 'GET', url: `${url}/after` }, cancellationToken());
			scheduler.advanceBy(entry.delay - 1);
			await Promise.resolve();
			const beforeExpiry = dispatchTimes.length;
			scheduler.advanceBy(1);
			await pending;
			assert.deepStrictEqual({
				initialDelay, updatedDelay, beforeExpiry, dispatchTimes,
				expired: transport.rateLimits.getDelay(account, 'core'), timers: scheduler.pendingCount,
			}, {
				initialDelay: 120_000, updatedDelay: entry.delay, beforeExpiry: 1,
				dispatchTimes: [1_000_000, 1_000_000 + entry.delay], expired: 0, timers: 0,
			});
		});
	}

	for (const source of ['successful exhausted quota', 'primary refusal', 'secondary refusal'] as const) {
		test(`a generic 403 with healthy quota preserves a concurrent ${source} cooldown`, async () => {
			const scheduler = store.add(new FakeScheduler({ now: 1_000_000 }));
			const started = new DeferredPromise<void>();
			const response = new DeferredPromise<Response>();
			const transport = store.add(new GitHubTransport(async () => {
				await started.complete();
				return response.p;
			}, scheduler));
			const rejected = assert.rejects(transport.rest(account, 'token', { method: 'GET', url }, cancellationToken()), { kind: 'authorization' });
			await started.p;
			transport.rateLimits.updateFromResponse(account, new Response(null, {
				status: source === 'successful exhausted quota' ? 200 : 403,
				headers: source === 'secondary refusal' ? { 'retry-after': '120' } : spentQuota,
			}), source === 'secondary refusal' ? 'You have exceeded a secondary rate limit.' : undefined);
			const before = transport.rateLimits.getDelay(account, 'core');
			await response.complete(Response.json({ message: 'Rate Limit Exceeded' }, { status: 403, headers: healthyQuota }));
			await rejected;
			const after = {
				core: transport.rateLimits.getDelay(account, 'core'),
				graphql: transport.rateLimits.getDelay(account, 'graphql'),
			};
			scheduler.advanceBy(119_999);
			const beforeExpiry = transport.rateLimits.getDelay(account, 'core');
			scheduler.advanceBy(1);
			assert.deepStrictEqual({
				before, after, beforeExpiry, expired: transport.rateLimits.getDelay(account, 'core'), timers: scheduler.pendingCount,
			}, {
				before: 120_000, after: { core: 120_000, graphql: source === 'secondary refusal' ? 120_000 : 0 },
				beforeExpiry: 1, expired: 0, timers: 0,
			});
		});
	}
});
