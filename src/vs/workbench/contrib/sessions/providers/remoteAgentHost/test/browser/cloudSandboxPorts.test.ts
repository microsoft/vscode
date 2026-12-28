/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { autorun, observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID, cloudSandboxAddress, CloudSandboxAuthenticationRequiredError, CloudSandboxPortForwardingEnabledSettingId, CloudSandboxRequestError, ICloudSandboxApiService, ICloudSandboxEnvironment, ICloudSandboxForwardedPort } from '../../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { CloudSandboxPortRelayResult, ICloudSandboxPortRelayRequest, ICloudSandboxPortRelayService } from '../../../../../../../platform/agentHost/common/cloudSandboxPortRelay.js';
import { IConfigurationChangeEvent } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MutationUncertainError } from '../../../../../../../platform/github/common/missionControl/missionControlClient.js';
import { RequestError } from '../../../../../../../platform/github/common/types.js';
import { NullLogService } from '../../../../../../../platform/log/common/log.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { ISession } from '../../../../../../services/sessions/common/session.js';
import { SessionPortsService } from '../../../../browser/sessionPorts/sessionPortsService.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../browser/sessionsProvidersService.js';
import { IAgentHostSessionsProvider } from '../../../../common/agentHostSessionsProvider.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../common/sessionsManagement.js';
import { ISessionsProvider } from '../../../../common/sessionsProvider.js';
import { CloudSandboxPortsProvider, createCloudSandboxEnvironmentResolver } from '../../browser/cloudSandboxPorts.js';
import { CLOUD_SANDBOX_TASK_PROVIDER_ID } from '../../browser/cloudSandboxTaskSessionsProvider.js';

function forwarded(port: number): ICloudSandboxForwardedPort {
	return { port, url: `https://sandbox-${port}.example.test` };
}

function sandboxProvider(environmentId: string): IAgentHostSessionsProvider {
	return upcastPartial<IAgentHostSessionsProvider>({ id: `agenthost-${environmentId}`, remoteAddress: cloudSandboxAddress(environmentId) });
}

function taskSession(taskId: string, providerId = CLOUD_SANDBOX_TASK_PROVIDER_ID): ISession {
	return upcastPartial<ISession>({ resource: URI.from({ scheme: 'test-session', path: `/${taskId}` }), sessionId: `${providerId}:${taskId}`, providerId });
}

/** The forwarded port numbers of the current session, or the kind of its state when none are loaded. */
function portsOf(service: SessionPortsService): readonly number[] | string {
	const state = service.current.get()?.state.get();
	return state?.kind === 'loaded' ? state.ports.map(item => item.port) : state?.kind ?? 'none';
}

interface IPendingList {
	readonly token: CancellationToken;
	readonly result: DeferredPromise<readonly ICloudSandboxForwardedPort[]>;
}

class TestCloudSandboxApiService extends mock<ICloudSandboxApiService>() {
	readonly calls: string[] = [];
	readonly lists: IPendingList[] = [];
	features: readonly string[] | undefined;
	environmentResult = async (id: string): Promise<ICloudSandboxEnvironment> => ({ id, status: 'online', capabilities: { features: this.features } });
	forwardResult = (port: number): Promise<ICloudSandboxForwardedPort> => Promise.resolve(forwarded(port));
	stopResult = (_port: number): Promise<void> => Promise.resolve();
	accessTokenResult = (): Promise<string | undefined> => Promise.resolve('test-token');

	override getEnvironment(id: string): Promise<ICloudSandboxEnvironment> {
		this.calls.push(`get ${id}`);
		return this.environmentResult(id);
	}

	override listPorts(environmentId: string, token: CancellationToken): Promise<readonly ICloudSandboxForwardedPort[]> {
		this.calls.push(`list ${environmentId}`);
		const result = new DeferredPromise<readonly ICloudSandboxForwardedPort[]>();
		this.lists.push({ token, result });
		return result.p;
	}

	override forwardPort(environmentId: string, port: number): Promise<ICloudSandboxForwardedPort> {
		this.calls.push(`forward ${environmentId} ${port}`);
		return this.forwardResult(port);
	}

	override async stopForwardingPort(environmentId: string, port: number): Promise<void> {
		this.calls.push(`stop ${environmentId} ${port}`);
		await this.stopResult(port);
	}

	override getForwardedPortAccessToken(environmentId: string, item: ICloudSandboxForwardedPort): Promise<string | undefined> {
		this.calls.push(`verify ${environmentId} ${item.port}`);
		return this.accessTokenResult();
	}

	takeCalls(): string[] {
		return this.calls.splice(0);
	}

	/** Completes the latest read and waits until the ports have applied it. */
	async completeList(ports: readonly ICloudSandboxForwardedPort[]): Promise<void> {
		await this.lists[this.lists.length - 1].result.complete(ports);
		await timeout(0);
	}

	/** Fails the latest read and waits until the ports have applied it. */
	async failList(error: Error): Promise<void> {
		await this.lists[this.lists.length - 1].result.error(error);
		await timeout(0);
	}
}

suite('CloudSandboxPortsProvider', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createPorts(options?: { readonly enabled?: boolean; readonly userChoice?: boolean; readonly sandboxAttached?: boolean; readonly relay?: ICloudSandboxPortRelayService }) {
		const api = new TestCloudSandboxApiService();
		const task1 = taskSession('task-1');
		const task2 = taskSession('task-2');
		const sessions = new Map([task1, task2, taskSession('devbox', 'agenthost-devbox')].map(session => [session.resource.toString(), session]));
		let provider: ISessionsProvider | undefined = options?.sandboxAttached === false ? undefined : sandboxProvider('env_1');
		const providersChanged = store.add(new Emitter<ISessionsProvidersChangeEvent>());
		const providersService = upcastPartial<ISessionsProvidersService>({
			onDidChangeProviders: providersChanged.event,
			getProvider: <T extends ISessionsProvider>() => provider as T | undefined,
		});
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			onDidChangeSessions: sessionsChanged.event,
			getSession: resource => sessions.get(resource.toString()),
		});
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const inspected = super.inspect<T>(key);
				// Without a user choice, the value is the setting's default, which an experiment assigns.
				return key === CloudSandboxPortForwardingEnabledSettingId && !options?.userChoice ? { ...inspected, userValue: undefined, userLocalValue: undefined } : inspected;
			}
		}({ [CloudSandboxPortForwardingEnabledSettingId]: options?.enabled ?? true });
		const telemetryService = new TestExperimentTriggerTelemetryService();
		const resolveEnvironment = createCloudSandboxEnvironmentResolver(sessionsManagementService, providersService, {});
		const portsProvider = store.add(new CloudSandboxPortsProvider(resolveEnvironment, options?.relay, api, configurationService, new NullLogService(), telemetryService));
		const current = observableValue<URI | undefined>('current', task1.resource);
		const service = store.add(new SessionPortsService(current));
		store.add(service.registerProvider(portsProvider));
		return {
			api,
			service,
			portsProvider,
			telemetryService,
			task1,
			task2,
			open(resource: URI | undefined): void {
				current.set(resource, undefined);
			},
			setProvider(value: ISessionsProvider | undefined): void {
				provider = value;
				providersChanged.fire({ added: [], removed: [] });
			},
			fireSessionsChanged(): void {
				sessionsChanged.fire({ added: [], removed: [], changed: [] });
			},
			setEnabled(value: boolean): void {
				configurationService.setUserConfiguration(CloudSandboxPortForwardingEnabledSettingId, value);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === CloudSandboxPortForwardingEnabledSettingId }));
			},
		};
	}

	test('provides the ports of the sandbox a cloud sandbox task runs in', () => {
		const { service, task1, open, setProvider } = createPorts();
		const environmentOf = (resource: URI, provider: ISessionsProvider | undefined) => {
			open(resource);
			setProvider(provider);
			return service.current.get()?.id;
		};
		assert.deepStrictEqual({
			sandbox: environmentOf(task1.resource, sandboxProvider('env_1')),
			onDemand: environmentOf(task1.resource, sandboxProvider(CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID)),
			noAddress: environmentOf(task1.resource, upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-devbox' })),
			notCloudTask: environmentOf(taskSession('devbox', 'agenthost-devbox').resource, sandboxProvider('env_1')),
			unknownSession: environmentOf(taskSession('unknown').resource, sandboxProvider('env_1')),
		}, {
			sandbox: 'env_1',
			onDemand: undefined,
			noAddress: undefined,
			notCloudTask: undefined,
			unknownSession: undefined,
		});
	});

	test('logs the experiment trigger in every arm once a sandbox session opens, unless the user chose a value', () => {
		const triggersOf = (enabled: boolean, userChoice: boolean) => {
			const { telemetryService, task1, open, setProvider } = createPorts({ enabled, userChoice, sandboxAttached: false });
			const noSandbox = telemetryService.triggers.splice(0);
			open(taskSession('devbox', 'agenthost-devbox').resource);
			setProvider(sandboxProvider('env_1'));
			const notCloudTask = telemetryService.triggers.splice(0);
			open(task1.resource);
			const sandbox = telemetryService.triggers.splice(0);
			return { noSandbox, notCloudTask, sandbox };
		};
		const triggered = { noSandbox: [], notCloudTask: [], sandbox: [`config.${CloudSandboxPortForwardingEnabledSettingId}`] };
		const notTriggered = { noSandbox: [], notCloudTask: [], sandbox: [] };
		assert.deepStrictEqual({
			off: triggersOf(false, false),
			on: triggersOf(true, false),
			chosenOff: triggersOf(false, true),
			chosenOn: triggersOf(true, true),
		}, { off: triggered, on: triggered, chosenOff: notTriggered, chosenOn: notTriggered });
	});

	test('reads the ports once each time a sandbox session opens, not when its sessions change', () => {
		const { api, task1, task2, open, setProvider, fireSessionsChanged, setEnabled } = createPorts({ enabled: false });
		const disabled = api.takeCalls();
		setEnabled(true);
		const enabled = api.takeCalls();
		fireSessionsChanged();
		setProvider(sandboxProvider('env_1'));
		open(task1.resource);
		const unchanged = api.takeCalls();
		open(task2.resource);
		const otherSessionOpened = api.takeCalls();
		open(task1.resource);
		const reopened = api.takeCalls();
		setProvider(sandboxProvider('env_2'));
		const sandboxChanged = api.takeCalls();
		setEnabled(false);
		open(task2.resource);
		const afterDisabled = api.takeCalls();
		assert.deepStrictEqual({ disabled, enabled, unchanged, otherSessionOpened, reopened, sandboxChanged, afterDisabled }, {
			disabled: [],
			enabled: ['list env_1'],
			unchanged: [],
			otherSessionOpened: ['list env_1'],
			reopened: ['list env_1'],
			sandboxChanged: ['list env_2'],
			afterDisabled: [],
		});
	});

	test('reads the ports of a sandbox again on request, only while they are known', () => {
		const { api, portsProvider, setProvider, setEnabled } = createPorts();
		setProvider(sandboxProvider('env_2'));
		api.takeCalls();
		portsProvider.refresh('env_1');
		const known = api.takeCalls();
		portsProvider.refresh('env_3');
		const unknown = api.takeCalls();
		setEnabled(false);
		portsProvider.refresh('env_1');
		const afterDisabled = api.takeCalls();
		assert.deepStrictEqual({ known, unknown, afterDisabled }, {
			known: ['list env_1'],
			unknown: [],
			afterDisabled: [],
		});
	});

	test('updates the ports in place after forwarding and stopping a port', async () => {
		const { api, service } = createPorts();
		await api.completeList([forwarded(3030)]);
		const ports = service.current.get()!;
		const forward = await ports.forwardPort(80);
		const afterForward = portsOf(service);
		const stop = await ports.stopForwardingPort(3030);
		assert.deepStrictEqual({ forward, stop, afterForward, afterStop: portsOf(service), calls: api.calls }, {
			forward: { kind: 'done', value: { portsId: 'env_1', ...forwarded(80) } },
			stop: { kind: 'done', value: undefined },
			afterForward: [80, 3030],
			afterStop: [80],
			calls: ['list env_1', 'forward env_1 80', 'stop env_1 3030'],
		});
	});

	test('applies operations on the same port in the order they were requested, even when the responses are slow', async () => {
		const { api, service } = createPorts();
		await api.completeList([forwarded(3000)]);
		api.takeCalls();
		const ports = service.current.get()!;
		const stopped = new DeferredPromise<void>();
		api.stopResult = () => stopped.p;
		const stop = ports.stopForwardingPort(3000);
		const forward = ports.forwardPort(3000);
		await timeout(0);
		const callsWhileStopping = api.takeCalls();
		await stopped.complete();
		const results = await Promise.all([stop, forward]);
		assert.deepStrictEqual({ callsWhileStopping, results: results.map(result => result.kind), calls: api.calls, after: portsOf(service) }, {
			callsWhileStopping: ['stop env_1 3000'],
			results: ['done', 'done'],
			calls: ['forward env_1 3000'],
			after: [3000],
		});
	});

	test('reads the ports again after an operation that failed or may have applied', async () => {
		const { api, service } = createPorts();
		await api.completeList([]);
		api.takeCalls();
		const ports = service.current.get()!;
		const results: { readonly kind: string; readonly calls: readonly string[] }[] = [];
		for (const error of [
			new MutationUncertainError('network'),
			new CloudSandboxRequestError(502, 'Bad Gateway', undefined, undefined, 'indeterminate'),
			new CloudSandboxRequestError(404, 'Not Found'),
			new Error('Unexpected'),
		]) {
			api.forwardResult = () => Promise.reject(error);
			const { kind } = await ports.forwardPort(3030);
			results.push({ kind, calls: api.takeCalls() });
		}
		assert.deepStrictEqual(results, [
			{ kind: 'uncertain', calls: ['forward env_1 3030', 'list env_1'] },
			{ kind: 'uncertain', calls: ['forward env_1 3030', 'list env_1'] },
			{ kind: 'unavailable', calls: ['forward env_1 3030', 'list env_1'] },
			{ kind: 'failed', calls: ['forward env_1 3030', 'list env_1'] },
		]);
	});

	test('tells unavailable port forwarding apart from a failed read', async () => {
		const { api, service } = createPorts();
		const states: (readonly number[] | string)[] = [];
		for (const error of [
			new CloudSandboxRequestError(404, 'Not Found'),
			new RequestError('The service has no ports endpoint', 'validation'),
			new CloudSandboxRequestError(500, 'Internal Server Error'),
		]) {
			await api.failList(error);
			states.push(portsOf(service));
			service.current.get()!.refresh();
		}
		assert.deepStrictEqual(states, ['unavailable', 'unavailable', 'error']);
	});

	test('keeps the ports of each sandbox, and lists them while reading them again', async () => {
		const { api, service, setProvider } = createPorts();
		const [first] = api.lists;
		setProvider(sandboxProvider('env_2'));
		await first.result.complete([forwarded(3030)]);
		await timeout(0);
		const otherSandboxLoading = portsOf(service);
		await api.completeList([forwarded(8080)]);
		const otherSandbox = portsOf(service);
		setProvider(sandboxProvider('env_1'));
		assert.deepStrictEqual({ cancelled: first.token.isCancellationRequested, otherSandboxLoading, otherSandbox, back: portsOf(service), busy: service.current.get()?.busy.get(), calls: api.calls }, {
			cancelled: false,
			otherSandboxLoading: 'loading',
			otherSandbox: [8080],
			back: [3030],
			busy: true,
			calls: ['list env_1', 'list env_2', 'list env_1'],
		});
	});

	test('reads desktop support only while observed and requires preview before offering control', async () => {
		const { api, service } = createPorts({ relay: upcastPartial<ICloudSandboxPortRelayService>({}) });
		const ports = service.current.get()!;
		const before = api.takeCalls();
		const changes: (string | undefined)[] = [];
		const observer = store.add(autorun(reader => changes.push(ports.desktopSupport?.read(reader))));
		await timeout(0);
		for (const features of [['desktop-control'], ['desktop-preview'], ['desktop-control', 'desktop-preview'], []]) {
			api.features = features;
			ports.refresh();
			await timeout(0);
		}
		observer.dispose();
		api.takeCalls();
		ports.refresh();
		assert.deepStrictEqual({ before, changes, after: api.calls }, { before: ['list env_1'], changes: ['loading', undefined, 'loading', undefined, 'loading', 'preview', 'loading', 'control', 'loading', undefined], after: ['list env_1'] });
	});

	test('waits for fresh capabilities when ports change and distinguishes throttling from lost access', async () => {
		const { api, service } = createPorts({ relay: upcastPartial<ICloudSandboxPortRelayService>({}) });
		const ports = service.current.get()!;
		api.features = ['desktop-preview'];
		store.add(autorun(reader => ports.desktopSupport?.read(reader)));
		await api.completeList([forwarded(6080)]);
		const initial = ports.desktopSupport?.get();
		const outcomes = [];
		for (const error of [
			new CloudSandboxRequestError(403, 'Limited', undefined, { code: 'rate_limit_exceeded' }),
			new CloudSandboxRequestError(403, 'Wait', 5),
			new CloudSandboxRequestError(403, 'Forbidden', 5, { code: 'resource_access_denied' }),
		]) {
			const environment = new DeferredPromise<ICloudSandboxEnvironment>();
			api.environmentResult = () => environment.p;
			ports.refresh();
			await api.completeList([{ port: 6080, url: 'https://replacement.example.test' }]);
			const pending = ports.desktopSupport?.get();
			await environment.error(error);
			await timeout(0);
			outcomes.push([pending, ports.desktopSupport?.get()]);
		}
		assert.deepStrictEqual({ initial, outcomes }, { initial: 'preview', outcomes: [['loading', 'error'], ['loading', 'error'], ['loading', undefined]] });
	});

	test('opens WebSockets to forwarded ports through the relay with the credential for forwarded ports', async () => {
		const requests: ICloudSandboxPortRelayRequest[] = [];
		const closed: string[] = [];
		let relayResult: CloudSandboxPortRelayResult = { kind: 'opened', id: 'relay-1', url: 'ws://127.0.0.1:1234/secret' };
		const relay = upcastPartial<ICloudSandboxPortRelayService>({
			open: async request => {
				requests.push(request);
				return relayResult;
			},
			close: async id => {
				closed.push(id);
			},
		});
		const { api, service } = createPorts({ relay });
		const ports = service.current.get()!;
		const item = { portsId: ports.id, port: 6080, url: 'https://12345678-1234-1234-1234-123456789abc--6080.test.adcproxy.io/' };
		const open = async (target = item) => {
			const result = await ports.openWebSocket!(target, ['binary'], CancellationToken.None);
			if (result.kind !== 'done') {
				return result.kind;
			}
			result.value.dispose();
			return result.value.url;
		};

		const opened = await open();
		relayResult = { kind: 'failed', reason: 'notFound', status: 404 };
		const notForwarded = await open();
		relayResult = { kind: 'failed', reason: 'notListening', status: 502 };
		const notListening = await open();
		relayResult = { kind: 'failed', reason: 'unauthorized', status: 401 };
		const unauthorized = await open();
		const otherPorts = await open({ ...item, portsId: 'env_2' });
		const notHttps = await open({ ...item, url: 'http://sandbox-6080.example.test/vnc' });
		const control = { ...item, port: 6081, url: item.url.replace('--6080', '--6081') };
		api.takeCalls();
		const differentMachine = (await ports.openWebSocket!({ ...control, url: control.url.replace('12345678-', '87654321-') }, ['binary'], CancellationToken.None, item)).kind;
		const wrongPort = await open({ ...item, url: control.url });
		const beforeVerification = [...api.calls];
		api.accessTokenResult = async () => undefined;
		const staleForward = (await ports.openWebSocket!(control, ['binary'], CancellationToken.None, item)).kind;
		api.accessTokenResult = () => Promise.reject(new CloudSandboxAuthenticationRequiredError());
		const signInRequired = await open();
		const verificationFailures = [];
		for (const error of [new CloudSandboxRequestError(401, 'Expired'), new CloudSandboxRequestError(403, 'Denied'), new CloudSandboxRequestError(403, 'Limited', 5), new CloudSandboxRequestError(404, 'Gone')]) {
			api.accessTokenResult = async () => { throw error; };
			verificationFailures.push(await open());
		}
		const withoutRelay = createPorts().service.current.get()!;

		assert.deepStrictEqual({
			results: { opened, notForwarded, notListening, unauthorized, otherPorts, notHttps, signInRequired },
			requests,
			closed,
			differentMachine, wrongPort, beforeVerification, staleForward, verificationFailures,
			withoutRelay: (await withoutRelay.openWebSocket!(item, ['binary'], CancellationToken.None)).kind,
		}, {
			results: { opened: 'ws://127.0.0.1:1234/secret', notForwarded: 'notForwarded', notListening: 'notListening', unauthorized: 'unauthorized', otherPorts: 'failed', notHttps: 'failed', signInRequired: 'signInRequired' },
			requests: [1, 2, 3, 4].map(() => ({ url: item.url, port: 6080, accessToken: 'test-token', protocols: ['binary'] })),
			closed: ['relay-1'],
			differentMachine: 'failed', wrongPort: 'failed', beforeVerification: [], staleForward: 'notForwarded',
			verificationFailures: ['signInRequired', 'unauthorized', 'failed', 'notForwarded'],
			withoutRelay: 'unsupported',
		});
	});
});
