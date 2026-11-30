/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID, cloudSandboxAddress, CloudSandboxPortForwardingEnabledSettingId, CloudSandboxRequestError, ICloudSandboxApiService, ICloudSandboxForwardedPort } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IConfigurationChangeEvent } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MutationUncertainError } from '../../../../../../platform/github/common/missionControl/missionControlClient.js';
import { RequestError } from '../../../../../../platform/github/common/types.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { CLOUD_SANDBOX_TASK_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxTaskSessionsProvider.js';
import { ITestShownChat, sessionHostServiceOf } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISession, SessionStatus } from '../../../../../../workbench/services/sessions/common/session.js';
import { CloudSandboxPortsService, parseCloudSandboxPort } from '../../browser/cloudSandboxPorts.js';

function forwarded(port: number): ICloudSandboxForwardedPort {
	return { port, url: `https://sandbox-${port}.example.test` };
}

function sandboxProvider(environmentId: string): IAgentHostSessionsProvider {
	return upcastPartial<IAgentHostSessionsProvider>({ id: `agenthost-${environmentId}`, remoteAddress: cloudSandboxAddress(environmentId) });
}

/** The forwarded port numbers, or the kind of the state when none are loaded. */
function portsOf(service: CloudSandboxPortsService): readonly number[] | string {
	const state = service.state.get();
	return state.kind === 'loaded' ? state.ports.map(item => item.port) : state.kind;
}

interface IPendingList {
	readonly token: CancellationToken;
	readonly result: DeferredPromise<readonly ICloudSandboxForwardedPort[]>;
}

class TestCloudSandboxApiService extends mock<ICloudSandboxApiService>() {
	readonly calls: string[] = [];
	readonly lists: IPendingList[] = [];
	forwardResult = (port: number): Promise<ICloudSandboxForwardedPort> => Promise.resolve(forwarded(port));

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
	}

	takeCalls(): string[] {
		return this.calls.splice(0);
	}

	/** Completes the latest read and waits until the service has applied it. */
	async completeList(ports: readonly ICloudSandboxForwardedPort[]): Promise<void> {
		await this.lists[this.lists.length - 1].result.complete(ports);
		await timeout(0);
	}

	/** Fails the latest read and waits until the service has applied it. */
	async failList(error: Error): Promise<void> {
		await this.lists[this.lists.length - 1].result.error(error);
		await timeout(0);
	}
}

suite('CloudSandboxPortsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function taskSession(taskId: string, status = observableValue<SessionStatus>('status', SessionStatus.Completed)): ISession {
		return upcastPartial<ISession>({ sessionId: `${CLOUD_SANDBOX_TASK_PROVIDER_ID}:${taskId}`, providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID, status });
	}

	function createService(options?: { readonly enabled?: boolean }) {
		const api = new TestCloudSandboxApiService();
		const status = observableValue<SessionStatus>('status', SessionStatus.Completed);
		const session = taskSession('task-1', status);
		const shown = observableValue<ITestShownChat | undefined>('shown', { session, chat: undefined });
		let provider: ISessionsProvider | undefined = sandboxProvider('env_1');
		const providersChanged = store.add(new Emitter<ISessionsProvidersChangeEvent>());
		const providersService = upcastPartial<ISessionsProvidersService>({
			onDidChangeProviders: providersChanged.event,
			getProvider: <T extends ISessionsProvider>() => provider as T | undefined,
		});
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({ onDidChangeSessions: sessionsChanged.event });
		const configurationService = new TestConfigurationService({ [CloudSandboxPortForwardingEnabledSettingId]: options?.enabled ?? true });
		const service = store.add(new CloudSandboxPortsService(api, sessionHostServiceOf(store, { mainWindowActiveSession: shown }), providersService, sessionsManagementService, configurationService, new NullLogService()));
		return {
			api,
			service,
			session,
			status,
			shown,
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

	test('resolves the sandbox environment of the main window session', () => {
		const { service, session, shown, setProvider } = createService();
		const environmentOf = (shownSession: ISession | undefined, provider: ISessionsProvider | undefined) => {
			shown.set(shownSession && { session: shownSession, chat: undefined }, undefined);
			setProvider(provider);
			return service.environmentId.get();
		};
		const otherSession = upcastPartial<ISession>({ ...session, providerId: 'agenthost-devbox' });
		assert.deepStrictEqual({
			sandbox: environmentOf(session, sandboxProvider('env_1')),
			onDemand: environmentOf(session, sandboxProvider(CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID)),
			noAddress: environmentOf(session, upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-devbox' })),
			notCloudTask: environmentOf(otherSession, sandboxProvider('env_1')),
			noSession: environmentOf(undefined, sandboxProvider('env_1')),
		}, {
			sandbox: 'env_1',
			onDemand: undefined,
			noAddress: undefined,
			notCloudTask: undefined,
			noSession: undefined,
		});
	});

	test('reads the ports once each time a sandbox session opens, not when its turn ends', () => {
		const { api, service, session, status, shown, setProvider, fireSessionsChanged, setEnabled } = createService({ enabled: false });
		const show = (value: ISession) => shown.set({ session: value, chat: undefined }, undefined);
		const disabled = api.takeCalls();
		setEnabled(true);
		const opened = api.takeCalls();
		status.set(SessionStatus.InProgress, undefined);
		status.set(SessionStatus.Completed, undefined);
		fireSessionsChanged();
		setProvider(sandboxProvider('env_1'));
		show(session);
		const unchanged = api.takeCalls();
		show(taskSession('task-2'));
		const otherSessionOpened = api.takeCalls();
		show(session);
		const reopened = api.takeCalls();
		setProvider(sandboxProvider('env_2'));
		const sandboxChanged = api.takeCalls();
		service.refresh('env_1');
		const otherSandboxRefreshed = api.takeCalls();
		service.refresh('env_2');
		service.refresh();
		const refreshed = api.takeCalls();
		setEnabled(false);
		service.refresh();
		show(taskSession('task-3'));
		const afterDisabled = api.takeCalls();
		assert.deepStrictEqual({ disabled, opened, unchanged, otherSessionOpened, reopened, sandboxChanged, otherSandboxRefreshed, refreshed, afterDisabled }, {
			disabled: [],
			opened: ['list env_1'],
			unchanged: [],
			otherSessionOpened: ['list env_1'],
			reopened: ['list env_1'],
			sandboxChanged: ['list env_2'],
			otherSandboxRefreshed: [],
			refreshed: ['list env_2', 'list env_2'],
			afterDisabled: [],
		});
	});

	test('updates the ports in place after forwarding and stopping a port', async () => {
		const { api, service } = createService();
		await api.completeList([forwarded(3030)]);
		const forward = await service.forwardPort('env_1', 80);
		const afterForward = portsOf(service);
		const stop = await service.stopForwardingPort('env_1', 3030);
		assert.deepStrictEqual({ forward, stop, afterForward, afterStop: portsOf(service), calls: api.calls }, {
			forward: { kind: 'done', value: { environmentId: 'env_1', ...forwarded(80) } },
			stop: { kind: 'done', value: undefined },
			afterForward: [80, 3030],
			afterStop: [80],
			calls: ['list env_1', 'forward env_1 80', 'stop env_1 3030'],
		});
	});

	test('reads the ports again after an operation that failed or may have applied', async () => {
		const { api, service } = createService();
		await api.completeList([]);
		api.takeCalls();
		const results: { readonly kind: string; readonly calls: readonly string[] }[] = [];
		for (const error of [
			new MutationUncertainError('network'),
			new CloudSandboxRequestError(502, 'Bad Gateway', undefined, undefined, 'indeterminate'),
			new CloudSandboxRequestError(404, 'Not Found'),
			new Error('Unexpected'),
		]) {
			api.forwardResult = () => Promise.reject(error);
			const { kind } = await service.forwardPort('env_1', 3030);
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
		const { api, service } = createService();
		const states: (readonly number[] | string)[] = [];
		for (const error of [
			new CloudSandboxRequestError(404, 'Not Found'),
			new RequestError('The service has no ports endpoint', 'validation'),
			new CloudSandboxRequestError(500, 'Internal Server Error'),
		]) {
			await api.failList(error);
			states.push(portsOf(service));
			service.refresh();
		}
		assert.deepStrictEqual(states, ['unavailable', 'unavailable', 'error']);
	});

	test('drops ports read for an environment the session no longer runs in', async () => {
		const { api, service, setProvider } = createService();
		const [first] = api.lists;
		setProvider(sandboxProvider('env_2'));
		await first.result.complete([forwarded(3030)]);
		await timeout(0);
		const afterStaleRead = portsOf(service);
		await api.completeList([forwarded(8080)]);
		assert.deepStrictEqual({ cancelled: first.token.isCancellationRequested, afterStaleRead, state: service.state.get(), calls: api.calls }, {
			cancelled: true,
			afterStaleRead: 'loading',
			state: { kind: 'loaded', ports: [{ environmentId: 'env_2', ...forwarded(8080) }] },
			calls: ['list env_1', 'list env_2'],
		});
	});

	test('parses a port a sandbox can forward', () => {
		const values = ['3030', ' 80 ', '1', '65535', '0', '65536', '-1', '30.5', '1e3', '080x', ''];
		assert.deepStrictEqual(values.map(value => parseCloudSandboxPort(value)), [3030, 80, 1, 65535, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});
});
