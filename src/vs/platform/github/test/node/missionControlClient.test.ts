/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { IGitHubAccountClient } from '../../common/account/account.js';
import { AccountClient } from '../../common/account/accountClient.js';
import { PaginationLimitError } from '../../common/client/pagination.js';
import { ApiRequest, ApiResponse, IApiRequestProvider } from '../../common/client/request.js';
import { SchemaError, parse } from '../../common/client/schema.js';
import { GitHubService } from '../../common/githubService.js';
import { GitHubRestRequest, GitHubTransport } from '../../common/githubTransport.js';
import { GitHubClientOptions, IGitHubCredentialProvider } from '../../common/githubTypes.js';
import { AutomationDetail, AutomationRepositoryConfiguration, AutomationToolGroup, AutomationTriggerDefinition } from '../../common/missionControl/automations.js';
import { ClientTokenResponse, ForwardedPort } from '../../common/missionControl/environments.js';
import { ApiRequestError, MissionControlClient, MutationUncertainError, paginated } from '../../common/missionControl/missionControlClient.js';
import { Task } from '../../common/missionControl/tasks.js';


const cancellationToken = () => CancellationToken.None;
const repository = { owner: 'owner', repo: 'repo' };
const apiBaseUri = 'https://api.githubcopilot.com';
const collection = '/agents/repos/owner/repo/automations';
const date = '2026-01-01T00:00:00Z';
const serverDate = 'Thu, 01 Jan 2026 00:00:00 GMT';
const emptyPage = { automations: [], total_count: 0 };
const automationConfiguration: AutomationRepositoryConfiguration = {
	automations_enabled: true,
	can_manage_automations: false,
	allow_read_access_triggers: false,
	require_trigger_scoped_writes: true,
};
const automation: AutomationDetail = {
	id: 'automation-1', name: 'Triage', description: 'Triage issues', prompt: 'Triage the issue',
	created_at: date, updated_at: date, created_by: { id: 101 },
};
const toolGroups: readonly AutomationToolGroup[] = [{
	id: 'issues', name: 'Issues', tools: [
		{ id: 'github/issue_read', name: 'Read issue', description: 'Read an issue.', scope: 'read' },
		{ id: 'github/update_issue', name: 'Update issue', description: 'Update an issue.', scope: 'write' },
		{ id: 'report_progress', name: 'Report progress', description: 'Report progress.' },
	],
}];
const triggerDefinitions: readonly AutomationTriggerDefinition[] = [
	{
		name: 'interval', title: 'Schedule', description: 'Runs on a schedule.',
		fields: [{ name: 'types', required: true, options: ['hourly', 'daily', 'weekly'] }],
	},
	{
		name: 'issues', title: 'Issue opened', description: 'Runs when an issue is opened.',
		field_labels: { query: 'Issue query' },
		fields: [
			{ name: 'types', required: true, options: ['opened'] },
			{ name: 'query', required: false, description: 'Filter using [issue search syntax](https://docs.github.com).' },
		],
	},
	{
		name: 'automation_completed', title: 'Automation completed', description: 'Runs after an automation completes.',
		fields: [{ name: 'automation_ids', required: true }], supports_run_now: false,
	},
];
const task: Task = {
	id: 'task-1', automation_id: automation.id, state: 'queued', created_at: date, remote_steerable: true,
};
const connection: ClientTokenResponse = {
	access_token: 'connection-secret', expires_at: date, wps_endpoint: 'https://relay.example.test',
	hub: 'hub', subprotocol: 'json.webpubsub.azure.v1', client_id: 'client-1', environment_status: 'online',
	groups: { broadcast: 'broadcast', to_client: 'to-client', to_host: 'to-host', clients: 'clients' },
};

function clientOptions(): GitHubClientOptions {
	return {
		authorization: { providerId: 'github', sessionId: 'selected', scopes: ['repo'] },
		apiBaseUri: 'https://api.github.com',
		graphQlUri: 'https://api.github.com/graphql',
		missionControl: {
			endpoint: { apiBaseUri: `${apiBaseUri}/agents`, integrationId: 'test-integration' },
		},
	};
}

interface TestRequest {
	readonly url: URL;
	readonly init: NonNullable<Parameters<import('../../common/types.js').RequestFetch>[1]>;
	readonly cancellationToken: CancellationToken;
	readonly at: number;
}

suite('Mission Control client', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(
		respond: (request: TestRequest) => Response | Promise<Response>,
		options = clientOptions(),
		credentialProvider: IGitHubCredentialProvider = { onDidChange: Event.None, getToken: context => `token-${context.sessionId}` },
	) {
		const requests: TestRequest[] = [];
		const identities: TestRequest[] = [];
		const service = store.add(new GitHubService({
			fetch: async (input, init = {}, cancellationToken) => {
				const request = { url: new URL(String(input)), init, cancellationToken, at: Date.now() };
				if (request.url.pathname.endsWith('/user')) {
					identities.push(request);
					return Response.json({ id: new Headers(init.headers).get('Authorization') === 'Bearer token-second' ? 202 : 101 });
				}
				requests.push(request);
				return respond(request);
			},
		}, new NullLogService(), NullTelemetryService));
		const scope = store.add(service.createRequestProviderScope(credentialProvider));
		const acquire = (clientOptions: GitHubClientOptions = options) => {
			const reference = scope.acquireClient(clientOptions);
			const client = store.add(new AccountClient(reference.object.authorization, reference.object, reference));
			return { client, providers: reference.object };
		};
		return { service, acquire, ...acquire(), requests, identities };
	}

	test('uses shared request policies, response modes, and nested metadata', async () => {
		const requests: ApiRequest[] = [];
		const body = '{"tasks":[]}';
		const metadata = { nextLink: `${apiBaseUri}/agents/tasks?page=2`, serverDate, retryAfterSeconds: 5 };
		const provider: IApiRequestProvider = {
			request: async <T>(request: ApiRequest, _signal: CancellationToken, parser?: parse.Parser<T>): Promise<ApiResponse<T | void>> => {
				requests.push(request);
				return { data: parser?.(body), status: request.responseBody === 'none' ? 204 : 200, metadata };
			},
		};
		const client = new MissionControlClient(provider);
		for (const responseBody of [undefined, 'json', 'text', 'none'] as const) {
			const request: ApiRequest = {
				method: 'GET', path: '/tasks', expectedStatus: responseBody === 'none' ? 204 : 200,
				responseBody, policy: { retry: false }, options: { caller: 'test.shared-contract' },
			};
			const response = await client.request(request, cancellationToken(), response => response);
			assert.deepStrictEqual({ response, request: requests.at(-1) }, {
				response: {
					data: responseBody === 'none' ? undefined : responseBody === 'text' ? body : { tasks: [] },
					status: request.expectedStatus,
					metadata,
				},
				request: {
					...request, authentication: 'required', accept: 'application/json',
					responseBody: responseBody === 'none' ? 'none' : 'text',
				},
			});
		}
	});

	test('reads just the recorded automation revision prompt and accepts empty event content', async () => {
		const revisionId = 'v:1';
		const { client, requests } = setup(({ url }) => {
			if (url.pathname.endsWith('/tasks/task-1')) {
				return Response.json({ ...task, automation_revision_id: null, sessions: [{ id: 'session', created_at: date, state: 'completed', event_content: null }] });
			}
			return Response.json({ snapshot: { prompt: 'Original instructions', name: 'Original name' } });
		});
		const prompt = await client.automations.getRevisionPrompt(repository, automation.id, revisionId, cancellationToken());
		const run = await client.tasks.get(task.id, cancellationToken());
		assert.deepStrictEqual({ prompt, revision: run.automation_revision_id, event: run.sessions?.[0].event_content, path: requests[0].url.pathname }, {
			prompt: 'Original instructions', revision: null, event: null, path: `${collection}/${automation.id}/revisions/v%3A1`,
		});
	});

	test('acquired clients execute every automation operation with selected credentials and exact routes', async () => {
		const { prompt, ...summary } = automation;
		const nextLink = `${apiBaseUri}${collection}/v2?page=2`;
		const acknowledgement = { automation_id: automation.id, event: 'manual' };
		const responses = [
			Response.json({ automations: [summary], total_count: 1 }, { headers: { link: `<${nextLink}>; rel="next"`, date: serverDate } }),
			Response.json(automation),
			Response.json(automation, { status: 201 }),
			Response.json(automation),
			Response.json(acknowledgement, { status: 202 }),
			Response.json({ tasks: [task] }),
			new Response(null, { status: 204 }),
			Response.json(toolGroups),
			Response.json(triggerDefinitions),
		];
		const { client, requests, identities } = setup(() => {
			const response = responses.shift();
			assert.ok(response);
			return response;
		});
		const create = { name: automation.name, description: automation.description, prompt };
		const update = { tools: [], triggers: {}, model: '' };
		const results = [
			await client.automations.list(repository, cancellationToken(), { query: { page: 1, per_page: 10, disabled: false } }),
			await client.automations.get(repository, automation.id, cancellationToken()),
			await client.automations.create(repository, create, cancellationToken()),
			await client.automations.update(repository, automation.id, update, cancellationToken()),
			await client.automations.dispatch(repository, automation.id, { event: 'manual' }, cancellationToken()),
			await client.automations.listRuns(automation.id, cancellationToken()),
			await client.automations.delete(repository, automation.id, cancellationToken()),
			await client.automations.listTools(cancellationToken()),
			await client.automations.listTriggers(cancellationToken()),
		];
		assert.deepStrictEqual({
			results,
			requests: requests.map(({ url, init }) => [init.method, url.pathname + url.search, init.body]),
			contentTypes: requests.map(({ init }) => new Headers(init.headers).get('Content-Type')),
			authentication: [...identities, ...requests].map(({ init }) => new Headers(init.headers).get('Authorization')),
			headers: requests.map(({ init }) => {
				const headers = new Headers(init.headers);
				return [headers.get('Copilot-Integration-Id'), headers.get('X-GitHub-Api-Version'), init.credentials, init.redirect, init.cache, init.referrerPolicy];
			}),
			identityUrl: identities.map(request => request.url.href),
		}, {
			results: [
				{ data: { automations: [summary], total_count: 1 }, nextLink, serverDate },
				automation, automation, automation, acknowledgement,
				{ data: { tasks: [task] }, nextLink: undefined, serverDate: undefined }, undefined,
				toolGroups, triggerDefinitions,
			],
			requests: [
				['GET', `${collection}/v2?page=1&per_page=10&disabled=false`, undefined],
				['GET', `${collection}/${automation.id}`, undefined],
				['POST', collection, JSON.stringify(create)],
				['PATCH', `${collection}/${automation.id}`, JSON.stringify(update)],
				['POST', `${collection}/${automation.id}/tasks`, '{"event":"manual"}'],
				['GET', `/agents/automations/${automation.id}/tasks`, undefined],
				['DELETE', `${collection}/${automation.id}`, undefined],
				['GET', '/agents/automations/tools', undefined],
				['GET', '/agents/automations/triggers', undefined],
			],
			contentTypes: [null, null, 'application/json', 'application/json', 'application/json', null, null, null, null],
			authentication: Array(10).fill('Bearer token-selected'),
			headers: Array(9).fill(['test-integration', null, 'omit', 'manual', 'no-store', 'no-referrer']),
			identityUrl: ['https://api.github.com/user'],
		});
	});

	test('forwards caller and deadline independently of Mission Control query parameters', async () => {
		const { client, providers } = setup(() => Response.json(emptyPage));
		const options = { caller: 'test.automations', deadline: Date.now() + 10_000 };
		const sandbox = sinon.createSandbox();
		store.add(toDisposable(() => sandbox.restore()));
		assert.ok(providers.missionControl);
		const request = sandbox.spy(providers.missionControl, 'request');
		await client.automations.list(repository, cancellationToken(), { ...options, query: { page: 2, disabled: false } });
		const { path, options: requestOptions } = request.firstCall.args[0];
		assert.deepStrictEqual({ path, options: requestOptions }, {
			path: '/repos/owner/repo/automations/v2?page=2&disabled=false', options,
		});
	});

	test('configuration reads honor server no-store and preserve caller options and false values', async () => {
		const disabled: AutomationRepositoryConfiguration = {
			automations_enabled: false, can_manage_automations: false,
			allow_read_access_triggers: true, require_trigger_scoped_writes: false,
		};
		const responses = [automationConfiguration, disabled];
		const { client, providers, requests } = setup(() => Response.json(responses.shift(), { headers: { etag: '"configuration"', 'cache-control': 'private, no-store' } }));
		const options = { caller: 'test.automationConfiguration', deadline: Date.now() + 10_000, priority: 'visible' as const, noCache: false };
		const sandbox = sinon.createSandbox();
		store.add(toDisposable(() => sandbox.restore()));
		assert.ok(providers.missionControl);
		const request = sandbox.spy(providers.missionControl, 'request');
		const values = [
			await client.automations.getConfiguration(repository, cancellationToken(), options),
			await client.automations.getConfiguration(repository, cancellationToken(), options),
		];
		assert.deepStrictEqual({
			values,
			requests: requests.map(({ url, init }) => {
				const headers = new Headers(init.headers);
				return [init.method, url.href, headers.get('If-None-Match'), headers.has('Authorization'), headers.get('Copilot-Integration-Id')];
			}),
			metadata: request.getCalls().map(call => ({ domain: call.args[0].domain, options: call.args[0].options })),
			callerNoCache: options.noCache,
		}, {
			values: [automationConfiguration, disabled],
			requests: Array(2).fill(['GET', `${apiBaseUri}${collection}/configuration`, null, true, 'test-integration']),
			metadata: Array(2).fill({ domain: 'automations', options }),
			callerNoCache: false,
		});
	});

	test('configuration reads encode repository identifiers and validate them before credential lookup', async () => {
		const { client, requests, identities } = setup(() => Response.json(automationConfiguration));
		const configuration = await client.automations.getConfiguration({ owner: 'owner name', repo: 'repo/#?' }, cancellationToken());
		assert.deepStrictEqual({ configuration, paths: requests.map(request => request.url.pathname) }, {
			configuration: automationConfiguration,
			paths: ['/agents/repos/owner%20name/repo%2F%23%3F/automations/configuration'],
		});
		const before = { identities: identities.length, requests: requests.length };
		for (const repository of [{ owner: '', repo: 'repo' }, { owner: 'owner', repo: '..' }]) {
			await assert.rejects(async () => client.automations.getConfiguration(repository, cancellationToken()), { kind: 'validation' });
		}
		assert.deepStrictEqual({ identities: identities.length, requests: requests.length }, before);
	});

	test('configuration reads reject cancellation before credential lookup', async () => {
		const { client, requests, identities } = setup(() => Response.json(automationConfiguration));
		await assert.rejects(client.automations.getConfiguration(repository, CancellationToken.Cancelled), isCancellationError);
		assert.deepStrictEqual({ identities: identities.length, requests: requests.length }, { identities: 0, requests: 0 });
	});

	test('configuration responses require all four boolean fields', async () => {
		for (const key of Object.keys(automationConfiguration)) {
			for (const invalid of [undefined, null, 'false', 0]) {
				const { client } = setup(() => Response.json({ ...automationConfiguration, [key]: invalid }));
				await assert.rejects(client.automations.getConfiguration(repository, cancellationToken()), SchemaError);
			}
		}
	});

	for (const status of [401, 404, 503]) {
		test(`configuration HTTP ${status} is an error rather than disabled defaults`, async () => {
			const { client } = setup(() => Response.json({
				message: 'Configuration unavailable', documentation_url: 'https://docs.github.com',
			}, { status, headers: { 'Retry-After': '30' } }));
			await assert.rejects(client.automations.getConfiguration(repository, cancellationToken()), error =>
				error instanceof ApiRequestError && error.statusCode === status && error.outcome === undefined);
		});
	}

	test('collects automation, task, run, and event pages with conservative metadata and unsummed totals', async () => {
		const { prompt, ...summary } = automation;
		const event = { id: 'event', timestamp: date, parentId: null, type: 'message', data: { text: 'Hello' } };
		const { client, requests } = setup(({ url }) => {
			const second = url.searchParams.get('page') === '2';
			const number = second ? 2 : 1;
			const next = new URL(url);
			next.searchParams.set('page', '2');
			const data = url.pathname.endsWith('/v2')
				? { automations: [{ ...summary, id: `automation-${number}` }], total_count: 2 }
				: url.pathname.endsWith('/events')
					? { events: [{ ...event, id: `event-${number}` }], total: 2 }
					: { tasks: [{ ...task, id: `task-${number}` }], total_active_count: 2 };
			return Response.json(data, {
				headers: {
					date: second ? 'Thu, 01 Jan 2026 00:01:00 GMT' : serverDate,
					'retry-after': second ? '30' : '120',
					...(second ? {} : { link: `<${next.href}>; rel="next"` }),
				},
			});
		});
		const results = [
			await client.automations.list(repository, cancellationToken(), { maxPages: 2 }),
			await client.tasks.list(cancellationToken(), { maxPages: 2 }),
			await client.automations.listRuns(automation.id, cancellationToken(), { maxPages: 2 }),
			await client.tasks.getEvents(task.id, cancellationToken(), { maxPages: 2 }),
		];
		assert.deepStrictEqual({ results, requests: requests.map(request => request.url.pathname + request.url.search) }, {
			results: [
				{ automations: [1, 2].map(number => ({ ...summary, id: `automation-${number}` })), total_count: 2 },
				{ tasks: [1, 2].map(number => ({ ...task, id: `task-${number}` })), total_active_count: 2 },
				{ tasks: [1, 2].map(number => ({ ...task, id: `task-${number}` })), total_active_count: 2 },
				{ events: [1, 2].map(number => ({ ...event, id: `event-${number}` })), total: 2 },
			].map(data => ({ data, nextLink: undefined, serverDate, retryAfterSeconds: 120 })),
			requests: [
				`${collection}/v2`, `${collection}/v2?page=2`,
				'/agents/tasks', '/agents/tasks?page=2',
				`/agents/automations/${automation.id}/tasks`, `/agents/automations/${automation.id}/tasks?page=2`,
				`/agents/tasks/${task.id}/events`, `/agents/tasks/${task.id}/events?page=2`,
			],
		});
	});

	test('page parsers receive original metadata while only the collection aggregates it', async () => {
		const laterDate = 'Thu, 01 Jan 2026 00:01:00 GMT';
		const { providers } = setup(({ url }) => {
			const second = url.searchParams.has('page');
			return Response.json([second ? 'second' : 'first'], {
				headers: {
					date: second ? laterDate : serverDate, 'retry-after': second ? '30' : '120',
					...(second ? {} : { link: `<${apiBaseUri}/agents/tasks?page=2>; rel="next"` }),
				},
			});
		});
		const client = new MissionControlClient(providers.missionControl);
		const observed: { serverDate: string | undefined; retryAfterSeconds: number | undefined }[] = [];
		const result = await client.requestPages({
			method: 'GET', path: '/tasks', expectedStatus: 200, options: { maxPages: 2 },
		}, cancellationToken(), response => {
			observed.push({ serverDate: response.metadata?.serverDate, retryAfterSeconds: response.metadata?.retryAfterSeconds });
			return paginated(response, parse.strings(response.data));
		}, pages => ({ ...pages[pages.length - 1], data: pages.flatMap(page => page.data) }));
		assert.deepStrictEqual({ observed, result }, {
			observed: [{ serverDate, retryAfterSeconds: 120 }, { serverDate: laterDate, retryAfterSeconds: 30 }],
			result: { data: ['first', 'second'], nextLink: undefined, serverDate, retryAfterSeconds: 120 },
		});
	});

	test('partial Mission Control pages keep a continuation but later errors still reject', async () => {
		let failure: 'http' | 'schema' | undefined;
		const { client } = setup(({ url }) => {
			const page = Number(url.searchParams.get('page') ?? 1);
			if (page === 2 && failure) {
				return failure === 'http' ? Response.json({ message: 'Denied' }, { status: 403 }) : Response.json({ tasks: [{}] });
			}
			return Response.json({ tasks: [{ ...task, id: `task-${page}` }], total_active_count: 3 }, {
				headers: { link: `<${apiBaseUri}/agents/tasks?page=${page + 1}>; rel="next"`, date: serverDate },
			});
		});
		await assert.rejects(client.tasks.list(cancellationToken(), { maxPages: 1 }), PaginationLimitError);
		assert.deepStrictEqual(await client.tasks.list(cancellationToken(), { maxPages: 1, pageLimitBehavior: 'returnPartial' }), {
			data: { tasks: [task], total_active_count: 3 },
			nextLink: `${apiBaseUri}/agents/tasks?page=2`, serverDate,
		});
		const result = await client.tasks.list(cancellationToken(), { maxPages: 2, pageLimitBehavior: 'returnPartial' });
		assert.deepStrictEqual(result, {
			data: { tasks: [1, 2].map(number => ({ ...task, id: `task-${number}` })), total_active_count: 3 },
			nextLink: `${apiBaseUri}/agents/tasks?page=3`, serverDate,
		});
		for (failure of ['http', 'schema'] as const) {
			await assert.rejects(client.tasks.list(cancellationToken(), { maxPages: 3, pageLimitBehavior: 'returnPartial' }),
				failure === 'http' ? { kind: 'authorization' } : SchemaError);
		}
	});

	test('single-page Mission Control limits reject invalid or repeated continuations', async () => {
		for (const link of [
			'not-a-link; rel="next"',
			`<${apiBaseUri}/agents/tasks>; rel="next"`,
			'<https://unapproved.example.test/agents/tasks?page=2>; rel="next"',
			'<https://user:secret@api.github.com/agents/tasks?page=2>; rel="next"',
			'<https://api.github.com/agents/environments?page=2>; rel="next"',
			'<https://api.githubcopilot.com/agents/tasks/task/events?page=2>; rel="next"',
			'<https://api.github.com/agents/tasks?page=2#fragment>; rel="next"',
		]) {
			const { client, requests } = setup(() => Response.json({ tasks: [task] }, { headers: { link } }));
			await assert.rejects(client.tasks.list(cancellationToken(), { maxPages: 1, pageLimitBehavior: 'returnPartial' }), { kind: 'malformedResponse' });
			assert.strictEqual(requests.length, 1);
		}
	});

	test('task lists reject page and cursor together before resolving credentials', async () => {
		const { client, requests, identities } = setup(() => Response.json({ tasks: [] }));
		for (const maxPages of [undefined, 3]) {
			await assert.rejects(client.tasks.list(cancellationToken(), {
				// @ts-expect-error Runtime callers must also be rejected when both pagination modes are supplied.
				query: { page: 1, cursor: 'next' }, maxPages,
			}), { kind: 'validation' });
		}
		const rejectedRequests = { requests: requests.length, identities: identities.length };
		await client.tasks.list(cancellationToken(), { query: { cursor: 'next', per_page: 100 } });
		assert.deepStrictEqual({
			rejectedRequests,
			pagination: requests.map(({ url }) => ({ page: url.searchParams.get('page'), cursor: url.searchParams.get('cursor') })),
		}, {
			rejectedRequests: { requests: 0, identities: 0 },
			pagination: [{ page: null, cursor: 'next' }],
		});
	});

	test('task reads preserve nullable and provisioning compute metadata', async () => {
		const provisioning = { ...task, compute: { provider: '' }, current_environment: { id: 'environment', kind: 'managed-sandbox' } };
		const unbound = { ...task, id: 'unbound', compute: null };
		const { client } = setup(({ url }) => Response.json(url.pathname === '/agents/tasks' ? { tasks: [unbound, provisioning] } : provisioning));
		const listed = await client.tasks.list(cancellationToken());
		const detail = await client.tasks.get(task.id, cancellationToken());
		assert.deepStrictEqual({ tasks: listed.data.tasks, detail }, { tasks: [unbound, provisioning], detail: provisioning });
	});

	test('task batches accept 50 IDs and reject unsupported sizes before resolving credentials', async () => {
		const ids = Array.from({ length: 50 }, (_, index) => `task-${index}`);
		const returned = [{ ...task, id: ids[0], compute: null }, { ...task, id: ids[49] }];
		const { client, requests, identities } = setup(() => Response.json({ tasks: returned }));
		for (const invalid of [[], [...ids, 'extra']]) {
			await assert.rejects(client.tasks.getBatch(invalid, cancellationToken()), { kind: 'validation' });
		}
		const rejectedRequests = { requests: requests.length, identities: identities.length };
		const tasks = await client.tasks.getBatch(ids, cancellationToken());
		assert.deepStrictEqual({
			rejectedRequests, tasks,
			requests: requests.map(({ url, init }) => ({
				method: init.method, path: url.pathname, ids: url.searchParams.get('task_ids')?.split(','),
			})),
		}, {
			rejectedRequests: { requests: 0, identities: 0 }, tasks: returned,
			requests: [{ method: 'GET', path: '/agents/tasks/batch', ids }],
		});
	});

	test('task batches reject malformed and unrequested rows instead of treating them as omissions', async () => {
		for (const returned of [{ id: task.id }, { ...task, id: 'unrequested' }]) {
			const { client } = setup(() => Response.json({ tasks: [returned] }));
			await assert.rejects(client.tasks.getBatch([task.id], cancellationToken()), SchemaError);
		}
	});

	test('task continuations preserve omitted filters across page and cursor transitions', async () => {
		const links = [
			'https://api.github.com/agents/tasks?page=2',
			'?cursor=next&per_page=50',
			'?page=3',
		];
		let page = 0;
		const { client, requests } = setup(() => {
			const link = links[page++];
			return Response.json({ tasks: [] }, { headers: link ? { link: `<${link}>; rel="next"` } : {} });
		});
		await client.tasks.list(cancellationToken(), {
			query: {
				page: 1, per_page: 100, with_repo: false, is_archived: true, since: date,
				sort: 'updated_at', direction: 'desc', include_environment_kinds: 'managed-sandbox',
				artifact_type: 'pull', artifact_state: ['open', 'draft'],
			},
			maxPages: 4,
		});
		assert.deepStrictEqual(requests.map(({ url }) => ({
			origin: url.origin, path: url.pathname,
			page: url.searchParams.get('page'), cursor: url.searchParams.get('cursor'), size: url.searchParams.get('per_page'),
			repository: url.searchParams.get('with_repo'), archived: url.searchParams.get('is_archived'),
			since: url.searchParams.get('since'), sort: url.searchParams.get('sort'), direction: url.searchParams.get('direction'),
			environments: url.searchParams.get('include_environment_kinds'),
			artifact: url.searchParams.get('artifact_type'), states: url.searchParams.getAll('artifact_state'),
		})), [
			{ page: '1', cursor: null, size: '100' },
			{ page: '2', cursor: null, size: '100' },
			{ page: null, cursor: 'next', size: '50' },
			{ page: '3', cursor: null, size: '50' },
		].map(pagination => ({
			origin: apiBaseUri, path: '/agents/tasks', ...pagination,
			repository: 'false', archived: 'true', since: date, sort: 'updated_at', direction: 'desc',
			environments: 'managed-sandbox', artifact: 'pull', states: ['open', 'draft'],
		})));
	});

	test('task lists bound normalized proxy and cursor walks through empty pages', async () => {
		const dates = ['Thu, 01 Jan 2026 00:01:00 GMT', serverDate, 'Thu, 01 Jan 2026 00:02:00 GMT'];
		const hints = [120, 30, 60];
		const scope = 'per_page=100&with_repo=false&is_archived=true&since=2026-01-01T00%3A00%3A00Z&include_counts=false';
		let page = 0;
		const { client, requests } = setup(() => {
			const index = page++;
			return Response.json({ tasks: index === 0 ? [] : [{ ...task, id: `task-${index}` }] }, {
				headers: {
					date: dates[index], 'retry-after': String(hints[index]),
					link: index === 0 ? `<https://API.GITHUB.COM:443/agents/tasks?page=2&${scope}>; rel="next"`
						: `<?cursor=cursor-${index + 2}&${scope}>; rel="next"`,
				},
			});
		}, {
			...clientOptions(),
			missionControl: {
				endpoint: { apiBaseUri: 'https://API.GITHUBCOPILOT.COM:443/agents/', integrationId: 'test-integration' },
			},
		});
		const result = await client.tasks.list(cancellationToken(), {
			query: { page: 1, per_page: 100, with_repo: false, is_archived: true, since: date, include_counts: false },
			maxPages: 3, pageLimitBehavior: 'returnPartial',
		});
		assert.deepStrictEqual({
			tasks: result.data.tasks,
			next: result.nextLink, serverDate: result.serverDate, retryAfterSeconds: result.retryAfterSeconds,
			requests: requests.map(({ url }) => ({
				origin: url.origin, path: url.pathname, repository: url.searchParams.get('with_repo'),
				archived: url.searchParams.get('is_archived'), since: url.searchParams.get('since'),
				size: url.searchParams.get('per_page'), counts: url.searchParams.get('include_counts'),
				page: url.searchParams.get('page'), cursor: url.searchParams.get('cursor'),
			})),
		}, {
			tasks: [1, 2].map(number => ({ ...task, id: `task-${number}` })),
			next: `?cursor=cursor-4&${scope}`, serverDate, retryAfterSeconds: 120,
			requests: [
				{ page: '1', cursor: null }, { page: '2', cursor: null }, { page: null, cursor: 'cursor-3' },
			].map(pagination => ({
				origin: apiBaseUri, path: '/agents/tasks', repository: 'false', archived: 'true', since: date,
				size: '100', counts: 'false', ...pagination,
			})),
		});
	});

	test('successful list polling hints are exposed without blocking unrelated work', () => runWithFakedTimers({ startTime: Date.parse(date) }, async () => {
		const { service, client, requests } = setup(({ url }) => url.pathname === '/agents/tasks'
			? Response.json({ tasks: [] }, { headers: { 'retry-after': '120' } })
			: Response.json({ id: 'env', name: 'Environment', kind: 'managed-sandbox', status: 'online' }));
		try {
			const page = await client.tasks.list(cancellationToken());
			await client.environments.get('env', cancellationToken());
			assert.deepStrictEqual({ retryAfterSeconds: page.retryAfterSeconds, attempts: requests.map(request => request.at - Date.parse(date)) }, {
				retryAfterSeconds: 120, attempts: [0, 0],
			});
		} finally {
			service.dispose();
		}
	}));

	test('automation discovery preserves public metadata without inventing internal fields or defaults', async () => {
		const tools: readonly AutomationToolGroup[] = [{
			id: 'issues', title: 'Issues', tools: [
				{ id: 'github/issue_read', title: 'Read issue', description: 'Read an issue.', scope: 'read' },
			],
		}, { id: 'empty', tools: [] }];
		const triggers: readonly AutomationTriggerDefinition[] = [{
			id: 'interval', title: 'Schedule', description: 'Runs on a schedule.', supports_run_now: true,
			fields: [
				{ id: 'cadence', label: 'Cadence', type: 'string_array', required: true, options: ['hourly', 'daily', 'weekly'] },
				{ id: 'minute_utc', label: 'UTC minute', type: 'integer', required: false, options: ['0', '15', '30', '45'] },
				{ id: 'write_scope', label: 'Write scope', type: 'string', required: false, options: ['trigger', 'repository'] },
			],
		}, { title: 'No fields', description: '', fields: [] }];
		const { client } = setup(request => Response.json(request.url.pathname.endsWith('/tools') ? tools : triggers));
		assert.deepStrictEqual(await Promise.all([
			client.automations.listTools(cancellationToken()), client.automations.listTriggers(cancellationToken()),
		]), [tools, triggers]);
	});

	for (const wrapped of [false, true]) {
		test(`trigger catalog accepts ${wrapped ? 'wrapped' : 'array'} responses`, async () => {
			const { client } = setup(() => Response.json(wrapped ? { triggers: triggerDefinitions } : triggerDefinitions));
			assert.deepStrictEqual(await client.automations.listTriggers(cancellationToken()), triggerDefinitions);
		});
	}

	for (const method of ['listTools', 'listTriggers'] as const) {
		test(`${method} returns an empty catalog without pagination or additional requests`, async () => {
			const { client, requests } = setup(() => Response.json([], { headers: { link: '<https://example.test/next>; rel="next"' } }));
			const result = await client.automations[method](cancellationToken());
			assert.deepStrictEqual({ result, requests: requests.length }, { result: [], requests: 1 });
		});

		test(`${method} requires an uncancelled signal before acquiring credentials`, async () => {
			const { client, identities, requests } = setup(() => Response.json([]));
			const controller = store.add(new CancellationTokenSource());
			controller.cancel();
			await assert.rejects(client.automations[method](controller.token), isCancellationError);
			assert.deepStrictEqual({ identities: identities.length, requests: requests.length }, { identities: 0, requests: 0 });
		});
	}

	for (const invalid of [
		{ method: 'listTools', name: 'a wrapped catalog', data: { tools: toolGroups } },
		{ method: 'listTools', name: 'a group without tools', data: [{ id: 'issues' }] },
		{ method: 'listTools', name: 'a tool without a description', data: [{ id: 'issues', tools: [{ id: 'github/issue_read' }] }] },
		{ method: 'listTools', name: 'an invalid permission scope', data: [{ id: 'issues', tools: [{ id: 'tool', description: '', scope: 'admin' }] }] },
		{ method: 'listTools', name: 'a null optional name', data: [{ ...toolGroups[0], name: null }] },
		{ method: 'listTriggers', name: 'an invalid wrapped catalog', data: { triggers: null } },
		{ method: 'listTriggers', name: 'missing fields', data: [{ title: 'Schedule', description: '' }] },
		{ method: 'listTriggers', name: 'a missing required-field flag', data: [{ ...triggerDefinitions[0], fields: [{ name: 'types' }] }] },
		{ method: 'listTriggers', name: 'non-string options', data: [{ ...triggerDefinitions[0], fields: [{ name: 'types', required: true, options: [1] }] }] },
		{ method: 'listTriggers', name: 'an invalid field type', data: [{ ...triggerDefinitions[0], fields: [{ id: 'types', required: true, type: 'boolean' }] }] },
		{ method: 'listTriggers', name: 'a non-string field label', data: [{ ...triggerDefinitions[0], field_labels: { types: 1 } }] },
		{ method: 'listTriggers', name: 'a non-boolean run-now flag', data: [{ ...triggerDefinitions[0], supports_run_now: 'false' }] },
	] as const) {
		test(`${invalid.method} rejects ${invalid.name}`, async () => {
			const { client } = setup(() => Response.json(invalid.data));
			await assert.rejects(client.automations[invalid.method](cancellationToken()), SchemaError);
		});
	}

	test('rejects run history belonging to a different automation', async () => {
		const { client } = setup(() => Response.json({ tasks: [{ ...task, automation_id: 'other' }] }));
		await assert.rejects(client.automations.listRuns(automation.id, cancellationToken()), /did not belong/);
	});

	for (const operation of [
		{ name: 'list', status: 201, run: (client: IGitHubAccountClient) => client.automations.list(repository, cancellationToken()) },
		{ name: 'get', status: 201, run: (client: IGitHubAccountClient) => client.automations.get(repository, automation.id, cancellationToken()) },
		{ name: 'getConfiguration', status: 201, run: (client: IGitHubAccountClient) => client.automations.getConfiguration(repository, cancellationToken()) },
		{ name: 'create', status: 200, run: (client: IGitHubAccountClient) => client.automations.create(repository, automation, cancellationToken()) },
		{ name: 'update', status: 201, run: (client: IGitHubAccountClient) => client.automations.update(repository, automation.id, { name: 'Updated' }, cancellationToken()) },
		{ name: 'delete', status: 200, run: (client: IGitHubAccountClient) => client.automations.delete(repository, automation.id, cancellationToken()) },
		{ name: 'dispatch', status: 200, run: (client: IGitHubAccountClient) => client.automations.dispatch(repository, automation.id, { event: 'manual' }, cancellationToken()) },
		{ name: 'listRuns', status: 201, run: (client: IGitHubAccountClient) => client.automations.listRuns(automation.id, cancellationToken()) },
		{ name: 'listTools', status: 201, run: (client: IGitHubAccountClient) => client.automations.listTools(cancellationToken()) },
		{ name: 'listTriggers', status: 201, run: (client: IGitHubAccountClient) => client.automations.listTriggers(cancellationToken()) },
	]) {
		test(`${operation.name} rejects an undocumented HTTP ${operation.status} success`, async () => {
			const { client, requests } = setup(() => Response.json(automation, { status: operation.status }));
			await assert.rejects(operation.run(client), { kind: 'malformedResponse' });
			assert.strictEqual(requests.length, 1);
		});
	}

	test('retains only documented diagnostics and response metadata', async () => {
		const response = {
			message: 'Invalid revision', documentation_url: 'https://docs.github.com', code: 'stale_revision',
			errors: [{ code: 'custom', message: 'Retry later' }],
			activation_context: { version: 2, sequence: '1', traceparent: 'parent', tracestate: 'state' },
		};
		const { client, requests } = setup(() => Response.json({
			...response,
			internal: 'not-public',
			errors: response.errors.map(error => ({ ...error, internal: 'not-public' })),
			activation_context: { ...response.activation_context, internal: 'not-public' },
		}, {
			status: 409, headers: { 'x-github-request-id': 'ABCD:1234:5678:90AB:CDEF', 'retry-after': '2' },
		}));
		await assert.rejects(client.automations.update(repository, automation.id, { name: 'New name' }, cancellationToken()), error => {
			assert.ok(error instanceof ApiRequestError);
			assert.deepStrictEqual({
				status: error.statusCode, response: error.response, requestId: error.requestId,
				retryAfterSeconds: error.retryAfterSeconds, rawBody: error.responseBody, outcome: error.outcome,
				attempts: requests.length,
			}, { status: 409, response, requestId: 'ABCD:1234:5678:90AB:CDEF', retryAfterSeconds: 2, rawBody: undefined, outcome: undefined, attempts: 1 });
			return true;
		});
	});

	test('missing configuration disables only Mission Control operations', async () => {
		const { client, identities, requests } = setup(() => Response.json([]), { ...clientOptions(), missionControl: undefined });
		await assert.rejects(client.automations.list(repository, cancellationToken()), /No approved Mission Control API endpoint/);
		const emails = await client.users.listEmails(cancellationToken());
		assert.deepStrictEqual({ emails, requests: requests.length, identities: identities.length }, {
			emails: [], requests: 1, identities: 1,
		});
	});

	test('coalesces safe reads without letting one cancelled caller abort a peer', async () => {
		const started = new DeferredPromise<void>();
		const response = new DeferredPromise<Response>();
		const { client, requests } = setup(() => {
			void started.complete();
			return response.p;
		});
		const controller = store.add(new CancellationTokenSource());
		const first = client.automations.list(repository, controller.token);
		const rejected = assert.rejects(first, isCancellationError);
		const second = client.automations.list(repository, cancellationToken());
		await started.p;
		await timeout(0);
		controller.cancel();
		await rejected;
		await response.complete(Response.json(emptyPage));
		const page = await second;
		assert.deepStrictEqual({ data: page.data, attempts: requests.length, aborted: requests[0].cancellationToken?.isCancellationRequested }, {
			data: emptyPage, attempts: 1, aborted: false,
		});
	});

	test('revalidates safe reads with the cached status, Link and a new server Date', async () => {
		const nextLink = `${apiBaseUri}${collection}/v2?page=2`;
		let calls = 0;
		const { client, requests } = setup(() => ++calls === 1
			? Response.json(emptyPage, { headers: { etag: '"one"', link: `<${nextLink}>; rel="next"` } })
			: new Response(null, { status: 304, headers: { etag: 'W/"two"', date: serverDate } }));
		await client.automations.list(repository, cancellationToken());
		const second = await client.automations.list(repository, cancellationToken());
		const third = await client.automations.list(repository, cancellationToken());
		assert.deepStrictEqual({
			second, third, validators: requests.map(request => new Headers(request.init.headers).get('If-None-Match')),
		}, {
			second: { data: emptyPage, nextLink, serverDate }, third: { data: emptyPage, nextLink, serverDate },
			validators: [null, '"one"', 'W/"two"'],
		});
	});

	test('a cached unexpected success status cannot become a valid automation page through 304', async () => {
		let calls = 0;
		const { client } = setup(() => ++calls === 1
			? Response.json(emptyPage, { status: 202, headers: { etag: '"pending"' } })
			: new Response(null, { status: 304 }));
		await assert.rejects(client.automations.list(repository, cancellationToken()), { kind: 'malformedResponse' });
		await assert.rejects(client.automations.list(repository, cancellationToken()), { kind: 'malformedResponse' });
	});

	test('a server no-store directive removes an existing validator and prevents caching', async () => {
		let calls = 0;
		const { client, requests } = setup(() => Response.json(emptyPage, {
			headers: ++calls === 1 ? { etag: '"one"' } : { etag: '"two"', 'cache-control': 'no-store' },
		}));
		await client.automations.list(repository, cancellationToken());
		await client.automations.list(repository, cancellationToken());
		await client.automations.list(repository, cancellationToken());
		assert.deepStrictEqual(requests.map(request => new Headers(request.init.headers).get('If-None-Match')), [null, '"one"', null]);
	});

	for (const failure of ['network', 'body', 408, 500, 501, 502, 503, 504] as const) {
		test(`ordinary reads retain one transient retry for ${failure}`, () => runWithFakedTimers({}, async () => {
			let calls = 0;
			const { service, client, requests } = setup(() => {
				if (++calls === 1) {
					if (failure === 'network') {
						throw new Error('network unavailable');
					}
					if (failure === 'body') {
						return new Response(new ReadableStream<Uint8Array>({ pull: controller => controller.error(new Error('connection lost')) }));
					}
					return Response.json({}, { status: failure });
				}
				return Response.json(emptyPage);
			});
			try {
				const page = await client.automations.list(repository, cancellationToken());
				const delay = requests[1].at - requests[0].at;
				assert.deepStrictEqual({ data: page.data, attempts: requests.length, delayed: delay >= 1000 && delay < 1250 }, {
					data: emptyPage, attempts: 2, delayed: true,
				});
			} finally {
				service.dispose();
			}
		}));
	}

	for (const refusal of [
		{ status: 429, retryAfter: '2', delay: 2000 },
		{ status: 429, retryAfter: undefined, delay: 5_000 },
		{ status: 429, retryAfter: '0', delay: 5_000 },
		{ status: 429, retryAfter: 'invalid', delay: 5_000 },
		{ status: 403, retryAfter: '2', delay: 2000 },
		{ status: 403, retryAfter: undefined, delay: 0 },
		{ status: 503, retryAfter: 'Thu, 01 Jan 2026 00:00:02 GMT', delay: 2000 },
	]) {
		test(`HTTP ${refusal.status} with Retry-After ${refusal.retryAfter} surfaces the failure and gates subsequent work`, () => runWithFakedTimers({ startTime: Date.parse(date) }, async () => {
			let calls = 0;
			const { service, client, requests } = setup(() => ++calls === 1
				? Response.json({ message: 'Refused', documentation_url: 'https://docs.github.com' }, {
					status: refusal.status, headers: refusal.retryAfter === undefined ? {} : { 'retry-after': refusal.retryAfter },
				})
				: Response.json({ tasks: [] }));
			try {
				await assert.rejects(client.automations.list(repository, cancellationToken()), { statusCode: refusal.status });
				const afterFailure = requests.length;
				await client.tasks.list(cancellationToken());
				assert.deepStrictEqual({ afterFailure, attempts: requests.length, delay: requests[1].at - requests[0].at }, {
					afterFailure: 1, attempts: 2, delay: refusal.delay,
				});
			} finally {
				service.dispose();
			}
		}));
	}

	test('a waking hint and GitHub-shaped quota headers do not park Mission Control', () => runWithFakedTimers({ startTime: Date.parse(date) }, async () => {
		const { service, client, requests } = setup(request => request.url.pathname.endsWith('/connect')
			? Response.json({ environment_status: 'waking' }, {
				status: 202, headers: { 'retry-after': '1', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Date.now() / 1000 + 60) },
			})
			: Response.json(emptyPage));
		try {
			const waking = await client.environments.connect('environment-1', cancellationToken());
			await client.automations.list(repository, cancellationToken());
			assert.deepStrictEqual({ waking, delay: requests[1].at - requests[0].at }, {
				waking: { status: 202, data: { environment_status: 'waking' }, retryAfterSeconds: 1 }, delay: 0,
			});
		} finally {
			service.dispose();
		}
	}));

	test('cooldowns survive client release without blocking GitHub REST or another account', () => runWithFakedTimers({ startTime: Date.parse(date) }, async () => {
		let refused = false;
		const { service, client, acquire, requests } = setup(request => {
			if (!refused && request.url.host === 'api.githubcopilot.com') {
				refused = true;
				return Response.json({}, { status: 429, headers: { 'retry-after': '2' } });
			}
			return Response.json(request.url.host === 'api.github.com' ? [] : emptyPage);
		});
		try {
			await assert.rejects(client.automations.list(repository, cancellationToken()), { kind: 'rateLimit' });
			await client.users.listEmails(cancellationToken());
			const options = clientOptions();
			const other = acquire({ ...options, authorization: { ...options.authorization, sessionId: 'second' } }).client;
			await other.automations.list(repository, cancellationToken());
			client.dispose();
			const reacquired = acquire().client;
			await reacquired.automations.list(repository, cancellationToken());
			assert.deepStrictEqual(requests.map(request => request.at - Date.parse(date)), [0, 0, 0, 2000]);
		} finally {
			service.dispose();
		}
	}));

	test('environment credentials and sensitive listings are neither shared nor cached', async () => {
		const { client, requests } = setup(request => Response.json(request.url.pathname.endsWith('/connect')
			? connection
			: [{ id: 'environment-1', name: 'Cloud', kind: 'managed-sandbox', status: 'online' }], { headers: { etag: '"credential"' } }));
		const connections = await Promise.all([client.environments.connect('environment-1', cancellationToken()), client.environments.connect('environment-1', cancellationToken())]);
		await Promise.all([client.environments.list(cancellationToken()), client.environments.list(cancellationToken())]);
		await client.environments.list(cancellationToken());
		assert.deepStrictEqual({
			connections, attempts: requests.length, validators: requests.map(request => new Headers(request.init.headers).get('If-None-Match')),
		}, { connections: [{ status: 200, data: connection }, { status: 200, data: connection }], attempts: 5, validators: Array(5).fill(null) });
	});

	suite('environment ports', () => {
		const gateway = 'https://api.github.com/cmc_internal/api/agents';
		const forwarded: ForwardedPort = { port: 3030, url: 'https://preview.example.test', visibility: 'private' };

		function portsOptions(): GitHubClientOptions {
			const options = clientOptions();
			return { ...options, missionControl: { endpoint: { ...options.missionControl!.endpoint, portsApiBaseUri: gateway } } };
		}

		test('reads authoritative forwarding state through the approved gateway without caching or sharing', async () => {
			let ports: readonly ForwardedPort[] = [];
			const { client, requests } = setup(request => {
				if (request.url.pathname === '/agents/tasks') {
					return Response.json({ tasks: [] });
				}
				if (request.init.method === 'PUT') {
					ports = [forwarded];
					return Response.json(forwarded);
				}
				if (request.init.method === 'DELETE') {
					ports = [];
					return new Response(null, { status: 204 });
				}
				return Response.json({ ports }, { headers: { etag: '"private"' } });
			}, portsOptions());

			const before = await client.environments.listPorts('env', cancellationToken());
			const result = await client.environments.forwardPort('env', 3030, cancellationToken());
			const during = await Promise.all([
				client.environments.listPorts('env', cancellationToken()),
				client.environments.listPorts('env', cancellationToken()),
			]);
			await client.environments.stopForwardingPort('env', 3030, cancellationToken());
			const after = await client.environments.listPorts('env', cancellationToken());
			await client.tasks.list(cancellationToken());

			assert.deepStrictEqual({
				before, result, during, after,
				requests: requests.map(({ url, init }) => ({
					url: url.href, method: init.method, body: init.body,
					integration: new Headers(init.headers).get('Copilot-Integration-Id'),
					validator: new Headers(init.headers).get('If-None-Match'),
				})),
			}, {
				before: [], result: forwarded, during: [[forwarded], [forwarded]], after: [],
				requests: [
					{ url: `${gateway}/environments/env/ports`, method: 'GET' },
					{ url: `${gateway}/environments/env/ports/3030`, method: 'PUT', body: '{"visibility":"private"}' },
					{ url: `${gateway}/environments/env/ports`, method: 'GET' },
					{ url: `${gateway}/environments/env/ports`, method: 'GET' },
					{ url: `${gateway}/environments/env/ports/3030`, method: 'DELETE' },
					{ url: `${gateway}/environments/env/ports`, method: 'GET' },
					{ url: `${apiBaseUri}/agents/tasks`, method: 'GET' },
				].map(request => ({ body: undefined, ...request, integration: 'test-integration', validator: null })),
			});
		});

		test('accepts port bounds and rejects invalid ports before sending a request', async () => {
			const { client, requests } = setup(request => Response.json({ ...forwarded, port: Number(request.url.pathname.split('/').at(-1)) }), portsOptions());
			const bounds = await Promise.all([1, 65535].map(port => client.environments.forwardPort('env', port, cancellationToken())));
			for (const port of [0, -1, 65536, 1.5, NaN, Infinity]) {
				for (const method of ['forwardPort', 'stopForwardingPort'] as const) {
					await assert.rejects(async () => client.environments[method]('env', port, cancellationToken()), { kind: 'validation' });
				}
			}
			assert.deepStrictEqual({ ports: bounds.map(value => value.port), requests: requests.length }, { ports: [1, 65535], requests: 2 });
		});

		test('requires an approved ports gateway for every operation', async () => {
			const { client, requests } = setup(() => Response.json({ ports: [] }));
			await assert.rejects(client.environments.listPorts('env', cancellationToken()), { kind: 'validation' });
			await assert.rejects(client.environments.forwardPort('env', 3030, cancellationToken()), { kind: 'validation' });
			await assert.rejects(client.environments.stopForwardingPort('env', 3030, cancellationToken()), { kind: 'validation' });
			assert.deepStrictEqual(requests, []);
		});

		test('does not send other port routes, methods, or forwarding visibility to any endpoint', async () => {
			const { providers, requests } = setup(() => Response.json(forwarded), portsOptions());
			const client = new MissionControlClient(providers.missionControl);
			const valid: ApiRequest = { method: 'PUT', path: '/environments/env/ports/3030', body: { visibility: 'private' }, expectedStatus: 200 };
			const invalid: readonly Partial<ApiRequest>[] = [
				{ path: '/tasks/task-1' },
				{ path: '/environments/env/ports' },
				{ path: '/environments/env/ports/0' },
				{ path: '/environments/env/ports/65536' },
				{ path: '/environments/env/ports/03030' },
				{ path: '/environments/env/ports/3030?visibility=public' },
				{ path: '/environments/../ports/3030' },
				{ path: '/environments/env%2Fother/ports/3030' },
				{ path: '/environments/%zz/ports/3030' },
				{ method: 'GET', path: '/environments/env/ports?visibility=public', body: undefined },
				{ method: 'GET', path: '/environments/env/ports/', body: undefined },
				{ method: 'GET', path: '/Environments/env/PORTS', body: undefined },
				{ method: 'GET', path: '/environments/env/%70orts', body: undefined },
				{ method: 'GET', path: '/environments/env/ports.json', body: undefined },
				{ method: 'GET', path: '/./environments/env/ports?visibility=public', body: undefined },
				{ method: 'GET', path: '/%2e/environments/env/ports', body: undefined },
				{ method: 'GET', path: '/../agents/environments/env/ports', body: undefined },
				{ method: 'GET', path: '/environments/a%0Ab/ports?visibility=public', body: undefined },
				{ method: 'DELETE', path: '/x/../environments/env/ports/0', body: undefined },
				{ method: 'DELETE', path: '/environments/env/ports/0', body: undefined },
				{ method: 'DELETE', path: '/environments/env/ports/3030?visibility=public' },
				{ method: 'POST' },
				{ method: 'DELETE' },
				{ method: 'GET', body: undefined },
				{ body: undefined },
				{ body: { visibility: 'public' } },
				{ body: { visibility: 'private', extra: true } },
			];
			for (const request of invalid) {
				await assert.rejects(client.request({ ...valid, ...request }, cancellationToken(), response => response.data), { kind: 'validation' });
			}
			assert.deepStrictEqual(requests, []);
		});

		test('rejects malformed lists and treats an invalid forward receipt as indeterminate', async () => {
			let response: object = {};
			const { client } = setup(() => Response.json(response), portsOptions());
			for (response of [
				{}, { ports: null }, { ports: [{ ...forwarded, port: 0 }] },
				{ ports: [{ ...forwarded, visibility: 'public' }] },
				...['javascript:alert(1)', 'http://preview.example.test', 'https://user:password@preview.example.test', 'https://preview.example.test/\n'].map(url => ({ ports: [{ ...forwarded, url }] })),
			]) {
				await assert.rejects(client.environments.listPorts('env', cancellationToken()), SchemaError);
			}
			response = { ...forwarded, port: 3031 };
			await assert.rejects(client.environments.forwardPort('env', 3030, cancellationToken()), { outcome: 'indeterminate' });
		});

		test('does not replay a failed forwarding mutation and preserves safe failure details', async () => {
			const { client, requests } = setup(() => Response.json({ code: 'environment_compute_changed', message: 'private response' }, { status: 503 }), portsOptions());
			await assert.rejects(client.environments.forwardPort('env', 3030, cancellationToken()), error => {
				assert.ok(error instanceof ApiRequestError);
				assert.deepStrictEqual({
					code: error.code, status: error.statusCode, outcome: error.outcome,
					privateContent: JSON.stringify(error).includes('private response'), attempts: requests.length,
				}, { code: 'environment_compute_changed', status: 503, outcome: 'indeterminate', privateContent: false, attempts: 1 });
				return true;
			});
		});
	});

	test('mints identity credentials only on the approved gateway without sharing or caching', async () => {
		const options = clientOptions();
		const identity = { token: 'identity-secret', expires_in: 3600, expires_at: date };
		const { client, requests } = setup(() => Response.json(identity, { headers: { etag: '"private"' } }), {
			...options,
			missionControl: { endpoint: { ...options.missionControl!.endpoint, identityApiBaseUri: 'https://api.github.com/cmc_internal/api/agents' } },
		});
		const credentials = await Promise.all([client.environments.mintIdentityToken(cancellationToken()), client.environments.mintIdentityToken(cancellationToken())]);
		assert.deepStrictEqual({
			credentials,
			requests: requests.map(request => ({
				url: request.url.href, method: request.init.method, body: request.init.body,
				integration: new Headers(request.init.headers).get('Copilot-Integration-Id'),
				validator: new Headers(request.init.headers).get('If-None-Match'),
			})),
		}, {
			credentials: [identity, identity],
			requests: Array.from({ length: 2 }, () => ({
				url: 'https://api.github.com/cmc_internal/api/agents/environments/tokens',
				method: 'POST', body: '{}', integration: 'test-integration', validator: null,
			})),
		});
	});

	test('does not guess an identity endpoint when its gateway is not configured', async () => {
		const { client, requests } = setup(() => Response.json({ token: 'must-not-be-requested' }));
		await assert.rejects(client.environments.mintIdentityToken(cancellationToken()), { kind: 'validation' });
		assert.deepStrictEqual(requests, []);
	});

	test('negotiates task feed credentials on the approved gateway without caching or coalescing', async () => {
		const feed = {
			url: 'wss://relay.example.test/?access_token=feed-secret',
			subprotocol: 'json.webpubsub.azure.v1', group: 'opaque-group',
			expires_at: date, reconnect_after: date, expires_in: 600_000, reconnect_in: 480_000, frame_schema_version: 1,
		};
		const options = clientOptions();
		const { client, requests } = setup(request => Response.json(request.url.pathname.endsWith('/feed/connect')
			? { ...feed, access_token: 'unused-secret', hub: 'unused-hub', wps_endpoint: 'wss://unused.example.test/' }
			: { tasks: [] }, {
			headers: { etag: '"credential"' },
		}), {
			...options,
			missionControl: { endpoint: { ...options.missionControl!.endpoint, feedApiBaseUri: 'https://api.github.com/cmc_internal/api/agents' } },
		});
		const connections = await Promise.all([client.tasks.connectFeed(cancellationToken()), client.tasks.connectFeed(cancellationToken())]);
		await client.tasks.list(cancellationToken());
		assert.deepStrictEqual({
			connections,
			requests: requests.map(request => ({
				url: request.url.href, method: request.init.method,
				integration: new Headers(request.init.headers).get('Copilot-Integration-Id'),
				validator: new Headers(request.init.headers).get('If-None-Match'),
			})),
		}, {
			connections: [feed, feed],
			requests: [
				{ url: 'https://api.github.com/cmc_internal/api/agents/feed/connect', method: 'GET', integration: 'test-integration', validator: null },
				{ url: 'https://api.github.com/cmc_internal/api/agents/feed/connect', method: 'GET', integration: 'test-integration', validator: null },
				{ url: 'https://api.githubcopilot.com/agents/tasks', method: 'GET', integration: 'test-integration', validator: null },
			],
		});
	});

	test('does not guess a feed endpoint when its gateway is not configured', async () => {
		const { client, requests } = setup(() => Response.json({}));
		await assert.rejects(client.tasks.connectFeed(cancellationToken()), { kind: 'validation' });
		assert.deepStrictEqual(requests, []);
	});

	for (const status of [401, 403, 404, 503]) {
		test(`feed negotiation HTTP ${status} preserves retry diagnostics without credentials`, async () => {
			const options = clientOptions();
			const { client, requests } = setup(() => Response.json({ message: 'feed-secret', access_token: 'feed-secret' }, {
				status, headers: { 'retry-after': '30' },
			}), {
				...options,
				missionControl: { endpoint: { ...options.missionControl!.endpoint, feedApiBaseUri: 'https://api.github.com/cmc_internal/api/agents' } },
			});
			await assert.rejects(client.tasks.connectFeed(cancellationToken()), error => {
				assert.ok(error instanceof ApiRequestError);
				assert.deepStrictEqual({
					status: error.statusCode, retry: error.retryAfterSeconds, attempts: requests.length,
					containsSecret: JSON.stringify(error).includes('feed-secret'),
				}, { status, retry: 30, attempts: 1, containsSecret: false });
				return true;
			});
		});
	}

	test('sensitive HTTP failures do not retain credentials in messages or diagnostics', async () => {
		const secret = 'do-not-retain-this-credential';
		const { client } = setup(() => Response.json({ message: secret, documentation_url: secret, access_token: secret }, {
			status: 403, headers: { 'x-github-request-id': 'ABCD:1234:5678:90AB:CDEF' },
		}));
		await assert.rejects(client.environments.connect('environment-1', cancellationToken()), error => {
			assert.ok(error instanceof ApiRequestError);
			assert.deepStrictEqual({
				kind: error.kind, details: error.response, body: error.responseBody, requestId: error.requestId,
				containsSecret: `${error.message}${JSON.stringify(error)}`.includes(secret),
			}, { kind: 'authorization', details: undefined, body: undefined, requestId: 'ABCD:1234:5678:90AB:CDEF', containsSecret: false });
			return true;
		});
	});

	for (const errorBody of [
		{ error_code: 'rate_limit_exceeded', limited_resource: 'token_mint' },
		{ code: 'environment_compute_terminal' },
		{ error_code: 'future_code' },
	]) {
		test(`sensitive requests retain safe codes without retaining response content: ${JSON.stringify(errorBody)}`, async () => {
			const { client, requests } = setup(() => Response.json({ ...errorBody, message: 'private credential', access_token: 'private credential' }, {
				status: 409, headers: { 'x-github-request-id': 'ABCD:1234:5678:90AB:CDEF' },
			}));
			await assert.rejects(client.environments.connect('environment-1', cancellationToken()), error => {
				assert.ok(error instanceof ApiRequestError);
				assert.deepStrictEqual({
					code: error.code, limitedResource: error.limitedResource, requestId: error.requestId,
					privateContent: JSON.stringify(error).includes('private credential'), requests: requests.length,
				}, {
					code: errorBody.error_code ?? errorBody.code, limitedResource: errorBody.limited_resource,
					requestId: 'ABCD:1234:5678:90AB:CDEF', privateContent: false, requests: 1,
				});
				return true;
			});
		});
	}

	test('a known unavailable capability is not retried even when its status is 501', async () => {
		const { client, requests } = setup(request => request.url.pathname.endsWith('/tasks')
			? Response.json({ error_code: 'not_implemented' }, { status: 501, headers: { 'retry-after': '300' } })
			: Response.json(emptyPage));
		await assert.rejects(client.tasks.list(cancellationToken()), { code: 'not_implemented', statusCode: 501 });
		assert.strictEqual(requests.length, 1);
		await client.automations.list(repository, cancellationToken());
	});

	for (const replacement of ['replacement', 'token-selected', 'token-second', undefined]) {
		test(`a rejected credential retries only with a new grant for the same account: ${replacement}`, async () => {
			let token: string | undefined = 'token-selected';
			const { client, requests } = setup(() => {
				token = replacement;
				return requests.length === 1
					? Response.json({ error_code: 'unauthenticated' }, { status: 401 })
					: Response.json({ tasks: [] });
			}, clientOptions(), { onDidChange: Event.None, getToken: () => token });
			if (replacement === 'replacement') {
				await client.tasks.list(cancellationToken());
			} else {
				await assert.rejects(client.tasks.list(cancellationToken()), { statusCode: 401, code: 'unauthenticated' });
			}
			assert.strictEqual(requests.length, replacement === 'replacement' ? 2 : 1);
		});
	}

	test('authentication recovery retries at most once when the replacement is also rejected', async () => {
		let token = 'old';
		const { client, requests } = setup(() => {
			token = 'replacement';
			return Response.json({ error_code: 'unauthenticated' }, { status: 401 });
		}, clientOptions(), {
			onDidChange: Event.None,
			getToken: () => token,
		});
		await assert.rejects(client.tasks.list(cancellationToken()), { statusCode: 401, code: 'unauthenticated' });
		assert.strictEqual(requests.length, 2);
	});

	test('a sandbox quota does not block unrelated Mission Control reads', () => runWithFakedTimers({}, async () => {
		const { client, requests } = setup(request => request.url.pathname === '/agents/tasks' && request.init.method === 'POST'
			? Response.json({ error_code: 'rate_limit_exceeded', limited_resource: 'sandbox' }, { status: 429, headers: { 'retry-after': '2' } })
			: Response.json({ tasks: [] }));
		await assert.rejects(client.tasks.create({ prompt: 'test', environment_id: 'github-sandbox' }, cancellationToken()), { code: 'rate_limit_exceeded' });
		await client.tasks.list(cancellationToken());
		await assert.rejects(client.tasks.create({ prompt: 'test', environment_id: 'github-sandbox' }, cancellationToken()), { code: 'rate_limit_exceeded' });
		assert.deepStrictEqual(requests.map(request => request.at - requests[0].at), [0, 0, 2000]);
	}));

	test('a token-mint quota gates credential requests without blocking inventory reads', () => runWithFakedTimers({}, async () => {
		let connections = 0;
		const { client, requests } = setup(request => request.url.pathname.endsWith('/connect')
			? ++connections === 1
				? Response.json({ error_code: 'rate_limit_exceeded', limited_resource: 'token_mint' }, { status: 403, headers: { 'retry-after': '2' } })
				: Response.json(connection)
			: Response.json({ tasks: [] }));
		await assert.rejects(client.environments.connect('environment-1', cancellationToken()), { kind: 'rateLimit', code: 'rate_limit_exceeded' });
		await client.tasks.list(cancellationToken());
		await client.environments.connect('environment-1', cancellationToken());
		assert.deepStrictEqual(requests.map(request => request.at - requests[0].at), [0, 0, 2000]);
	}));

	test('credential replacement never automatically replays a mutation', async () => {
		let token = 'old';
		const { client, requests } = setup(() => {
			token = 'replacement';
			return Response.json({ error_code: 'unauthenticated' }, { status: 401 });
		}, clientOptions(), { onDidChange: Event.None, getToken: () => token });
		await assert.rejects(client.tasks.create({ prompt: 'test' }, cancellationToken()), { statusCode: 401, code: 'unauthenticated' });
		assert.strictEqual(requests.length, 1);
	});

	test('reconnect validates the client identity and keeps credential requests uncacheable', async () => {
		const { client, requests } = setup(() => Response.json(connection, { headers: { etag: '"credential"' } }));
		const result = await client.environments.reconnect('environment-1', connection.client_id, cancellationToken());
		await assert.rejects(client.environments.reconnect('environment-1', 'different-client', cancellationToken()), { outcome: 'indeterminate' });
		assert.deepStrictEqual({
			result, routes: requests.map(request => request.url.pathname + request.url.search),
			validators: requests.map(request => new Headers(request.init.headers).get('If-None-Match')),
		}, {
			result: { status: 200, data: connection },
			routes: ['/agents/environments/environment-1/reconnect?client_id=client-1', '/agents/environments/environment-1/reconnect?client_id=different-client'],
			validators: [null, null],
		});
	});

	for (const operation of ['create', 'dispatch', 'connect', 'events', 'ahpEvents'] as const) {
		for (const failure of ['network', 'body', 'server'] as const) {
			test(`${operation} does not retry a ${failure} failure`, async () => {
				const { client, requests } = setup(() => {
					if (failure === 'network') {
						throw new Error('failed');
					}
					if (failure === 'body') {
						return new Response(new ReadableStream<Uint8Array>({ pull: controller => controller.error(new Error('private response content')) }));
					}
					return Response.json({}, { status: 503 });
				});
				const pending = operation === 'create' ? client.automations.create(repository, automation, cancellationToken())
					: operation === 'dispatch' ? client.automations.dispatch(repository, automation.id, { event: 'manual' }, cancellationToken())
						: operation === 'connect' ? client.environments.connect('environment-1', cancellationToken())
							: operation === 'events' ? client.tasks.getEvents(task.id, cancellationToken())
								: client.tasks.getAhpEvents(task.id, cancellationToken());
				await assert.rejects(pending, operation === 'events' || operation === 'ahpEvents'
					? { kind: failure === 'server' ? 'server' : 'network' }
					: { kind: failure === 'server' ? 'server' : 'network', outcome: 'indeterminate' });
				assert.strictEqual(requests.length, 1);
			});
		}
	}

	test('dispatched mutations with an invalid response remain indeterminate', async () => {
		const { client } = setup(() => Response.json({}, { status: 201 }));
		await assert.rejects(client.automations.create(repository, automation, cancellationToken()), { outcome: 'indeterminate' });
	});

	test('cancelling a queued mutation does not claim it was dispatched', async () => {
		const started = new DeferredPromise<void>();
		const response = new DeferredPromise<void>();
		const { client, requests } = setup(async () => {
			void started.complete();
			await response.p;
			return Response.json(emptyPage);
		});
		const reads = Array.from({ length: 8 }, (_, index) => client.automations.list({ ...repository, repo: `repo-${index}` }, cancellationToken()));
		await started.p;
		await timeout(0);
		const controller = store.add(new CancellationTokenSource());
		const rejected = assert.rejects(client.automations.create(repository, automation, controller.token), isCancellationError);
		await timeout(0);
		controller.cancel();
		await rejected;
		await response.complete();
		await Promise.all(reads);
		assert.strictEqual(requests.length, 8);
	});

	test('invalidates mapped caches and cancels in-flight work on credential replacement', async () => {
		let token = 'original';
		let reads = 0;
		const started = new DeferredPromise<void>();
		const lateResponse = new DeferredPromise<Response>();
		const { client, requests } = setup(request => {
			if (request.url.pathname === '/agents/tasks') {
				return Response.json({ tasks: [] });
			}
			if (++reads === 2) {
				void started.complete();
				return lateResponse.p;
			}
			return Response.json(emptyPage, { headers: { etag: `"${token}"` } });
		}, clientOptions(), { onDidChange: Event.None, getToken: () => token });
		await client.automations.list(repository, cancellationToken());
		const rejected = assert.rejects(client.automations.list(repository, cancellationToken()), { kind: 'unknown', message: 'GitHub credential generation was superseded' });
		await started.p;
		token = 'replacement';
		await client.tasks.list(cancellationToken());
		await rejected;
		await lateResponse.complete(Response.json(emptyPage, { headers: { etag: '"obsolete"' } }));
		await client.automations.list(repository, cancellationToken());
		assert.deepStrictEqual(requests.map(({ init }) => {
			const headers = new Headers(init.headers);
			return [headers.get('Authorization'), headers.get('If-None-Match')];
		}), [
			['Bearer original', null], ['Bearer original', '"original"'],
			['Bearer replacement', null], ['Bearer replacement', null],
		]);
	});

	test('releasing the client cancels work and prevents further domain requests', async () => {
		const started = new DeferredPromise<void>();
		const response = new DeferredPromise<Response>();
		const { client, requests } = setup(() => {
			void started.complete();
			return response.p;
		});
		const rejected = assert.rejects(client.automations.list(repository, cancellationToken()));
		await started.p;
		client.dispose();
		await rejected;
		await response.complete(Response.json(emptyPage));
		await assert.rejects(client.automations.list(repository, cancellationToken()), isCancellationError);
		assert.deepStrictEqual({ attempts: requests.length, aborted: requests[0].cancellationToken?.isCancellationRequested }, { attempts: 1, aborted: true });
	});

	test('does not follow a redirect for a credential-minting GET', async () => {
		const { client, requests } = setup(() => new Response(null, { status: 307, headers: { location: '/agents/other' } }));
		await assert.rejects(client.environments.connect('environment-1', cancellationToken()), { statusCode: 307 });
		assert.strictEqual(requests.length, 1);
	});

	test('task acknowledgements discard their bodies and representations remain distinct', async () => {
		let cancelled = false;
		const { client, requests } = setup(request => request.url.pathname.endsWith('/steer')
			? new Response(new ReadableStream<Uint8Array>({ cancel: () => { cancelled = true; } }), { status: 202 })
			: Response.json({ events: [], total: 0 }));
		await client.tasks.abort(task.id, cancellationToken());
		const [events, ahpEvents] = await Promise.all([client.tasks.getEvents(task.id, cancellationToken()), client.tasks.getAhpEvents(task.id, cancellationToken())]);
		assert.deepStrictEqual({
			cancelled, events: [events.data, ahpEvents],
			requests: requests.map(({ init }) => [init.method, init.body, new Headers(init.headers).get('Accept')]),
		}, {
			cancelled: true, events: [{ events: [], total: 0 }, { events: [], total: 0 }],
			requests: [
				['POST', '{"type":"abort"}', 'application/json'],
				['GET', undefined, 'application/json'], ['GET', undefined, 'application/vnd.github.ahp+json'],
			],
		});
	});

	test('rejects a task response with a different ID', async () => {
		const { client } = setup(() => Response.json({ ...task, id: 'other-task' }));
		await assert.rejects(client.tasks.get(task.id, cancellationToken()), new SchemaError('Task response did not match the requested task'));
	});

	test('preserves independent task and session client attribution in lists and details', async () => {
		const clients = [
			{ integration_id: 'copilot-developer-cli', slug: 'copilot-cli', creator: false },
			{ integration_id: 'vscode-chat', slug: 'copilot-vscode', creator: true },
			{ integration_id: 'future-client', slug: 'future-client', creator: false },
		];
		const sessions = [{ id: 'session-1', state: 'idle', created_at: date, clients: clients.map(client => ({ ...client, creator: false })) }];
		const response = { ...task, clients, sessions };
		const { client } = setup(request => Response.json(request.url.pathname === '/agents/tasks' ? { tasks: [response] } : response));
		const listed = await client.tasks.list(cancellationToken());
		const detail = await client.tasks.get(task.id, cancellationToken());
		assert.deepStrictEqual({ listed: listed.data.tasks[0].clients, task: detail.clients, sessions: detail.sessions }, {
			listed: clients, task: clients, sessions,
		});
	});

	test('rejects malformed client attribution rather than dropping it', async () => {
		for (const clients of [
			[{ integration_id: 'vscode-chat', slug: 'copilot-vscode', creator: 'true' }],
			[{ integration_id: 'vscode-chat', slug: '', creator: true }],
		]) {
			const { client } = setup(() => Response.json({ ...task, clients }));
			await assert.rejects(client.tasks.get(task.id, cancellationToken()), SchemaError);
		}
	});

	for (const identity of ['task', 'session']) {
		test(`rejects whitespace-only ${identity} identifiers before returning creation receipts`, async () => {
			const response = identity === 'task' ? { ...task, id: ' ' }
				: { ...task, sessions: [{ id: '\t\n', state: 'idle', created_at: date }] };
			const { client } = setup(() => Response.json(response, { status: 201 }));
			await assert.rejects(client.tasks.create({ prompt: 'Work' }, cancellationToken()), MutationUncertainError);
		});
	}

	test('creation and reservation claims preserve receipts and serialize repository names on the wire', async () => {
		const requestId = 'ABCD:1234:5678:90AB:CDEF';
		const { client, requests } = setup(({ init }) => {
			const reserve = JSON.parse(String(init.body)).reserve === true;
			return Response.json({
				...task, ...(reserve ? { reserved: true, reservation_expires_at: date } : { claimed: true }),
			}, { status: reserve ? 201 : 200, headers: { 'x-github-request-id': requestId } });
		});
		const results = [
			await client.tasks.create({ prompt: '', repositories: [repository], reserve: true }, cancellationToken()),
			await client.tasks.create({ prompt: 'Work', repositories: [repository], reserved_task_id: task.id }, cancellationToken()),
		];
		assert.deepStrictEqual({
			receipts: results.map(result => ({ status: result.status, data: result.data, requestId: result.metadata?.requestId })),
			bodies: requests.map(request => JSON.parse(String(request.init.body))),
		}, {
			receipts: [
				{ status: 201, data: { ...task, reserved: true, reservation_expires_at: date }, requestId },
				{ status: 200, data: { ...task, claimed: true }, requestId },
			],
			bodies: [
				{ prompt: '', repositories: [{ owner: 'owner', name: 'repo' }], reserve: true },
				{ prompt: 'Work', repositories: [{ owner: 'owner', name: 'repo' }], reserved_task_id: task.id },
			],
		});
	});

	test('model discovery preserves catalog metadata and uses its API version only for the models route', async () => {
		const catalog = {
			data: [{
				id: 'future-model', name: 'Future', version: '2', model_picker_enabled: false, policy: { state: 'disabled' },
				billing: { multiplier: 2, tiers: [{ name: 'future-tier', multiplier: 3 }] },
				capabilities: { family: 'future', supports: { vision: true, tool_calls: true, reasoning_effort: ['future-effort'] } },
			}],
			default_model: 'future-model',
		};
		const options = clientOptions();
		const { client, requests } = setup(({ url }) => Response.json(url.pathname.endsWith('/swe/models') ? catalog : { tasks: [] }), {
			...options, missionControl: { endpoint: { ...options.missionControl!.endpoint, apiVersion: '2022-11-28' } },
		});
		const result = await client.missionControlModels.list(cancellationToken());
		await client.tasks.list(cancellationToken());
		assert.deepStrictEqual({
			catalog: result,
			requests: requests.map(request => ({ path: request.url.pathname, version: new Headers(request.init.headers).get('X-GitHub-Api-Version') })),
		}, {
			catalog,
			requests: [
				{ path: '/agents/swe/models', version: '2026-06-01' },
				{ path: '/agents/tasks', version: '2022-11-28' },
			],
		});
	});

	test('tasks use their existing contracts and configured service routes', async () => {
		const { client, requests } = setup(request => request.init.method === 'DELETE' ? new Response(null, { status: 204 })
			: Response.json(task, { status: request.init.method === 'POST' && request.url.pathname === '/agents/tasks' ? 201 : 200 }));
		const results = [
			(await client.tasks.create({ prompt: 'Do the task' }, cancellationToken())).data,
			await client.tasks.get(task.id, cancellationToken()),
			await client.tasks.update(task.id, { name: 'Renamed' }, cancellationToken()),
			await client.tasks.setArchived(task.id, true, cancellationToken()),
			await client.tasks.setArchived(task.id, false, cancellationToken()),
			await client.tasks.delete(task.id, cancellationToken()),
		];
		assert.deepStrictEqual({ results, routes: requests.map(request => request.url.pathname) }, {
			results: [task, task, task, task, task, undefined],
			routes: ['/agents/tasks', '/agents/tasks/task-1', '/agents/tasks/task-1', '/agents/tasks/task-1/archive', '/agents/tasks/task-1/unarchive', '/agents/tasks/task-1'],
		});
	});

	test('AHP history checks its complete frame count without restricting paginated raw events', async () => {
		const frames = [{
			session_id: 'session-1', ns: 'ahp', seq: 0, at: date,
			payload: { kind: 'message', data: { channel: 'session:1', action: { type: 'session/delta', extra: 'preserved' }, serverSeq: 1 } },
		}];
		const rawEvents = [{ id: 'event-1', timestamp: date, parentId: null, type: 'message', data: { content: 'hello' } }];
		let total = frames.length;
		const { client } = setup(({ init }) => Response.json(new Headers(init.headers).get('Accept') === 'application/vnd.github.ahp+json'
			? { events: frames, total }
			: { events: rawEvents, total: 2 }));
		const history = await client.tasks.getAhpEvents(task.id, cancellationToken());
		for (const inconsistentTotal of [0, 2]) {
			total = inconsistentTotal;
			await assert.rejects(client.tasks.getAhpEvents(task.id, cancellationToken()), SchemaError);
		}
		const page = await client.tasks.getEvents(task.id, cancellationToken());
		assert.deepStrictEqual({ history, page: page.data }, {
			history: { events: frames, total: 1 }, page: { events: rawEvents, total: 2 },
		});
	});

	test('transport isolates version/integration representations and read execution policies', async () => {
		const account = { host: 'api.githubcopilot.com', accountId: '101' };
		const requests: Headers[] = [];
		const transport = store.add(new GitHubTransport(async (_url, init) => {
			requests.push(new Headers(init?.headers));
			return Response.json({}, { headers: { etag: '"one"' } });
		}));
		const request: GitHubRestRequest = { method: 'GET', url: `${apiBaseUri}/agents/tasks`, rateLimitResource: 'agents' };
		await transport.rest(account, 'token', request, cancellationToken());
		await transport.rest(account, 'token', { ...request, apiVersion: null }, cancellationToken());
		await transport.rest(account, 'token', { ...request, apiVersion: null, integrationId: 'integration' }, cancellationToken());
		await Promise.all([
			transport.rest(account, 'token', { ...request, retry: false }, cancellationToken()),
			transport.rest(account, 'token', request, cancellationToken()),
			transport.rest(account, 'token', { ...request, followRedirects: false }, cancellationToken()),
		]);
		assert.deepStrictEqual(requests.map(headers => [headers.get('X-GitHub-Api-Version'), headers.get('Copilot-Integration-Id'), headers.get('If-None-Match')]), [
			['2022-11-28', null, null], [null, null, null], [null, 'integration', null],
			['2022-11-28', null, '"one"'], ['2022-11-28', null, '"one"'], ['2022-11-28', null, '"one"'],
		]);
	});
});
