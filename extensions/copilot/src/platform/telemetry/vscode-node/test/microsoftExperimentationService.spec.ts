/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Extension } from 'vscode';
import { getExperimentationServiceFromConfig, IExperimentationService } from 'vscode-tas-client';
import { mock } from '../../../../util/common/test/simpleMock';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { CopilotToken, createTestExtendedTokenInfo } from '../../../authentication/common/copilotToken';
import { CopilotTokenStore, ICopilotTokenStore } from '../../../authentication/common/copilotTokenStore';
import { AuthProviderId, ConfigKey } from '../../../configuration/common/configurationService';
import { DefaultsOnlyConfigurationService } from '../../../configuration/common/defaultsOnlyConfigurationService';
import { InMemoryConfigurationService } from '../../../configuration/test/common/inMemoryConfigurationService';
import { INTEGRATION_ID } from '../../../endpoint/common/licenseAgreement';
import { IEnvService } from '../../../env/common/envService';
import { IVSCodeExtensionContext } from '../../../extContext/common/extensionContext';
import { ILogService } from '../../../log/common/logService';
import { IFetcherService, Response } from '../../../networking/common/fetcherService';
import { MockExtensionContext } from '../../../test/node/extensionContext';
import { createTrackingIdGetter, ITelemetryService, TelemetryDestination, TelemetryEventProperties, TelemetryTrustedValue } from '../../common/telemetry';
import { UserInfoStore } from '../../node/baseExperimentationService';
import { MicrosoftExperimentationService } from '../microsoftExperimentationService';

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<typeof import('vscode')>(),
	env: { appRoot: '', devDeviceId: 'test-device' },
	workspace: { isAgentManaged: false },
	extensions: { getExtension: () => undefined },
}));

vi.mock('vscode-tas-client', () => ({
	TargetPopulation: { Public: 'public', Insiders: 'insider' },
	getExperimentationServiceFromConfig: vi.fn(),
}));

const treatments = new Map<string, boolean | number | string>();

class MockTASClient extends mock<IExperimentationService>() {
	override readonly initializePromise = Promise.resolve();
	override readonly initialFetch = Promise.resolve();
	override getTreatmentVariable<T extends boolean | number | string>(_configId: string, name: string): T | undefined {
		return treatments.get(name) as T | undefined;
	}
	override readonly getTreatmentVariableAsync = vi.fn(async () => undefined);
	override readonly dispose = vi.fn();
}

class ExperimentationExtensionContext extends mock<IVSCodeExtensionContext>() {
	override extension = new class extends mock<Extension<void>>() {
		override id = 'GitHub.copilot-chat';
		override packageJSON = { version: '1.0.0' };
	}();
	override globalState = Object.assign(new MockExtensionContext().globalState, { setKeysForSync: () => { } });
}

describe('MicrosoftExperimentationService endpoint routing', () => {
	const store = new DisposableStore();
	const clients: MockTASClient[] = [];
	const endpoints = [
		'https://exp.enterprise.githubcopilot.com/api/v1/assignments',
		'https://exp.business.githubcopilot.com/api/v1/assignments',
		'https://exp.individual.githubcopilot.com/api/v1/assignments',
	];
	const emptyAssignments = '{"featureVariables":{},"assignmentContext":""}';

	function response(status = 200, body = emptyAssignments) {
		return Response.fromText(status, '', new Headers(), body, 'test-stub');
	}

	function fetchAssignments() {
		const config = vi.mocked(getExperimentationServiceFromConfig).mock.calls.at(-1)![0];
		const userParams = Object.fromEntries(config.assignmentsFilterProviders!.flatMap(provider => [...provider.getFilters()]));
		const init = { method: 'POST' as const, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userParams }) };
		return (config.assignmentsFetch ?? config.fetch)!(config.assignmentsEndpoint!, init);
	}

	beforeEach(() => {
		clients.length = 0;
		treatments.clear();
		vi.mocked(getExperimentationServiceFromConfig).mockClear();
		vi.mocked(getExperimentationServiceFromConfig).mockImplementation(() => {
			const client = new MockTASClient();
			clients.push(client);
			return client;
		});
	});

	afterEach(() => {
		store.clear();
		vi.useRealTimers();
	});

	function createService(token?: CopilotToken, state: ICopilotTokenStore['authenticationState'] = token ? 'signedIn' : 'signedOut', provider = AuthProviderId.GitHub, context = new ExperimentationExtensionContext(), telemetry: (tokens: ICopilotTokenStore) => ITelemetryService = () => new class extends mock<ITelemetryService>() { }()) {
		const tokens = store.add(new CopilotTokenStore());
		tokens.authenticationState = state;
		tokens.copilotToken = token;
		const configuration = store.add(new InMemoryConfigurationService(
			store.add(new DefaultsOnlyConfigurationService()),
			new Map([[ConfigKey.Shared.AuthProvider, provider]]),
		));
		const env = new class extends mock<IEnvService>() {
			override isPreRelease() { return false; }
			override getVersion() { return '1.0.0'; }
		}();
		const log = new class extends mock<ILogService>() {
			override trace(): void { }
			override warn(): void { }
		}();
		const fetcher = new class extends mock<IFetcherService>() {
			override fetch = vi.fn<IFetcherService['fetch']>(async () => response());
			override makeAbortController() { return new AbortController(); }
		}();
		const service = store.add(new MicrosoftExperimentationService(
			telemetry(tokens),
			context,
			env,
			tokens,
			configuration,
			fetcher,
			log,
		));
		return { service, tokens, configuration, fetcher };
	}

	for (const token of [undefined, new CopilotToken(createTestExtendedTokenInfo({ endpoints: undefined }))]) {
		it(`sends the integrator only in assignment userParams when ${token ? 'signed in' : 'signed out'}`, async () => {
			const { service, fetcher } = createService(token);
			await service.hasTreatments();
			await fetchAssignments();
			const config = vi.mocked(getExperimentationServiceFromConfig).mock.calls.at(-1)![0];
			const legacyFilters = Object.fromEntries(config.filterProviders!.flatMap(provider => [...provider.getFilters()]));
			expect({
				requests: fetcher.fetch.mock.calls.map(([, options]) => ({
					integratorId: JSON.parse(options.body!).userParams.integratorid,
					headers: options.headers,
				})),
				legacyIntegratorId: legacyFilters.integratorid,
			}).toEqual({
				requests: [{ integratorId: INTEGRATION_ID, headers: { 'Content-Type': 'application/json' } }],
				legacyIntegratorId: undefined,
			});
		});

		it(`configures ${token ? 'individual routing without a token endpoint' : 'discovery when signed out'}`, async () => {
			const { service } = createService(token);
			await service.hasTreatments();
			const configs = vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => ({
				endpoint: config.assignmentsEndpoint,
				hasLegacyFilters: !!config.filterProviders?.length,
				hasAssignmentsFilters: !!config.assignmentsFilterProviders?.length,
				hasTransport: typeof config.fetch === 'function',
			}));
			expect(configs).toEqual([{
				endpoint: token ? endpoints[2] : endpoints[0],
				hasLegacyFilters: true,
				hasAssignmentsFilters: true,
				hasTransport: true,
			}]);
		});
	}

	it('switches between discovered and account routing even on the same host', async () => {
		const { service, tokens } = createService();
		await service.hasTreatments();
		tokens.authenticationState = 'signedIn';
		tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ endpoints: { exp: 'https://exp.enterprise.githubcopilot.com///' } }));
		await service.hasTreatments();
		tokens.authenticationState = 'unknown';
		tokens.copilotToken = undefined;
		tokens.authenticationState = 'signedOut';
		await service.hasTreatments();
		expect(vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => config.assignmentsEndpoint).filter(Boolean)).toEqual([
			endpoints[0],
			'https://exp.enterprise.githubcopilot.com/api/v1/assignments',
			endpoints[0],
		]);
	});

	it('waits for discovered auth and does not recreate for token refreshes with unchanged targeting', async () => {
		const { service, tokens } = createService(undefined, 'unknown');
		await service.hasTreatments();
		tokens.authenticationState = 'signedIn';
		const info = createTestExtendedTokenInfo({ token: 'tid=user;refresh=1', endpoints: { exp: 'https://exp.individual.githubcopilot.com' } });
		tokens.copilotToken = new CopilotToken(info);
		await service.hasTreatments();
		tokens.copilotToken = new CopilotToken({ ...info, token: 'tid=user;refresh=2' });
		await service.hasTreatments();
		expect(vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => config.assignmentsEndpoint)).toEqual([
			undefined,
			'https://exp.individual.githubcopilot.com/api/v1/assignments',
		]);
	});

	async function contextWithCachedUserInfo() {
		const context = new ExperimentationExtensionContext();
		await context.globalState.update(UserInfoStore.SKU_STORAGE_KEY, 'free_limited_copilot');
		await context.globalState.update(UserInfoStore.IS_FCV1_STORAGE_KEY, false);
		await context.globalState.update(UserInfoStore.IS_SN_STORAGE_KEY, false);
		await context.globalState.update(UserInfoStore.IS_VSCODE_TEAM_MEMBER_STORAGE_KEY, false);
		await context.globalState.update(UserInfoStore.ORGANIZATION_LIST_STORAGE_KEY, []);
		return context;
	}

	it('replaces signed-out assignments when a late token has no endpoint and cached user info matches', async () => {
		const { service, tokens } = createService(undefined, 'signedOut', AuthProviderId.GitHub, await contextWithCachedUserInfo());
		await service.hasTreatments();
		tokens.authenticationState = 'signedIn';
		tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ token: 'tid=late-user', endpoints: undefined }));
		await service.hasTreatments();
		expect(vi.mocked(getExperimentationServiceFromConfig).mock.calls.filter(([config]) => config.assignmentsEndpoint).map(([config]) => ({
			endpoint: config.assignmentsEndpoint,
			tid: config.assignmentsFilterProviders?.[0].getFilters().get('copilottrackingid'),
		}))).toEqual([
			{ endpoint: endpoints[0], tid: undefined },
			{ endpoint: 'https://exp.individual.githubcopilot.com/api/v1/assignments', tid: 'late-user' },
		]);
	});

	it('refreshes changed targeting on the same endpoint without fetching through a superseded delegate', async () => {
		const info = createTestExtendedTokenInfo({ token: 'tid=first', endpoints: { exp: 'https://exp.individual.githubcopilot.com' } });
		const { service, tokens } = createService(new CopilotToken(info));
		await service.hasTreatments();
		const originalConfig = vi.mocked(getExperimentationServiceFromConfig).mock.calls[0][0];
		tokens.copilotToken = new CopilotToken({ ...info, token: 'tid=second', enterprise_list: [42] });
		await service.hasTreatments();
		const configs = vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => config);
		expect(configs.map(config => {
			const filters = config.assignmentsFilterProviders?.[0].getFilters();
			return [filters?.get('copilottrackingid'), filters?.get('github_core_businessid')];
		})).toEqual([['first', ''], ['second', '42']]);
		expect(() => originalConfig.fetch!('https://exp.individual.githubcopilot.com/api/v1/assignments', { method: 'POST', headers: {}, body: '{}' })).toThrow('Canceled');
		expect(clients.map(client => client.getTreatmentVariableAsync.mock.calls.length)).toEqual([0, 0]);
	});

	for (const { plan, individual, provider, state } of [
		{ plan: 'business', individual: false, provider: AuthProviderId.GitHub, state: 'signedIn' },
		{ plan: 'enterprise', individual: false, provider: AuthProviderId.GitHub, state: 'signedIn' },
		{ plan: 'unknown', individual: true, provider: AuthProviderId.GitHub, state: 'signedIn' },
		{ plan: 'individual', individual: true, provider: AuthProviderId.GitHubEnterprise, state: 'signedIn' },
	] as const) {
		it(`requires an explicit endpoint for ${plan}, ${provider}, ${state}`, async () => {
			const token = state === 'signedIn' ? new CopilotToken(createTestExtendedTokenInfo({ sku: 'test-paid-sku', copilot_plan: plan, individual, endpoints: undefined })) : undefined;
			const { service } = createService(token, state, provider);
			await service.hasTreatments();
			expect(vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => config.assignmentsEndpoint)).toEqual([undefined]);
		});
	}

	it('starts managed assignments when a refreshed token supplies the explicit endpoint', async () => {
		const info = createTestExtendedTokenInfo({ token: 'tid=user;refresh=1', copilot_plan: 'enterprise', individual: false, endpoints: undefined });
		const { service, tokens } = createService(new CopilotToken(info), 'signedIn', AuthProviderId.GitHubEnterprise);
		await service.hasTreatments();
		tokens.copilotToken = new CopilotToken({ ...info, endpoints: { exp: 'https://exp.example.ghe.com' } });
		await service.hasTreatments();
		expect(vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => config.assignmentsEndpoint)).toEqual([
			undefined,
			'https://exp.example.ghe.com/api/v1/assignments',
		]);
	});

	for (const state of ['unknown', 'signedIn'] as const) {
		it(`refreshes legacy targeting without a new endpoint when auth is ${state}`, async () => {
			const info = createTestExtendedTokenInfo({ token: 'tid=user', sku: 'business', copilot_plan: 'business', individual: false, endpoints: undefined });
			const { service, tokens } = createService(new CopilotToken(info), state, AuthProviderId.GitHubEnterprise);
			await service.hasTreatments();
			const snapshots = () => vi.mocked(getExperimentationServiceFromConfig).mock.calls.map(([config]) => ({
				endpoint: config.assignmentsEndpoint,
				legacy: Object.fromEntries(config.filterProviders![0].getFilters()),
			}));
			const before = snapshots()[0];
			tokens.copilotToken = new CopilotToken({ ...info, sku: 'enterprise', organization_list: ['vscode'] });
			await service.hasTreatments();
			const after = snapshots().at(-1)!;
			tokens.copilotToken = new CopilotToken({ ...info, sku: 'enterprise', organization_list: ['vscode'] });
			await service.hasTreatments();
			expect({
				endpoints: [before.endpoint, after.endpoint],
				skus: [before.legacy['X-GitHub-Copilot-SKU'], after.legacy['X-GitHub-Copilot-SKU']],
				orgs: [before.legacy['X-GitHub-Copilot-OrganizationList'], after.legacy['X-GitHub-Copilot-OrganizationList']],
				delegates: clients.length,
				refreshes: clients.map(client => client.getTreatmentVariableAsync.mock.calls.length),
			}).toEqual({
				endpoints: [undefined, undefined],
				skus: ['business', 'enterprise'],
				orgs: ['', 'vscode'],
				delegates: 2,
				refreshes: [0, 0],
			});
		});
	}

	for (const failure of ['network', 'http', 'json', 'schema', 'timeout'] as const) {
		it(`discovers and reuses an empty assignment after ${failure} failure even with enterprise auth configured`, async () => {
			const staleToken = new CopilotToken(createTestExtendedTokenInfo({ token: 'tid=previous-user' }));
			const { service, fetcher } = createService(staleToken, 'signedOut', AuthProviderId.GitHubEnterprise);
			await service.hasTreatments();
			vi.useFakeTimers();
			fetcher.fetch.mockImplementationOnce(async (_url, options) => {
				switch (failure) {
					case 'network': throw new Error('Blocked');
					case 'http': return response(403, 'Forbidden');
					case 'json': return response(200, '<html>Blocked</html>');
					case 'schema': return response(200, '{"featureVariables":[],"assignmentContext":""}');
					case 'timeout': return new Promise<Response>((_resolve, reject) => {
						options.signal!.addEventListener('abort', () => reject(new Error('Aborted')));
					});
				}
			});
			const pending = fetchAssignments();
			if (failure === 'timeout') {
				await vi.advanceTimersByTimeAsync(1000);
			}
			const result = await pending;
			await fetchAssignments();
			expect({
				urls: fetcher.fetch.mock.calls.map(([url]) => url),
				identities: fetcher.fetch.mock.calls.map(([, options]) => JSON.parse(options.body!).userParams.copilottrackingid),
				body: await result.json(),
				firstAborted: fetcher.fetch.mock.calls[0][1].signal?.aborted,
			}).toEqual({
				urls: [endpoints[0], endpoints[1], endpoints[1]],
				identities: [undefined, undefined, undefined],
				body: { featureVariables: {}, assignmentContext: '' },
				firstAborted: true,
			});
		});
	}

	for (const winner of [0, 1, 2, undefined] as const) {
		it(`staggers discovery and cancels outstanding work with ${winner === undefined ? 'a shared deadline' : `winner ${winner}`}`, async () => {
			const { service, fetcher } = createService();
			await service.hasTreatments();
			vi.useFakeTimers();
			const start = Date.now();
			const starts: number[] = [];
			const cancelled: string[] = [];
			fetcher.fetch.mockImplementation(async (url, options) => {
				starts.push(Date.now() - start);
				if (winner !== undefined && url === endpoints[winner]) {
					return response();
				}
				return new Promise<Response>((_resolve, reject) => {
					options.signal!.addEventListener('abort', () => {
						cancelled.push(url);
						reject(new Error('Aborted'));
					});
				});
			});
			let settledAt: number | undefined;
			const pending = fetchAssignments().finally(() => { settledAt = Date.now() - start; });
			const checked = winner === undefined
				? expect(pending).rejects.toThrow('Signed-out TAS discovery timed out')
				: expect(pending).resolves.toMatchObject({ status: 200 });
			await vi.advanceTimersByTimeAsync(4999);
			const beforeDeadline = settledAt;
			await vi.advanceTimersByTimeAsync(1);
			await checked;
			await vi.advanceTimersByTimeAsync(1000);
			const count = winner === undefined ? 3 : winner + 1;
			expect({
				urls: fetcher.fetch.mock.calls.map(([url]) => url),
				starts,
				beforeDeadline,
				settledAt,
				cancelled,
				timers: vi.getTimerCount(),
			}).toEqual({
				urls: endpoints.slice(0, count),
				starts: [0, 1000, 2000].slice(0, count),
				beforeDeadline: winner === undefined ? undefined : winner * 1000,
				settledAt: winner === undefined ? 5000 : winner * 1000,
				cancelled: endpoints.slice(0, winner ?? 3),
				timers: 0,
			});
		});
	}

	it('a late successful loser cannot replace the remembered winner', async () => {
		const { service, fetcher } = createService();
		await service.hasTreatments();
		vi.useFakeTimers();
		let complete: ((response: Response) => void) | undefined;
		fetcher.fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }));
		const pending = fetchAssignments();
		await vi.advanceTimersByTimeAsync(1000);
		await pending;
		complete!(response());
		await vi.advanceTimersByTimeAsync(0);
		await fetchAssignments();
		expect(fetcher.fetch.mock.calls.map(([url]) => url)).toEqual([endpoints[0], endpoints[1], endpoints[1]]);
	});

	it('does not hedge a remembered host and rediscovers after it stops responding', async () => {
		const { service, fetcher } = createService();
		await service.hasTreatments();
		vi.useFakeTimers();
		await fetchAssignments();
		fetcher.fetch.mockImplementationOnce(() => new Promise<Response>(() => { }));
		const timedOut = expect(fetchAssignments()).rejects.toThrow('Signed-out TAS discovery timed out');
		await vi.advanceTimersByTimeAsync(5000);
		await timedOut;
		fetcher.fetch.mockImplementationOnce(() => new Promise<Response>(() => { }));
		const rediscovered = fetchAssignments();
		await vi.advanceTimersByTimeAsync(1000);
		await rediscovered;
		expect(fetcher.fetch.mock.calls.map(([url]) => url)).toEqual([endpoints[0], endpoints[0], endpoints[0], endpoints[1]]);
	});

	it('rejects after one attempt per host, retries on the next fetch, and replaces a failed preferred host', async () => {
		const { service, fetcher, tokens } = createService();
		await service.hasTreatments();
		let workingEndpoint: string | undefined;
		fetcher.fetch.mockImplementation(async url => response(url === workingEndpoint ? 200 : 503));
		await expect(fetchAssignments()).rejects.toThrow('All signed-out TAS endpoints failed');
		workingEndpoint = endpoints[2];
		await fetchAssignments();
		workingEndpoint = endpoints[1];
		await fetchAssignments();
		await fetchAssignments();
		const discovered = fetcher.fetch.mock.calls.map(([url]) => url);
		tokens.authenticationState = 'signedIn';
		tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ endpoints: { exp: 'https://exp.individual.githubcopilot.com' } }));
		await service.hasTreatments();
		await fetchAssignments();
		expect({ discovered, signedIn: fetcher.fetch.mock.calls.slice(discovered.length).map(([url]) => url) }).toEqual({
			discovered: [...endpoints, ...endpoints, endpoints[2], endpoints[0], endpoints[1], endpoints[1]],
			signedIn: [endpoints[2]],
		});
	});

	it('does not continue discovery after sign-in revokes a pending anonymous fetch', async () => {
		const { service, fetcher, tokens } = createService();
		await service.hasTreatments();
		let complete: ((response: Response) => void) | undefined;
		fetcher.fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }));
		const pending = fetchAssignments();
		tokens.authenticationState = 'signedIn';
		tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ endpoints: { exp: 'https://exp.individual.githubcopilot.com' } }));
		await service.hasTreatments();
		complete!(response(503));
		await expect(pending).rejects.toThrow('Canceled');
		await fetchAssignments();
		expect(fetcher.fetch.mock.calls.map(([url]) => url)).toEqual([endpoints[0], endpoints[2]]);
	});

	function exposingService(token: CopilotToken | undefined, state: ICopilotTokenStore['authenticationState'], context = new ExperimentationExtensionContext()) {
		treatments.set('/vscode/copilotexpexposureevents', true);
		const sent: { destination: TelemetryDestination; properties: Record<string, string>; senderTrackingId: string | undefined }[] = [];
		const telemetry = (tokens: ICopilotTokenStore) => {
			const getSenderTrackingId = createTrackingIdGetter(tokens);
			return new class extends mock<ITelemetryService>() {
				override sendTelemetryEvent(_eventName: string, destination: TelemetryDestination, properties?: TelemetryEventProperties) {
					sent.push({ destination, properties: Object.fromEntries(Object.entries(properties ?? {}).map(([key, value]) => [key, value instanceof TelemetryTrustedValue ? value.value : value])), senderTrackingId: getSenderTrackingId() });
				}
				override setSharedProperty() { }
			}();
		};
		const created = createService(token, state, AuthProviderId.GitHub, context, telemetry);
		const config = () => vi.mocked(getExperimentationServiceFromConfig).mock.calls.at(-1)![0];
		const read = (flag: string, value: string) => {
			treatments.set(`/vscode/${flag}`, value);
			created.service.getTreatmentVariable(flag);
		};
		const exposures = () => sent.map(e => [e.properties.flag, e.properties['abexp.assignmentcontext'], e.destination.github ? 'github' : 'microsoft', e.senderTrackingId]);
		return { ...created, config, read, sent, exposures };
	}

	const userToken = (tid: string) => new CopilotToken(createTestExtendedTokenInfo({ token: `tid=${tid}`, endpoints: { exp: 'https://exp.individual.githubcopilot.com' } }));

	it('reports exposures with the current delegate\'s assignment context and the senders\' tracking ID, again for another account, and not when signed out', () => {
		const { tokens, config, read, exposures } = exposingService(userToken('a'), 'signedIn');
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		read('copilotchat.a', 'treatment');
		read('copilotchat.a', 'treatment');

		const superseded = config();
		tokens.copilotToken = userToken('b');
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-b;');
		superseded.telemetry.setSharedProperty('abexp.assignmentcontext', 'stale;');
		read('copilotchat.a', 'treatment');

		tokens.copilotToken = undefined;
		tokens.authenticationState = 'signedOut';
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-out;');
		read('copilotchat.a', 'treatment');

		expect(exposures()).toEqual([
			['copilotchat.a', 'ctx-a;', 'github', 'a'],
			['copilotchat.a', 'ctx-a;', 'microsoft', 'a'],
			['copilotchat.a', 'ctx-b;', 'github', 'b'],
			['copilotchat.a', 'ctx-b;', 'microsoft', 'b'],
		]);
	});

	it('sends a read made before the assignment context arrived once it does, once', async () => {
		const { config, read, exposures } = exposingService(userToken('a'), 'signedIn');
		read('copilotchat.a', 'treatment');
		expect(exposures()).toEqual([]);

		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		await Promise.resolve();
		expect(exposures()).toEqual([
			['copilotchat.a', 'ctx-a;', 'github', 'a'],
			['copilotchat.a', 'ctx-a;', 'microsoft', 'a'],
		]);

		read('copilotchat.a', 'treatment');
		expect(exposures()).toHaveLength(2);
	});

	it('sends a read made before sign-in settled once it has', async () => {
		const { tokens, config, read, exposures } = exposingService(undefined, 'unknown');
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		read('copilotchat.a', 'treatment');

		tokens.copilotToken = userToken('a');
		tokens.authenticationState = 'signedIn';
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		expect(exposures()).toEqual([]);

		await Promise.resolve();
		expect(exposures()).toEqual([
			['copilotchat.a', 'ctx-a;', 'github', 'a'],
			['copilotchat.a', 'ctx-a;', 'microsoft', 'a'],
		]);
	});

	it('sends reads made before the telemetry senders have a new token\'s tracking ID once they have it', async () => {
		const { tokens, config, read, exposures } = exposingService(undefined, 'signedIn', await contextWithCachedUserInfo());
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx;');
		read('copilotchat.a', 'treatment');
		const delegate = config();
		store.add(tokens.onDidChangeTokenData(() => read('copilotchat.b', 'treatment')));

		tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ token: 'tid=a', individual: false, endpoints: undefined }));
		expect(exposures()).toEqual([]);

		await Promise.resolve();
		expect(config()).toBe(delegate);
		expect(exposures()).toEqual([
			['copilotchat.a', 'ctx;', 'github', 'a'],
			['copilotchat.a', 'ctx;', 'microsoft', 'a'],
			['copilotchat.b', 'ctx;', 'github', 'a'],
			['copilotchat.b', 'ctx;', 'microsoft', 'a'],
		]);
	});

	for (const account of ['a', 'b']) {
		it(`${account === 'a' ? 'sends' : 'drops'} a read made while the delegate is replaced when the new assignment context arrives for ${account === 'a' ? 'the same' : 'another'} account`, async () => {
			const { tokens, config, read, exposures } = exposingService(userToken('a'), 'signedIn');
			config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
			const delegate = config();
			tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ token: 'tid=a', endpoints: { exp: 'https://exp.business.githubcopilot.com' } }));
			expect(config()).not.toBe(delegate);
			read('copilotchat.a', 'treatment');

			tokens.copilotToken = userToken(account);
			config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-new;');
			await Promise.resolve();
			expect(exposures()).toEqual(account === 'a' ? [
				['copilotchat.a', 'ctx-new;', 'github', 'a'],
				['copilotchat.a', 'ctx-new;', 'microsoft', 'a'],
			] : []);
		});
	}

	it('does not send pending reads if the gate is off once they can be sent', async () => {
		const { config, read, exposures } = exposingService(userToken('a'), 'signedIn');
		read('copilotchat.a', 'treatment');

		treatments.set('/vscode/copilotexpexposureevents', false);
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		await Promise.resolve();
		treatments.set('/vscode/copilotexpexposureevents', true);
		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		await Promise.resolve();
		expect(exposures()).toEqual([]);
	});

	it('takes the assignment context only from its shared property', async () => {
		const { config, read, exposures } = exposingService(userToken('a'), 'signedIn');
		config().telemetry.setSharedProperty('abexp.other', 'other;');
		read('copilotchat.a', 'treatment');
		await Promise.resolve();
		const beforeContext = exposures();

		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		config().telemetry.setSharedProperty('abexp.other', 'other;');
		await Promise.resolve();
		expect({ beforeContext, afterContext: exposures() }).toEqual({
			beforeContext: [],
			afterContext: [
				['copilotchat.a', 'ctx-a;', 'github', 'a'],
				['copilotchat.a', 'ctx-a;', 'microsoft', 'a'],
			],
		});
	});

	it('does not read a new delegate to send pending reads before anything else reads it', async () => {
		const { tokens, config, read, exposures } = exposingService(userToken('a'), 'signedIn');
		read('copilotchat.a', 'treatment');
		let delegateReads = 0;
		vi.mocked(getExperimentationServiceFromConfig).mockImplementationOnce(() => new class extends MockTASClient {
			override readonly initialFetch = new Promise<void>(() => { });
			override getTreatmentVariable<T extends boolean | number | string>(configId: string, name: string): T | undefined {
				delegateReads++;
				return super.getTreatmentVariable<T>(configId, name);
			}
		}());
		tokens.copilotToken = new CopilotToken(createTestExtendedTokenInfo({ token: 'tid=a', endpoints: { exp: 'https://exp.business.githubcopilot.com' } }));

		config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
		await Promise.resolve();
		const beforeRead = { delegateReads, exposures: exposures() };
		read('copilotchat.b', 'treatment');
		expect({ beforeRead, afterRead: exposures() }).toEqual({
			beforeRead: { delegateReads: 0, exposures: [] },
			afterRead: [
				['copilotchat.b', 'ctx-a;', 'github', 'a'],
				['copilotchat.b', 'ctx-a;', 'microsoft', 'a'],
				['copilotchat.a', 'ctx-a;', 'github', 'a'],
				['copilotchat.a', 'ctx-a;', 'microsoft', 'a'],
			],
		});
	});

	for (const account of ['a', 'b']) {
		it(`${account === 'a' ? 'sends reads under' : 'holds reads under'} assignments cached for ${account === 'a' ? 'the same account' : 'another account until fetched ones replace them'}`, async () => {
			const { tokens, config, read, exposures } = exposingService(userToken('a'), 'signedIn');
			const cached = { features: [], assignmentContext: 'ctx-a;', configs: [] };
			await config().memento.update('VSCode.ABExp.FeatureData', cached);
			tokens.copilotToken = account === 'a' ? new CopilotToken(createTestExtendedTokenInfo({ token: 'tid=a', endpoints: { exp: 'https://exp.business.githubcopilot.com' } })) : userToken('b');

			// Loaded by the new delegate, as the TAS client does when it is created.
			expect(config().memento.get('VSCode.ABExp.FeatureData')).toEqual(cached);
			config().telemetry.setSharedProperty('abexp.assignmentcontext', 'ctx-a;');
			read('copilotchat.a', 'treatment');
			await Promise.resolve();
			const cachedExposures = exposures();
			config().telemetry.setSharedProperty('abexp.assignmentcontext', `ctx-${account};`);
			await Promise.resolve();

			expect({ cachedExposures, fetchedExposures: exposures() }).toEqual(account === 'a' ? {
				cachedExposures: [['copilotchat.a', 'ctx-a;', 'github', 'a'], ['copilotchat.a', 'ctx-a;', 'microsoft', 'a']],
				fetchedExposures: [['copilotchat.a', 'ctx-a;', 'github', 'a'], ['copilotchat.a', 'ctx-a;', 'microsoft', 'a']],
			} : {
				cachedExposures: [],
				fetchedExposures: [['copilotchat.a', 'ctx-b;', 'github', 'b'], ['copilotchat.a', 'ctx-b;', 'microsoft', 'b']],
			});
		});
	}

	for (const [contextA, contextB] of [['ctx-a;', 'ctx-b;'], ['ctx;', 'ctx;']]) {
		it(`does not report a snapshot taken for one account after switching to another when the assignment context ${contextA === contextB ? 'is the same' : 'changes'}`, () => {
			const { service, tokens, config, read, exposures } = exposingService(userToken('a'), 'signedIn');
			config().telemetry.setSharedProperty('abexp.assignmentcontext', contextA);
			const reportForA = service.createExposureReporter();
			reportForA('copilotchat.snapshot', 'treatment');
			// After the delegate is replaced, before the telemetry senders have the new tracking ID.
			store.add(tokens.onDidChangeTokenData(() => reportForA('copilotchat.switching', 'treatment')));

			tokens.copilotToken = userToken('b');
			reportForA('copilotchat.loading', 'treatment');
			config().telemetry.setSharedProperty('abexp.assignmentcontext', contextB);
			reportForA('copilotchat.loaded', 'treatment');
			reportForA('copilotchat.snapshot', 'treatment');
			read('copilotchat.snapshot', 'treatment');

			expect(exposures()).toEqual([
				['copilotchat.snapshot', contextA, 'github', 'a'],
				['copilotchat.snapshot', contextA, 'microsoft', 'a'],
				['copilotchat.snapshot', contextB, 'github', 'b'],
				['copilotchat.snapshot', contextB, 'microsoft', 'b'],
			]);
		});
	}
});
