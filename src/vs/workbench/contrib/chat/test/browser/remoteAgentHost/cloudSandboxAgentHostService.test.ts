/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise, raceCancellationError, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { AgentHostProtocolClient, InitialAuthenticationError, type IAgentHostProtocolClientOptions } from '../../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { WebPubSubRelayTransport, type IWebPubSubRelayTransportOptions } from '../../../../../../platform/agentHost/browser/webPubSubRelayTransport.js';
import { AgentHostTransportFailureReason, NonReconnectableTransportError, type IProtocolTransport } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { ActionType, type ActionEnvelope } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { IActiveSubscriptionInfo } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { StateComponents } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { AgentHostAhpJsonlLoggingSettingId, IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import {
	CloudSandboxAuthenticationRequiredError,
	CloudSandboxEnabledSettingId,
	CloudSandboxNetworkError,
	CloudSandboxRequestError,
	cloudSandboxAddress,
	ICloudSandboxApiService,
	type CloudSandboxConnectResult,
	type ICloudSandboxClientToken,
	type ICloudSandboxConnectionRequest,
	type ICloudSandboxConnectOptions,
	type ICloudSandboxIdentityToken,
	type IHostEncryptionKey,
} from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostConnectionFactory, IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionObserver, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IPowerService } from '../../../../../services/power/common/powerService.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { IConnectionDiagnosticEvent } from '../../../../../../platform/agentHost/common/connectionDiagnostics.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ITelemetryData, ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { CloudSandboxAgentHostService, MAX_SEALED_TOKEN_RETRIES } from '../../../browser/remoteAgentHost/cloudSandboxAgentHostService.js';
import { CloudSandboxTelemetryService, ICloudSandboxTelemetryService } from '../../../browser/remoteAgentHost/cloudSandboxTelemetry.js';
import { AhpJsonlLogger } from '../../../../../../platform/agentHost/common/ahpJsonlLogger.js';

function clientToken(sealed: string | undefined, clientId = 'client-1'): ICloudSandboxClientToken {
	return {
		access_token: 'wps-token',
		expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
		wps_endpoint: 'wss://relay.example.com',
		hub: 'hub',
		subprotocol: 'json.reliable.webpubsub.azure.v1',
		client_id: clientId,
		groups: { to_host: 'to_host', to_client: 'to_client', broadcast: 'broadcast' },
		...(sealed ? { encrypted_github_token: sealed } : {}),
	} as ICloudSandboxClientToken;
}

/** Exposes the re-mint delay and skips the relay, so the mint loop runs in isolation. */
class TestCloudSandboxAgentHostService extends CloudSandboxAgentHostService {
	protected override readonly sealedTokenRetryDelayMs = 0;

	/** The sealed token as it stood when minting finished. */
	sealedTokenAtEstablish: string | undefined;
	clientIdAtEstablish: string | undefined;
	connectThroughFactory = false;

	protected override async _establish(options: ICloudSandboxConnectOptions, address: string, clientToken: ICloudSandboxClientToken, token: CancellationToken): Promise<string> {
		this.sealedTokenAtEstablish = clientToken.encrypted_github_token;
		this.clientIdAtEstablish = clientToken.client_id;
		return this.connectThroughFactory ? super._establish(options, address, clientToken, token) : address;
	}
}

type ScriptedConnectResult = CloudSandboxConnectResult | Error | (() => Promise<CloudSandboxConnectResult>);

const connectionDetails = {
	suspendCount: 0, suspendedMs: 0,
	environmentOperation: 'resume', provisioningMs: 0, readinessMs: 0,
	taskCreationPath: 'unknown', reservationWaitMs: 0,
	preparationMs: 0, connectionMs: 0,
	environmentKind: 'cloud',
	surface: isWeb ? 'editorWeb' : 'editorDesktop', source: 'existing', credentialRequests: undefined, credentialOperations: 0, wakingResponses: 0, transportAttempts: 0,
	credentialsMs: 0, relayMs: 0, protocolMs: 0, authenticationMs: 0, restorationMs: 0,
	firstFailurePhase: undefined, firstFailureCode: undefined,
	credentialFailures: 0, relayFailures: 0, protocolFailures: 0, authenticationFailures: 0, restorationFailures: 0,
};

function createService(store: Pick<{ add<T extends { dispose(): void }>(t: T): T }, 'add'>, results: readonly ScriptedConnectResult[], waitForConnection?: () => Promise<IRemoteAgentHostConnectionInfo>, isSessionsWindow = false) {
	let calls = 0;
	const requests: { method: 'connect' | 'reconnect'; request: ICloudSandboxConnectionRequest; clientId?: string; token: CancellationToken }[] = [];
	let factory: IRemoteAgentHostConnectionFactory | undefined;
	let observer: RemoteAgentHostConnectionObserver | undefined;
	let info: IRemoteAgentHostConnectionInfo | undefined;
	const started = new DeferredPromise<void>();
	let ready = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
	const events: { eventName: string; data?: ITelemetryData }[] = [];
	const lifecycleEvents: { eventName: string; data?: ITelemetryData }[] = [];
	const warnings: string[] = [];
	const removed: string[] = [];
	const instantiationService = store.add(new TestInstantiationService());
	let reconnectResult: CloudSandboxConnectResult | Error | Promise<CloudSandboxConnectResult> | undefined;
	const accountChanged = store.add(new Emitter<string | undefined>());
	let account: string | undefined = 'account-a';
	let ownEnvironment: string | undefined;
	const identityRequests: { account: string; forceRefresh: boolean }[] = [];
	let identityResult: ((token: CancellationToken) => Promise<ICloudSandboxIdentityToken>) | undefined;
	let environmentKeys: readonly IHostEncryptionKey[] | undefined;
	let environmentReads = 0;
	const telemetry = store.add(new CloudSandboxTelemetryService(new class extends mock<ITelemetryService>() {
		override publicLog2(eventName: string, data?: ITelemetryData): void {
			(eventName === 'cloudSandboxLifecycle' ? lifecycleEvents : events).push({ eventName, data });
		}
	}()));
	instantiationService.stub(ICloudSandboxTelemetryService, telemetry);
	const powerSuspend = store.add(new Emitter<void>());
	const powerResume = store.add(new Emitter<void>());
	instantiationService.stub(IPowerService, new class extends mock<IPowerService>() {
		override readonly onDidSuspend = powerSuspend.event;
		override readonly onDidResume = powerResume.event;
	}());

	const configurationService = new TestConfigurationService();
	configurationService.setUserConfiguration(CloudSandboxEnabledSettingId, true);
	configurationService.setUserConfiguration(RemoteAgentHostsEnabledSettingId, true);
	instantiationService.stub(IConfigurationService, configurationService);

	const nextResult = async (request: ICloudSandboxConnectionRequest): Promise<CloudSandboxConnectResult> => {
		request.onRequest?.('issued');
		// Hold the last result so a caller can keep retrying past the scripted responses.
		const result = results[Math.min(calls, results.length - 1)];
		calls++;
		if (result instanceof Error) {
			throw result;
		}
		const response = typeof result === 'function' ? await result() : result;
		if (response.kind === 'waking') {
			request.onRequest?.('waking');
		}
		return response;
	};
	instantiationService.stub(ICloudSandboxApiService, new class extends mock<ICloudSandboxApiService>() {
		override readonly onDidChangeAccount = accountChanged.event;
		override async getAccountKey(): Promise<string | undefined> { return account; }
		override async getIdentityToken(account: string, token: CancellationToken, forceRefresh = false): Promise<ICloudSandboxIdentityToken> {
			identityRequests.push({ account, forceRefresh });
			return identityResult ? identityResult(token) : { token: 'identity-only-token' };
		}
		override async getEnvironment(id: string) {
			environmentReads++;
			return { id, status: 'online' as const, encryption_keys: environmentKeys };
		}
		override async connect(request: ICloudSandboxConnectionRequest, token: CancellationToken): Promise<CloudSandboxConnectResult> {
			requests.push({ method: 'connect', request, token });
			return nextResult(request);
		}
		override async reconnect(request: ICloudSandboxConnectionRequest, clientId: string, token: CancellationToken): Promise<CloudSandboxConnectResult> {
			requests.push({ method: 'reconnect', request, clientId, token });
			if (reconnectResult !== undefined) {
				if (reconnectResult instanceof Error) {
					throw reconnectResult;
				}
				return reconnectResult;
			}
			return nextResult(request);
		}
	}());
	instantiationService.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
		override async getMissionControlEnvironmentId(): Promise<string | undefined> { return ownEnvironment; }
	}());
	instantiationService.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
		override readonly onDidChangeConnections = Event.None;
		override get connections() { return info ? [info] : []; }
		override getConnection() { return info?.status.kind === 'connected' ? new class extends mock<IAgentConnection>() { }() : undefined; }
		override registerConnectionFactory(value: IRemoteAgentHostConnectionFactory) {
			factory = value;
			return { dispose: () => observer?.('disposed') };
		}
		override reconnect(address: string): void {
			if (info?.status.kind === 'reconnecting') {
				ready = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
				info = { ...info, status: RemoteAgentHostConnectionStatus.connecting };
				observer?.('connecting');
			}
			if (!observer) {
				const entry = factory?.entries.get()[0];
				assert.ok(entry);
				observer = factory?.getConnectionObserver?.(entry);
				observer?.('connecting');
				info = { address, name: 'Sandbox', status: RemoteAgentHostConnectionStatus.connecting };
				started.complete();
			}
		}
		override waitForConnection(): Promise<IRemoteAgentHostConnectionInfo> { return waitForConnection ? waitForConnection() : ready.p; }
		override async removeRemoteAgentHost(address: string): Promise<void> {
			removed.push(address);
			observer?.('disposed');
			observer = undefined;
			info = undefined;
		}
	}());
	instantiationService.stub(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() {
		override readonly logsHome = URI.file('/logs');
		override readonly isSessionsWindow = isSessionsWindow;
		override readonly isBuilt = true;
	}());
	instantiationService.stub(ILogService, new class extends NullLogService {
		override warn(message: string): void {
			warnings.push(message);
		}
	}());

	return {
		service: store.add(instantiationService.createInstance(TestCloudSandboxAgentHostService)),
		instantiationService,
		configurationService,
		getFactory(): IRemoteAgentHostConnectionFactory {
			assert.ok(factory);
			return factory;
		},
		requestCalls: () => calls,
		requests,
		identityRequests,
		setIdentityResult: (value: (token: CancellationToken) => Promise<ICloudSandboxIdentityToken>) => { identityResult = value; },
		environmentReads: () => environmentReads,
		setEnvironmentKeys: (keys: readonly IHostEncryptionKey[] | undefined) => { environmentKeys = keys; },
		events,
		lifecycleEvents,
		powerSuspend,
		powerResume,
		setReconnectResult: (value: CloudSandboxConnectResult | Error | Promise<CloudSandboxConnectResult>) => { reconnectResult = value; },
		entries: () => factory?.entries.get() ?? [],
		changeAccount(value: string | undefined): void { account = value; accountChanged.fire(value); },
		setOwnEnvironment(value: string): void { ownEnvironment = value; },
		warnings,
		removed,
		started: started.p,
		setState(state: 'reconnecting' | 'connected'): void {
			assert.ok(info);
			info = { ...info, status: state === 'connected' ? RemoteAgentHostConnectionStatus.connected : RemoteAgentHostConnectionStatus.reconnecting };
			observer?.(state);
		},
		settle(error?: Error): void {
			assert.ok(info);
			info = { ...info, status: error ? RemoteAgentHostConnectionStatus.disconnected : RemoteAgentHostConnectionStatus.connected };
			if (error) {
				ready.error(error);
			} else {
				observer?.('connected');
				ready.complete(info);
			}
		},
	};
}

suite('CloudSandboxAgentHostService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	test('disconnecting an unstaged cached inventory does not republish connection entries', async () => {
		const fixture = createService(store, []);
		const entries: number[] = [];
		store.add(autorun(reader => entries.push(fixture.getFactory().entries.read(reader).length)));
		for (let i = 0; i < 150; i++) {
			await fixture.service.disconnect(cloudSandboxAddress(`offline-${i}`));
		}
		assert.deepStrictEqual(entries, [0]);
	});

	test('disconnecting a staged environment withdraws it only once', async () => {
		const fixture = createService(store, [{ kind: 'token', token: clientToken('sealed') }]);
		fixture.service.connectThroughFactory = true;
		const entries: number[] = [];
		store.add(autorun(reader => entries.push(fixture.getFactory().entries.read(reader).length)));
		const connecting = fixture.service.connect({ environmentId: 'staged', name: 'Sandbox' }, CancellationToken.None);
		await fixture.started;
		fixture.settle();
		await connecting;
		await fixture.service.disconnect(cloudSandboxAddress('staged'));
		await fixture.service.disconnect(cloudSandboxAddress('staged'));
		assert.deepStrictEqual(entries, [0, 1, 0]);
	});

	test('forwards user-local reporting scope through initial credentials and factory recovery', () => runWithFakedTimers({}, async () => {
		const environmentId = generateUuid();
		const sessionId = generateUuid();
		const connectionId = generateUuid();
		const fixture = createService(store, [{ kind: 'token', token: clientToken(undefined, connectionId) }]);
		fixture.service.connectThroughFactory = true;
		const connecting = fixture.service.connect({ environmentId, sessionId, name: 'private host name', environmentKind: 'user-local' }, CancellationToken.None);
		await fixture.started;
		fixture.settle();
		await connecting;
		fixture.instantiationService.stubInstance(AgentHostProtocolClient, new class extends mock<AgentHostProtocolClient>() {
			override readonly onDidConnectionDiagnostic = Event.None;
			override readonly onDidAction = Event.None;
			override getConnectionDiagnosticState() { return {}; }
			override getActiveSubscriptions(): readonly IActiveSubscriptionInfo[] {
				return [{ resource: URI.parse('other-host:/session'), kind: StateComponents.Session, status: 'snapshot', refCount: 1, holders: [] }];
			}
		}());
		const spy = sinon.spy(fixture.instantiationService, 'createInstance');
		const created = await fixture.getFactory().createConnection(fixture.entries()[0], { userInitiated: true });
		assert.ok(created.transportDisposable);
		store.add(created.transportDisposable);
		const options = spy.getCalls().find(call => call.args[0] === AgentHostProtocolClient)?.args[3] as IAgentHostProtocolClientOptions;
		assert.ok(options.prepareReconnect);
		await options.prepareReconnect();
		const makeTransport = spy.getCalls().find(call => call.args[0] === AgentHostProtocolClient)?.args[2] as () => IProtocolTransport;
		store.add(makeTransport());
		const transportOptions = spy.getCalls().find(call => call.args[0] === WebPubSubRelayTransport)?.args[1] as IWebPubSubRelayTransportOptions;
		fixture.setState('reconnecting');
		transportOptions.onHandshakeProgress?.('reconnect', 'waiting');
		transportOptions.onHandshakeProgress?.('reconnect', 'responseReceived');
		fixture.setState('connected');
		created.transportDisposable.dispose();
		fixture.service.dispose();
		assert.deepStrictEqual({
			requests: fixture.requests.map(entry => [entry.method, entry.request.environmentId, entry.request.sessionId, entry.request.environmentKind]),
			lifecycle: fixture.lifecycleEvents,
			userLocalOutcome: fixture.events.filter(event => event.eventName === 'userLocalRelayConnectionOutcome').map(event => event.data?.outcome),
			recoveryHandshake: fixture.events.find(event => event.data?.operation === 'recover')?.data?.lastHandshakeState,
			sessionRecovery: fixture.events.find(event => event.data?.operation === 'recover')?.data?.sessionRecoveryOutcome,
		}, {
			requests: [['connect', environmentId, sessionId, 'user-local'], ['reconnect', environmentId, sessionId, 'user-local']],
			lifecycle: [], userLocalOutcome: ['success', 'success'], recoveryHandshake: 'responseReceived', sessionRecovery: 'restored',
		});
	}));

	test('user-local hosts seal identity credentials after the handshake without requiring a broker envelope', async () => {
		const key = { key_id: 'GpLyOFLckI0', public_key: 'pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=', algorithm: 'x25519-sealedbox', use: 'auth-token' as const };
		const fixture = createService(store, [{ kind: 'token', token: clientToken(undefined) }]);
		fixture.service.connectThroughFactory = true;
		const connecting = fixture.service.connect({
			environmentId: 'native', name: 'Native', environmentKind: 'user-local', trustedEncryptionKeys: [key],
		}, CancellationToken.None);
		await fixture.started;
		fixture.settle();
		await connecting;
		fixture.instantiationService.stubInstance(AgentHostProtocolClient, new class extends mock<AgentHostProtocolClient>() {
			override readonly onDidConnectionDiagnostic = Event.None;
			override readonly onDidAction = Event.None;
			override getConnectionDiagnosticState() { return {}; }
		}());
		const spy = sinon.spy(fixture.instantiationService, 'createInstance');
		const created = await fixture.getFactory().createConnection(fixture.entries()[0], { userInitiated: true });
		assert.ok(created.transportDisposable);
		store.add(created.transportDisposable);
		const options = spy.getCalls().find(call => call.args[0] === AgentHostProtocolClient)?.args[3] as IAgentHostProtocolClientOptions;
		assert.ok(options.resolveInitialAuthentication && options.sealAuthenticationToken);
		const identity = await options.resolveInitialAuthentication();
		assert.ok(identity);
		const unavailable = new Error('network unavailable');
		fixture.setIdentityResult(async () => { throw unavailable; });
		await assert.rejects(options.resolveInitialAuthentication(), error => error === unavailable);
		fixture.setIdentityResult(async () => { throw new CloudSandboxRequestError(401, 'sign in required'); });
		await assert.rejects(options.resolveInitialAuthentication(), InitialAuthenticationError);
		fixture.setIdentityResult(async () => ({ token: 'identity-only-token' }));
		const token = await options.sealAuthenticationToken({ resource: identity.resource, token: identity.token, key, challenge: 'a'.repeat(32) });
		fixture.setEnvironmentKeys([key]);
		await assert.rejects(options.sealAuthenticationToken({ resource: identity.resource, token: identity.token, key: { ...key, public_key: 'substituted' } }), /does not match/);
		const renewed = await fixture.service.resolveUserLocalAuthentication('native', identity.resource, true);
		assert.deepStrictEqual({
			identity, renewed, sealed: token.startsWith('copilot-sealed.v1.GpLyOFLckI0.'),
			identityRequests: fixture.identityRequests, controlPlaneRequests: fixture.requestCalls(), environmentReads: fixture.environmentReads(),
		}, {
			identity: { resource: 'https://api.github.com', token: 'identity-only-token' },
			renewed: { resource: 'https://api.github.com', token: 'identity-only-token' },
			sealed: true, identityRequests: [
				{ account: 'account-a', forceRefresh: false }, { account: 'account-a', forceRefresh: false },
				{ account: 'account-a', forceRefresh: false }, { account: 'account-a', forceRefresh: true },
			],
			controlPlaneRequests: 1, environmentReads: 1,
		});
	});

	for (const authentication of ['initial', 'renewal'] as const) {
		for (const teardown of ['connection disposal', 'disconnect', 'service disposal', 'account change', 'replace'] as const) {
			test(`cancels user-local ${authentication} identity requests on ${teardown}`, async () => {
				const fixture = createService(store, [{ kind: 'token', token: clientToken(undefined) }]);
				fixture.service.connectThroughFactory = true;
				const connecting = fixture.service.connect({
					environmentId: 'native', name: 'Native', environmentKind: 'user-local',
				}, CancellationToken.None);
				await fixture.started;
				fixture.settle();
				await connecting;
				fixture.instantiationService.stubInstance(AgentHostProtocolClient, new class extends mock<AgentHostProtocolClient>() {
					override readonly onDidConnectionDiagnostic = Event.None;
					override readonly onDidAction = Event.None;
					override getConnectionDiagnosticState() { return {}; }
				}());
				const spy = sinon.spy(fixture.instantiationService, 'createInstance');
				const factory = fixture.getFactory();
				const created = await factory.createConnection(fixture.entries()[0], { userInitiated: true });
				assert.ok(created.transportDisposable);
				store.add(created.transportDisposable);
				const options = spy.getCalls().find(call => call.args[0] === AgentHostProtocolClient)?.args[3] as IAgentHostProtocolClientOptions;
				assert.ok(options.resolveInitialAuthentication);
				const requested = new DeferredPromise<CancellationToken>();
				const response = new DeferredPromise<ICloudSandboxIdentityToken>();
				fixture.setIdentityResult(token => {
					requested.complete(token);
					return raceCancellationError(response.p, token);
				});
				const pending = authentication === 'initial' ? options.resolveInitialAuthentication()
					: fixture.service.resolveUserLocalAuthentication('native', 'https://api.github.com', true);
				const cancelled = assert.rejects(pending, isCancellationError);
				const token = await requested.p;
				if (teardown === 'connection disposal') {
					created.transportDisposable.dispose();
				} else if (teardown === 'disconnect') {
					await fixture.service.disconnect('native');
				} else if (teardown === 'service disposal') {
					fixture.service.dispose();
				} else if (teardown === 'account change') {
					fixture.changeAccount('account-b');
				} else {
					const stagingFactory = factory as IRemoteAgentHostConnectionFactory & {
						stageConfiguration(options: ICloudSandboxConnectOptions, token: ICloudSandboxClientToken): void;
					};
					stagingFactory.stageConfiguration({ environmentId: 'native', name: 'Replacement', environmentKind: 'user-local' }, clientToken(undefined));
				}
				await cancelled;
				await response.complete({ token: 'late-identity' });
				await assert.rejects(options.resolveInitialAuthentication(), isCancellationError);
				assert.deepStrictEqual({
					cancelled: token.isCancellationRequested, requests: fixture.identityRequests,
				}, {
					cancelled: true, requests: [{ account: 'account-a', forceRefresh: authentication === 'renewal' }],
				});
			});
		}
	}

	for (const environmentKind of ['user-local', undefined] as const) {
		test(`captures wire traffic only on the ${environmentKind ? 'host for Mission Control' : 'client for cloud sandboxes'}`, async () => {
			const fixture = createService(store, [{ kind: 'token', token: clientToken('copilot-sealed.v1.key.box') }]);
			fixture.service.connectThroughFactory = true;
			await fixture.configurationService.setUserConfiguration(AgentHostAhpJsonlLoggingSettingId, true);
			fixture.instantiationService.stubInstance(AhpJsonlLogger, new class extends mock<AhpJsonlLogger>() {
				override dispose(): void { }
			}());
			const connecting = fixture.service.connect({ environmentId: 'test-host', name: 'Host', environmentKind }, CancellationToken.None);
			await fixture.started;
			fixture.settle();
			await connecting;
			fixture.instantiationService.stubInstance(AgentHostProtocolClient, new class extends mock<AgentHostProtocolClient>() {
				override dispose(): void { }
				override readonly onDidChangeConnectionState = Event.None;
				override readonly onDidConnectionDiagnostic = Event.None;
				override readonly onDidAction = Event.None;
				override getConnectionDiagnosticState() { return {}; }
			}());
			const spy = sinon.spy(fixture.instantiationService, 'createInstance');
			const created = await fixture.getFactory().createConnection(fixture.entries()[0], { userInitiated: true });
			store.add(created.connection);
			if (created.transportDisposable) {
				store.add(created.transportDisposable);
			}
			const makeTransport = spy.getCalls().find(call => call.args[0] === AgentHostProtocolClient)!.args[2] as () => IProtocolTransport;
			store.add(makeTransport());
			const options = spy.getCalls().find(call => call.args[0] === WebPubSubRelayTransport)!.args[1] as IWebPubSubRelayTransportOptions;
			assert.deepStrictEqual({
				kind: options.clientConnectionKind,
				clientCaptures: !!options.ahpLogger,
			}, {
				kind: environmentKind ? AgentHostClientConnectionKind.MissionControl : AgentHostClientConnectionKind.WebPubSub,
				clientCaptures: !environmentKind,
			});
		});
	}

	test('user-local connect refuses the owning native host instead of relaying to itself', async () => {
		const fixture = createService(store, [{ kind: 'token', token: clientToken('copilot-sealed.v1.key.box') }]);
		fixture.setOwnEnvironment('native-self');
		await assert.rejects(fixture.service.connect({ environmentId: 'native-self', name: 'Self', environmentKind: 'user-local' }, CancellationToken.None), /local IPC/);
		assert.deepStrictEqual({ requests: fixture.requestCalls(), entries: fixture.entries().length }, { requests: 0, entries: 0 });
	});

	test('a user-local ticket from a replaced account is cancelled before staging', async () => {
		const minted = new DeferredPromise<CloudSandboxConnectResult>();
		const started = new DeferredPromise<void>();
		const fixture = createService(store, [async () => { started.complete(); return minted.p; }]);
		const operation = fixture.service.connect({ environmentId: 'native', name: 'Native', environmentKind: 'user-local' }, CancellationToken.None);
		await started.p;
		fixture.changeAccount('account-b');
		minted.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.box') });
		await assert.rejects(operation, isCancellationError);
		assert.strictEqual(fixture.entries().length, 0);
	});

	test('signout withdraws staged user-local credentials and its remote connection', async () => {
		const fixture = createService(store, [{ kind: 'token', token: clientToken('copilot-sealed.v1.key.box') }]);
		fixture.service.connectThroughFactory = true;
		const operation = fixture.service.connect({ environmentId: 'native', name: 'Native', environmentKind: 'user-local' }, CancellationToken.None);
		await fixture.started;
		fixture.settle();
		await operation;
		assert.strictEqual(fixture.entries().length, 1);
		fixture.changeAccount(undefined);
		await timeout(0);
		assert.strictEqual(fixture.entries().length, 0);
	});

	test('factory recovery reuses unchanged sealed credentials while installing the fresh WPS ticket', () => runWithFakedTimers({}, async () => {
		const key = { key_id: 'key', use: 'auth-token', algorithm: 'x25519-sealedbox', public_key: 'public' };
		const initial = { ...clientToken('copilot-sealed.v1.key.box'), host_encryption_key: key };
		const fixture = createService(store, [{ kind: 'token', token: initial }]);
		fixture.service.connectThroughFactory = true;
		const connecting = fixture.service.connect({ environmentId: 'sandbox', name: 'Sandbox', environmentKind: 'user-local' }, CancellationToken.None);
		await fixture.started;
		fixture.settle();
		await connecting;
		fixture.instantiationService.stubInstance(AgentHostProtocolClient, new class extends mock<AgentHostProtocolClient>() {
			override readonly onDidChangeConnectionState = Event.None;
			override readonly onDidConnectionDiagnostic = Event.None;
			override readonly onDidAction = Event.None;
			override getConnectionDiagnosticState() { return {}; }
		}());
		const spy = sinon.spy(fixture.instantiationService, 'createInstance');
		store.add(toDisposable(() => spy.restore()));
		const factory = fixture.getFactory();
		const entry = fixture.entries()[0];
		const created = await factory.createConnection(entry, { userInitiated: true });
		assert.ok(created.transportDisposable);
		store.add(created.transportDisposable);
		const call = spy.getCalls().find(call => call.args[0] === AgentHostProtocolClient);
		assert.ok(call);
		const options = call.args[3] as IAgentHostProtocolClientOptions;
		assert.ok(options.prepareReconnect);
		assert.ok(options.resolveInitialAuthentication);
		assert.deepStrictEqual({
			budget: options.reconnectPolicy?.maxElapsedTimeMs,
			suspend: options.onDidSuspend === fixture.powerSuspend.event,
			resume: options.onDidResume === fixture.powerResume.event,
		}, { budget: 120_000, suspend: true, resume: true });
		fixture.setReconnectResult({ kind: 'token', token: { ...clientToken(undefined), access_token: 'fresh-ticket' } });
		await options.prepareReconnect();
		const makeTransport = call.args[2] as () => IProtocolTransport;
		const transport = store.add(makeTransport());
		const transportCall = spy.getCalls().find(call => call.args[0] === WebPubSubRelayTransport);
		assert.ok(transportCall);
		const transportOptions = transportCall.args[1] as IWebPubSubRelayTransportOptions;
		assert.strictEqual(transport.clientConnectionKind, AgentHostClientConnectionKind.MissionControl);
		assert.strictEqual(new URL(transportOptions.url).searchParams.get('access_token'), 'fresh-ticket');
		assert.deepStrictEqual(await options.resolveInitialAuthentication(), { resource: 'https://api.github.com', token: 'identity-only-token' });
		await timeout(30_000);
		fixture.setReconnectResult({ kind: 'token', token: { ...clientToken(undefined), host_encryption_key: { ...key, key_id: 'different' } } });
		await assert.rejects(options.prepareReconnect(), /could not be refreshed/);
		fixture.setReconnectResult(new CloudSandboxRequestError(404, 'Environment not found'));
		await timeout(30_000);
		await assert.rejects(options.prepareReconnect(), error => error instanceof NonReconnectableTransportError && error.reason === AgentHostTransportFailureReason.HostNotRunning);
		assert.strictEqual(fixture.entries().length, 0);
		const clientCreations = spy.getCalls().filter(call => call.args[0] === AgentHostProtocolClient).length;
		await assert.rejects(factory.createConnection(entry, { userInitiated: false }), /No cloud sandbox connection is staged/);
		assert.strictEqual(spy.getCalls().filter(call => call.args[0] === AgentHostProtocolClient).length, clientCreations);
		const stagingFactory = factory as IRemoteAgentHostConnectionFactory & {
			stageConfiguration(options: ICloudSandboxConnectOptions, token: ICloudSandboxClientToken): void;
		};
		const addressOptions: ICloudSandboxConnectOptions = { environmentId: 'sandbox', name: 'Sandbox', environmentKind: 'user-local' };
		stagingFactory.stageConfiguration(addressOptions, initial);
		const replacement = await factory.createConnection(entry, { userInitiated: true });
		assert.ok(replacement.transportDisposable);
		store.add(replacement.transportDisposable);
		const replacementCall = spy.getCalls().filter(call => call.args[0] === AgentHostProtocolClient).at(-1);
		assert.ok(replacementCall);
		const replacementOptions = replacementCall.args[3] as IAgentHostProtocolClientOptions;
		assert.ok(replacementOptions.prepareReconnect);
		const late = new DeferredPromise<CloudSandboxConnectResult>();
		fixture.setReconnectResult(late.p);
		const pending = replacementOptions.prepareReconnect();
		stagingFactory.stageConfiguration(addressOptions, { ...initial, access_token: 'newer-staging' });
		late.error(new CloudSandboxRequestError(404, 'Old environment ticket refused'));
		await assert.rejects(pending, isCancellationError);
		assert.strictEqual(fixture.entries().length, 1);
		created.transportDisposable.dispose();
		replacement.transportDisposable.dispose();
		transport.dispose();
		fixture.service.dispose();
	}));

	for (const isSessionsWindow of [false, true]) {
		test(`wires protocol diagnostics and real window identity for ${isSessionsWindow ? 'Agents' : 'Editor'}`, () => runWithFakedTimers({}, async () => {
			const connectionId = generateUuid();
			const environmentId = generateUuid();
			const sessionId = generateUuid();
			const fixture = createService(store, [{ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload', connectionId) }], undefined, isSessionsWindow);
			fixture.service.connectThroughFactory = true;
			const diagnostics = store.add(new Emitter<IConnectionDiagnosticEvent>());
			const actions = store.add(new Emitter<ActionEnvelope>());
			fixture.instantiationService.stubInstance(AgentHostProtocolClient, {
				dispose: () => { },
				onDidConnectionDiagnostic: diagnostics.event,
				onDidAction: actions.event,
				getConnectionDiagnosticState: () => ({ connectionState: 'connected', authenticationRestorePending: false, lastSuccessfulResponseAgeMs: 25 }),
			});
			const createInstance = sinon.spy(fixture.instantiationService, 'createInstance');
			const provisioningStartedAt = Date.now();
			await timeout(100);
			const connecting = fixture.service.connect({ environmentId, name: 'Sandbox', connectionSource: 'created', provisioningStartedAt }, CancellationToken.None);
			await fixture.started;
			const factory = fixture.getFactory();
			const created = await factory.createConnection(factory.entries.get()[0], { userInitiated: true });
			store.add(created.connection);
			assert.ok(created.transportDisposable);
			store.add(created.transportDisposable);
			const options = createInstance.getCalls().find(call => call.args[0] === AgentHostProtocolClient)?.args[3] as IAgentHostProtocolClientOptions;
			diagnostics.fire({ operationId: 'dial', phase: 'transport.connect', outcome: 'started', timestamp: Date.now() });
			await timeout(20);
			diagnostics.fire({ operationId: 'dial', phase: 'transport.connect', outcome: 'succeeded', timestamp: Date.now() });
			diagnostics.fire({ operationId: 'auth', phase: 'protocol.authentication', outcome: 'started', timestamp: Date.now() });
			await timeout(30);
			fixture.settle();
			await connecting;
			await options.prepareReconnect?.();
			actions.fire({ serverSeq: 1, channel: `ahp-session:/${sessionId}`, origin: undefined, action: { type: ActionType.SessionReady } });
			created.transportDisposable.dispose();
			created.connection.dispose();
			fixture.service.dispose();
			assert.deepStrictEqual({
				client: options.clientInfo?.name, events: fixture.events, listening: diagnostics.hasListeners() || actions.hasListeners(),
				sessionObservations: fixture.lifecycleEvents.filter(event => event.data?.phase === 'session.ready').map(event => [event.data?.environmentId, event.data?.agentSessionId, event.data?.connectionId, event.data?.connectionState, event.data?.lastSuccessfulResponseAgeMs]),
				protocolStates: fixture.lifecycleEvents.filter(event => event.data?.phase === 'protocol.authentication').map(event => [event.data?.connectionState, event.data?.authenticationRestorePending]),
				credentialStates: fixture.lifecycleEvents.filter(event => event.data?.phase === 'credentials').map(event => [event.data?.outcome, event.data?.connectionState]),
			}, {
				client: isSessionsWindow ? 'vscode-agents-window' : 'vscode-editor-window',
				events: [{
					eventName: 'cloudSandboxConnectionOutcome', data: {
						...connectionDetails, operation: 'connect', outcome: 'success', stage: 'authentication', durationMs: 50,
						environmentOperation: 'provision', provisioningMs: 100, readinessMs: 150,
						reservationWaitMs: undefined,
						connectionMs: 50,
						surface: isSessionsWindow ? (isWeb ? 'agentsWeb' : 'agentsDesktop') : connectionDetails.surface, source: 'created',
						credentialOperations: 1, transportAttempts: 1, relayMs: 20, authenticationMs: 30,
					},
				}],
				listening: false,
				sessionObservations: [[environmentId, sessionId, connectionId, 'connected', 25]],
				protocolStates: [['connected', false]],
				credentialStates: [['started', undefined], ['succeeded', undefined], ['started', undefined], ['succeeded', undefined], ['started', 'connected'], ['succeeded', 'connected']],
			});
		}));
	}

	for (const stage of ['credentials', 'connection'] as const) {
		test(`the overall connection deadline cancels stalled ${stage} work and ignores late success`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const tokenResponse = new DeferredPromise<CloudSandboxConnectResult>();
			const ready = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
			const fixture = createService(store, [
				stage === 'credentials' ? () => tokenResponse.p : { kind: 'token', token: clientToken('copilot-sealed.v1.key.payload') },
			], () => ready.p);
			fixture.service.connectThroughFactory = true;
			const failed = assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), /timed out after 600 seconds/);
			await timeout(600_000);
			await failed;
			assert.deepStrictEqual(fixture.warnings, [
				`[CloudSandboxAgentHost] Connection timeout: environmentId=env-1 sessionId=none clientId=${stage === 'credentials' ? 'none' : 'client-1'} stage=${stage} durationMs=600000`,
			]);
			await tokenResponse.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.late') });
			await ready.complete({ address: cloudSandboxAddress('env-1'), name: 'Sandbox', status: RemoteAgentHostConnectionStatus.connected });
			await timeout(0);
			fixture.service.dispose();
			assert.deepStrictEqual({
				entries: fixture.getFactory().entries.get(),
				sealed: fixture.service.getSealedGitHubToken('env-1'),
				outcomes: fixture.events.filter(event => event.eventName === 'cloudSandboxConnectionOutcome').map(event => event.data),
			}, {
				entries: [], sealed: undefined,
				outcomes: [{ ...connectionDetails, operation: 'connect', outcome: 'failure', stage, durationMs: 600_000, readinessMs: 600_000, preparationMs: stage === 'credentials' ? 600_000 : 0, connectionMs: stage === 'connection' ? 600_000 : 0, credentialOperations: 1, credentialsMs: stage === 'credentials' ? 600_000 : 0 }],
			});
		}));
	}

	for (const wakingResponses of [0, 13, 19, 25]) {
		test(`retries an unanswered credential request after ${wakingResponses} waking responses`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const requestTimes: number[] = [];
			const waking: CloudSandboxConnectResult = { kind: 'waking', waking: { retryAfterSeconds: 1 } };
			const fixture = createService(store, [
				...Array.from({ length: wakingResponses }, () => waking),
				async () => {
					requestTimes.push(Date.now());
					await timeout(30_000);
					throw new CloudSandboxNetworkError('Fetch timeout: 30000ms');
				},
				async () => {
					requestTimes.push(Date.now());
					return { kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') };
				},
			]);
			const address = await fixture.service.connect({ environmentId: 'env-1', sessionId: 'session-1', name: 'Sandbox' }, CancellationToken.None);
			fixture.service.dispose();
			assert.deepStrictEqual({
				address,
				requests: fixture.requestCalls(),
				methods: [...new Set(fixture.requests.map(request => request.method))],
				preservedScope: fixture.requests.every(({ request, token }) => request.environmentId === 'env-1' && request.sessionId === 'session-1' && token === fixture.requests[0].token),
				retryDelayMs: requestTimes[1] - requestTimes[0],
				ready: fixture.service.sealedTokenAtEstablish,
			}, {
				address: cloudSandboxAddress('env-1'), requests: wakingResponses + 2, methods: ['connect'],
				preservedScope: true, retryDelayMs: 60_000, ready: 'copilot-sealed.v1.key.ready',
			});
		}));
	}

	test('repeated unanswered requests stop at the overall connection deadline', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = Date.now();
		const fixture = createService(store, [async () => {
			await timeout(30_000);
			throw new CloudSandboxNetworkError('Fetch timeout: 30000ms');
		}]);
		await assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), /timed out after 600 seconds/);
		const elapsed = Date.now() - started;
		await timeout(60_000);
		assert.deepStrictEqual({
			elapsed, requests: fixture.requestCalls(), ready: fixture.service.sealedTokenAtEstablish,
		}, { elapsed: 600_000, requests: 10, ready: undefined });
	}));

	test('cancelling the network retry wait prevents another credential request', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const source = store.add(new CancellationTokenSource());
		const fixture = createService(store, [
			new CloudSandboxNetworkError('network unavailable'),
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
		]);
		const connecting = assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, source.token), isCancellationError);
		await timeout(15_000);
		source.cancel();
		await connecting;
		await timeout(30_000);
		assert.deepStrictEqual({
			requests: fixture.requestCalls(), ready: fixture.service.sealedTokenAtEstablish,
		}, { requests: 1, ready: undefined });
	}));

	for (const failure of [
		new CloudSandboxAuthenticationRequiredError(),
		new CancellationError(),
		new Error('Unexpected credential response'),
		...[400, 401, 403, 404, 408, 409, 500, 503].map(status => new CloudSandboxRequestError(status, `HTTP ${status}`)),
	]) {
		test(`does not retry a credential failure with an explicit response or no network classification: ${failure.message}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const fixture = createService(store, [
				failure,
				{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
			]);
			await assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), error => error === failure);
			assert.deepStrictEqual({
				requests: fixture.requestCalls(), ready: fixture.service.sealedTokenAtEstablish,
			}, { requests: 1, ready: undefined });
		}));
	}

	for (const status of [403, 429]) {
		test(`retries HTTP ${status} rate-limited admission after the server delay`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const started = Date.now();
			const times: number[] = [];
			let attempts = 0;
			const fixture = createService(store, [async () => {
				times.push(Date.now() - started);
				if (attempts++ === 0) {
					throw new CloudSandboxRequestError(status, 'rate limited', 45, { code: 'rate_limit_exceeded', limitedResource: 'token_mint' });
				}
				return { kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') };
			}]);
			await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
			fixture.service.dispose();
			assert.deepStrictEqual({ times, requests: fixture.requestCalls() }, { times: [0, 45_000], requests: 2 });
		}));
	}

	test('rate-limited admission stops after three retries', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const failure = new CloudSandboxRequestError(429, 'rate limited', undefined, { code: 'rate_limit_exceeded' });
		const fixture = createService(store, [failure]);
		await assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), error => error === failure);
		assert.strictEqual(fixture.requestCalls(), 4);
	}));

	test('successful waking polls do not consume the admission failure deadline', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = Date.now();
		const failure = new CloudSandboxRequestError(429, 'rate limited', 5, { code: 'rate_limit_exceeded' });
		const fixture = createService(store, [
			failure,
			{ kind: 'waking', waking: { retryAfterSeconds: 130 } },
			failure,
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
		]);
		await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		fixture.service.dispose();
		const elapsed = Date.now() - started;
		assert.deepStrictEqual({ requests: fixture.requestCalls(), respectedDelays: elapsed >= 140_000 && elapsed <= 141_000 }, { requests: 4, respectedDelays: true });
	}));

	test('successful waking polls reset consecutive admission failure counts', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const failure = new CloudSandboxRequestError(429, 'rate limited', 5, { code: 'rate_limit_exceeded' });
		const responses: ScriptedConnectResult[] = Array.from({ length: 4 }, (): ScriptedConnectResult[] => [
			failure, { kind: 'waking', waking: { retryAfterSeconds: 1 } },
		]).flat();
		const fixture = createService(store, [...responses, { kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') }]);
		await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		fixture.service.dispose();
		assert.strictEqual(fixture.requestCalls(), 9);
	}));

	test('rate-limited credential completion keeps the client identity and waits for a sealed token', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = Date.now();
		const fixture = createService(store, [
			{ kind: 'token', token: clientToken(undefined, 'initial-client') },
			new CloudSandboxRequestError(403, 'rate limited', 45, { code: 'rate_limit_exceeded', limitedResource: 'token_mint' }),
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready', 'initial-client') },
		]);
		await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		fixture.service.dispose();
		assert.deepStrictEqual({
			elapsed: Date.now() - started, token: fixture.service.sealedTokenAtEstablish,
			requests: fixture.requests.map(request => ({ method: request.method, clientId: request.clientId })),
		}, {
			elapsed: 45_000, token: 'copilot-sealed.v1.key.ready',
			requests: [{ method: 'connect', clientId: undefined }, { method: 'reconnect', clientId: 'initial-client' }, { method: 'reconnect', clientId: 'initial-client' }],
		});
	}));

	test('does not shorten a rate-limit wait that exceeds the retry budget', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const failure = new CloudSandboxRequestError(429, 'rate limited', 300, { code: 'rate_limit_exceeded' });
		const fixture = createService(store, [failure]);
		await assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), error => error === failure);
		assert.strictEqual(fixture.requestCalls(), 1);
	}));

	for (const readyAfterMs of [60_000, 590_000]) {
		test(`one-second pending responses can reach readiness after ${readyAfterMs}ms without exhausting a poll count`, () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1000 }, async () => {
			const started = Date.now();
			const requestTimes: number[] = [];
			const fixture = createService(store, [async () => {
				requestTimes.push(Date.now());
				return Date.now() - started < readyAfterMs
					? { kind: 'waking', waking: { retryAfterSeconds: 1 } }
					: { kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') };
			}]);
			await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
			const elapsed = Date.now() - started;
			fixture.service.dispose();
			assert.deepStrictEqual({
				ready: fixture.service.sealedTokenAtEstablish,
				withinReadinessWindow: elapsed >= readyAfterMs && elapsed < readyAfterMs + 1200,
				moreThanTwentyRequests: fixture.requestCalls() > 20,
				serverPacing: requestTimes.slice(1).every((time, index) => time - requestTimes[index] >= 1000 && time - requestTimes[index] < 1200),
			}, { ready: 'copilot-sealed.v1.key.ready', withinReadinessWindow: true, moreThanTwentyRequests: true, serverPacing: true });
		}));
	}

	for (const responseDelayMs of [0, 20_000]) {
		test(`pending responses stop at the connection deadline with ${responseDelayMs}ms request latency`, () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1000 }, async () => {
			const started = Date.now();
			const fixture = createService(store, [async () => {
				if (responseDelayMs > 0) {
					await timeout(responseDelayMs);
				}
				return { kind: 'waking', waking: { retryAfterSeconds: 1 } };
			}]);
			await assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), /timed out after 600 seconds/);
			const elapsed = Date.now() - started;
			const requestsAtDeadline = fixture.requestCalls();
			await timeout(60_000);
			assert.deepStrictEqual({
				elapsed,
				moreThanTwentyRequests: requestsAtDeadline > 20,
				stopped: fixture.requestCalls() === requestsAtDeadline,
				ready: fixture.service.sealedTokenAtEstablish,
			}, { elapsed: 600_000, moreThanTwentyRequests: true, stopped: true, ready: undefined });
		}));
	}

	for (const retryAfterSeconds of [600, 900, 3_000_000]) {
		test(`a ${retryAfterSeconds}s server delay reaches the connection deadline without retrying early`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const started = Date.now();
			const fixture = createService(store, [
				{ kind: 'waking', waking: { retryAfterSeconds } },
				{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
			]);
			await assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None), /timed out after 600 seconds/);
			const elapsed = Date.now() - started;
			await timeout(60_000);
			assert.deepStrictEqual({
				elapsed, requests: fixture.requestCalls(), ready: fixture.service.sealedTokenAtEstablish,
			}, { elapsed: 600_000, requests: 1, ready: undefined });
		}));
	}

	test('cancelling a pending wake prevents another credential request', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const source = store.add(new CancellationTokenSource());
		const fixture = createService(store, [
			{ kind: 'waking', waking: { retryAfterSeconds: 45 } },
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
		]);
		const connecting = assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, source.token), isCancellationError);
		await timeout(5000);
		source.cancel();
		await connecting;
		await timeout(60_000);
		assert.deepStrictEqual({
			requests: fixture.requestCalls(), ready: fixture.service.sealedTokenAtEstablish,
		}, { requests: 1, ready: undefined });
	}));

	test('a zero-second server delay cannot cause a busy polling loop', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = Date.now();
		const fixture = createService(store, [
			{ kind: 'waking', waking: { retryAfterSeconds: 0 } },
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
		]);
		await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		const elapsed = Date.now() - started;
		fixture.service.dispose();
		assert.deepStrictEqual({
			requests: fixture.requestCalls(), paced: elapsed >= 1000 && elapsed < 1200,
		}, { requests: 2, paced: true });
	}));

	for (const missingSealedToken of [false, true]) {
		test(`honors a long server retry delay ${missingSealedToken ? 'during credential completion' : 'during wake'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const started = Date.now();
			const fixture = createService(store, [
				...(missingSealedToken ? [{ kind: 'token' as const, token: clientToken(undefined) }] : []),
				{ kind: 'waking', waking: { retryAfterSeconds: 45 } },
				{ kind: 'token', token: clientToken('copilot-sealed.v1.key.ready') },
			]);
			await fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
			const elapsed = Date.now() - started;
			fixture.service.dispose();
			assert.deepStrictEqual({
				ready: fixture.service.sealedTokenAtEstablish,
				honoredServerDelay: elapsed >= 45_000 && elapsed < 46_000,
				requests: fixture.requests.map(({ method, clientId }) => ({ method, clientId })),
			}, {
				ready: 'copilot-sealed.v1.key.ready',
				honoredServerDelay: true,
				requests: missingSealedToken ? [
					{ method: 'connect', clientId: undefined },
					{ method: 'reconnect', clientId: 'client-1' },
					{ method: 'reconnect', clientId: 'client-1' },
				] : [
					{ method: 'connect', clientId: undefined },
					{ method: 'connect', clientId: undefined },
				],
			});
		}));
	}

	async function createRecoveryFixture(
		refresh?: () => Promise<CloudSandboxConnectResult>,
		initialToken: ICloudSandboxClientToken = clientToken('copilot-sealed.v1.key.original'),
		environmentKind: ICloudSandboxConnectOptions['environmentKind'] = undefined,
	) {
		const fixture = createService(store, [{ kind: 'token', token: initialToken }]);
		fixture.service.connectThroughFactory = true;
		const connecting = fixture.service.connect({ environmentId: 'env-1', sessionId: 'session-1', name: 'Sandbox', environmentKind }, CancellationToken.None);
		await fixture.started;
		const response = new DeferredPromise<CloudSandboxConnectResult>();
		let refreshCalls = 0;
		const refreshTimes: number[] = [];
		fixture.instantiationService.stub(ICloudSandboxApiService, new class extends mock<ICloudSandboxApiService>() {
			override async getIdentityToken(): Promise<ICloudSandboxIdentityToken> { return { token: 'identity-only-token' }; }
			override async reconnect(request: Parameters<ICloudSandboxApiService['reconnect']>[0]): Promise<CloudSandboxConnectResult> {
				request.onRequest?.('issued');
				refreshCalls++;
				refreshTimes.push(Date.now());
				return refresh ? refresh() : response.p;
			}
		}());
		fixture.instantiationService.stubInstance(AgentHostProtocolClient, {
			dispose: () => { },
			onDidChangeConnectionState: Event.None,
			onDidConnectionDiagnostic: Event.None,
			onDidAction: Event.None,
			getConnectionDiagnosticState: () => ({}),
		});
		const createInstance = sinon.spy(fixture.instantiationService, 'createInstance');
		const factory = fixture.getFactory();
		const entry = factory.entries.get()[0];
		async function createConnection(userInitiated: boolean) {
			const created = await factory.createConnection(entry, { userInitiated });
			assert.ok(created.transportDisposable);
			store.add(created.transportDisposable);
			store.add(created.connection);
			const call = createInstance.getCalls().findLast(call => call.args[0] === AgentHostProtocolClient);
			assert.ok(call);
			const options = call?.args[3] as IAgentHostProtocolClientOptions | undefined;
			assert.ok(options?.prepareReconnect && options.prepareAuthentication && options.resolveInitialAuthentication);
			return {
				connection: created.connection, resources: created.transportDisposable,
				makeTransport: call.args[2] as () => IProtocolTransport,
				prepareReconnect: options.prepareReconnect, prepareAuthentication: options.prepareAuthentication,
				resolveAuthentication: options.resolveInitialAuthentication,
			};
		}
		let current = await createConnection(true);
		return {
			...fixture, response, initialToken, refreshTimes, createInstance, connecting,
			get resources() { return current.resources; },
			prepareReconnect: () => current.prepareReconnect(),
			prepareAuthentication: () => current.prepareAuthentication(),
			resolveAuthentication: () => current.resolveAuthentication(),
			makeTransport: () => current.makeTransport(),
			refreshCalls: () => refreshCalls,
			async redial(): Promise<void> {
				current.connection.dispose();
				current.resources.dispose();
				current = await createConnection(false);
			},
			async finish(): Promise<void> {
				fixture.settle();
				await connecting;
				current.connection.dispose();
				current.resources.dispose();
				fixture.service.dispose();
			},
		};
	}

	for (const environmentKind of ['cloud', 'user-local'] as const) {
		for (const teardown of ['disconnect', 'dispose', 'replace', ...(environmentKind === 'user-local' ? ['account change'] : [])]) {
			test(`${environmentKind} cancels a pending admission request on ${teardown}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const initial = { ...clientToken('copilot-sealed.v1.key.original'), expires_at: new Date(Date.now()).toISOString() };
				const fixture = createService(store, [{ kind: 'token', token: initial }]);
				fixture.service.connectThroughFactory = true;
				const options: ICloudSandboxConnectOptions = {
					environmentId: 'env-1', name: 'Host', environmentKind: environmentKind === 'user-local' ? 'user-local' : undefined,
				};
				const connecting = fixture.service.connect(options, CancellationToken.None);
				await fixture.started;
				fixture.settle();
				await connecting;
				const factory = fixture.getFactory();
				const response = new DeferredPromise<CloudSandboxConnectResult>();
				fixture.setReconnectResult(response.p);
				const createInstance = sinon.spy(fixture.instantiationService, 'createInstance');
				const cancelled = assert.rejects(factory.createConnection(fixture.entries()[0], { userInitiated: true }), isCancellationError);
				const requestToken = fixture.requests.at(-1)?.token;
				assert.ok(requestToken);
				if (teardown === 'disconnect') {
					await fixture.service.disconnect('env-1');
				} else if (teardown === 'dispose') {
					fixture.service.dispose();
				} else if (teardown === 'account change') {
					fixture.changeAccount('account-b');
				} else {
					const stagingFactory = factory as IRemoteAgentHostConnectionFactory & {
						stageConfiguration(options: ICloudSandboxConnectOptions, token: ICloudSandboxClientToken): void;
					};
					stagingFactory.stageConfiguration(options, clientToken('copilot-sealed.v1.key.replacement'));
				}
				await cancelled;
				await response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.late') });
				await timeout(0);
				const sealed = fixture.service.getSealedGitHubToken('env-1');
				fixture.service.dispose();
				assert.deepStrictEqual({
					cancelled: requestToken.isCancellationRequested,
					sealed,
					protocolClients: createInstance.getCalls().filter(call => call.args[0] === AgentHostProtocolClient).length,
				}, {
					cancelled: true,
					sealed: teardown === 'replace' ? 'copilot-sealed.v1.key.replacement' : teardown === 'dispose' ? initial.encrypted_github_token : undefined,
					protocolClients: 0,
				});
			}));
		}

		for (const statusCode of [403, 404]) {
			test(`${environmentKind} factory withdraws permanently rejected expired credentials with status ${statusCode}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const fixture = createService(store, [{
					kind: 'token', token: {
						...clientToken('copilot-sealed.v1.key.original'), expires_at: new Date(Date.now()).toISOString(),
					}
				}]);
				fixture.service.connectThroughFactory = true;
				const connecting = fixture.service.connect({
					environmentId: 'env-1', name: 'Host', environmentKind: environmentKind === 'user-local' ? 'user-local' : undefined,
				}, CancellationToken.None);
				await fixture.started;
				const factory = fixture.getFactory();
				const entry = fixture.entries()[0];
				const createInstance = sinon.spy(fixture.instantiationService, 'createInstance');
				fixture.setReconnectResult(new CloudSandboxRequestError(statusCode, 'Environment unavailable'));
				await assert.rejects(factory.createConnection(entry, { userInitiated: true }), error =>
					error instanceof NonReconnectableTransportError
					&& error.reason === (statusCode === 404 ? AgentHostTransportFailureReason.HostNotRunning : AgentHostTransportFailureReason.Unknown));
				await assert.rejects(factory.createConnection(entry, { userInitiated: false }), /No cloud sandbox connection is staged/);
				const sealed = fixture.service.getSealedGitHubToken('env-1');
				fixture.settle();
				await connecting;
				fixture.service.dispose();
				assert.deepStrictEqual({
					entries: fixture.entries().length,
					sealed,
					requests: fixture.requests.map(request => request.method),
					protocolClients: createInstance.getCalls().filter(call => call.args[0] === AgentHostProtocolClient).length,
				}, { entries: 0, sealed: undefined, requests: ['connect', 'reconnect'], protocolClients: 0 });
			}));
		}

		test(`${environmentKind} factory preserves expired-ticket backoff across failed preflight attempts without background retries`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const fixture = createService(store, [{
				kind: 'token', token: {
					...clientToken('copilot-sealed.v1.key.original'), expires_at: new Date(Date.now()).toISOString(),
				}
			}]);
			fixture.service.connectThroughFactory = true;
			const connecting = fixture.service.connect({
				environmentId: 'env-1', name: 'Host', environmentKind: environmentKind === 'user-local' ? 'user-local' : undefined,
			}, CancellationToken.None);
			await fixture.started;
			const factory = fixture.getFactory();
			const entry = fixture.entries()[0];
			const requestTimes: number[] = [];
			fixture.instantiationService.stub(ICloudSandboxApiService, new class extends mock<ICloudSandboxApiService>() {
				override async reconnect(): Promise<CloudSandboxConnectResult> {
					requestTimes.push(Date.now());
					if (requestTimes.length === 1) {
						throw new CloudSandboxRequestError(503, 'Unavailable');
					}
					return { kind: 'token', token: clientToken('copilot-sealed.v1.key.fresh') };
				}
			}());
			fixture.instantiationService.stubInstance(AgentHostProtocolClient, new class extends mock<AgentHostProtocolClient>() {
				override readonly onDidConnectionDiagnostic = Event.None;
				override readonly onDidAction = Event.None;
				override getConnectionDiagnosticState() { return {}; }
				override dispose(): void { }
			}());
			const start = Date.now();
			await assert.rejects(factory.createConnection(entry, { userInitiated: true }), /usable future expiry/);
			await timeout(10_000);
			const retry = factory.createConnection(entry, { userInitiated: false });
			await timeout(19_999);
			const requestsBeforeDeadline = requestTimes.length;
			const created = await retry;
			assert.ok(created.transportDisposable);
			store.add(created.transportDisposable);
			store.add(created.connection);
			fixture.settle();
			await connecting;
			await timeout(120_000);
			created.transportDisposable.dispose();
			fixture.service.dispose();
			assert.deepStrictEqual({ requestsBeforeDeadline, requestTimes: requestTimes.map(time => time - start) }, {
				requestsBeforeDeadline: 1, requestTimes: [0, 30_000],
			});
		}));

		test(`${environmentKind} factory acquires valid admission credentials before opening its first transport with an expired staged ticket`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const fixture = await createRecoveryFixture(
				async () => ({ kind: 'token', token: { ...clientToken('copilot-sealed.v1.key.fresh'), access_token: 'fresh-ticket' } }),
				{ ...clientToken('copilot-sealed.v1.key.original'), expires_at: new Date(Date.now()).toISOString() },
				environmentKind === 'user-local' ? 'user-local' : undefined,
			);
			const transport = store.add(fixture.makeTransport());
			const transportCall = fixture.createInstance.getCalls().find(call => call.args[0] === WebPubSubRelayTransport);
			assert.ok(transportCall);
			const transportOptions = transportCall.args[1] as IWebPubSubRelayTransportOptions;
			const authentication = await fixture.resolveAuthentication();
			await fixture.finish();
			assert.deepStrictEqual({
				requests: fixture.refreshCalls(),
				ticket: new URL(transportOptions.url).searchParams.get('access_token'),
				sealed: authentication?.token,
			}, { requests: 1, ticket: 'fresh-ticket', sealed: environmentKind === 'user-local' ? 'identity-only-token' : 'copilot-sealed.v1.key.fresh' });
			transport.dispose();
		}));

		test(`${environmentKind} connections do not refresh idle credentials and acquire a usable ticket only when reconnecting after expiry`, () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 400 }, async () => {
			const initial = { ...clientToken('copilot-sealed.v1.key.original'), expires_at: new Date(Date.now() + 120_000).toISOString() };
			const fixture = await createRecoveryFixture(
				async () => ({ kind: 'token', token: { ...clientToken('copilot-sealed.v1.key.fresh'), access_token: 'fresh-ticket' } }),
				initial,
				environmentKind === 'user-local' ? 'user-local' : undefined,
			);
			fixture.settle();
			await fixture.connecting;
			const transportSpy = fixture.createInstance;
			const snapshots = [];
			const start = Date.now();
			for (const elapsed of [60_000, 120_000, 600_000, 12 * 60 * 60_000]) {
				await timeout(start + elapsed - Date.now());
				snapshots.push({ elapsed, requests: fixture.refreshCalls(), transports: transportSpy.getCalls().filter(call => call.args[0] === WebPubSubRelayTransport).length });
			}
			await fixture.prepareReconnect();
			const transport = store.add(fixture.makeTransport());
			const transportCall = transportSpy.getCalls().find(call => call.args[0] === WebPubSubRelayTransport);
			assert.ok(transportCall);
			const transportOptions = transportCall.args[1] as IWebPubSubRelayTransportOptions;
			await timeout(12 * 60 * 60_000);
			await fixture.finish();
			assert.deepStrictEqual({
				snapshots, requestsAfterRecovery: fixture.refreshCalls(),
				transportToken: new URL(transportOptions.url).searchParams.get('access_token'),
				connectionKind: transport.clientConnectionKind,
			}, {
				snapshots: [60_000, 120_000, 600_000, 12 * 60 * 60_000].map(elapsed => ({ elapsed, requests: 0, transports: 0 })),
				requestsAfterRecovery: 1, transportToken: 'fresh-ticket',
				connectionKind: environmentKind === 'user-local' ? AgentHostClientConnectionKind.MissionControl : AgentHostClientConnectionKind.WebPubSub,
			});
			transport.dispose();
		}));
	}

	test('tries cached credentials after a brief interruption and repairs setup after that retry fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = await createRecoveryFixture(undefined, clientToken('copilot-sealed.v1.key.original'));
		fixture.setState('connected');
		await fixture.prepareReconnect();
		const fastPathRequests = fixture.refreshCalls();
		const repairing = fixture.prepareReconnect();
		await fixture.response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.refreshed') });
		await repairing;
		const sealed = fixture.service.getSealedGitHubToken('env-1');
		await fixture.finish();

		assert.deepStrictEqual({ fastPathRequests, repairRequests: fixture.refreshCalls(), sealed }, {
			fastPathRequests: 0, repairRequests: 1, sealed: 'copilot-sealed.v1.key.refreshed',
		});
	}));

	test('refreshes before authenticating a fresh host without refreshing the initial authentication', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = await createRecoveryFixture(undefined, clientToken('copilot-sealed.v1.key.original'));
		await fixture.prepareAuthentication();
		const initial = await fixture.resolveAuthentication();
		const initialRequests = fixture.refreshCalls();
		fixture.setState('connected');
		await fixture.prepareReconnect();
		const preparing = fixture.prepareAuthentication();
		await fixture.response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.new-key.refreshed') });
		await preparing;
		const restored = await fixture.resolveAuthentication();
		await fixture.finish();

		assert.deepStrictEqual({
			initial: initial?.token, initialRequests, restored: restored?.token, refreshes: fixture.refreshCalls(),
		}, {
			initial: 'copilot-sealed.v1.key.original', initialRequests: 0,
			restored: 'copilot-sealed.v1.new-key.refreshed', refreshes: 1,
		});
	}));

	test('retains successful admission refresh pacing across protocol-client replacements', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const start = Date.now();
		const fixture = await createRecoveryFixture(
			async () => ({ kind: 'token', token: clientToken('copilot-sealed.v1.key.refreshed') }),
			clientToken('copilot-sealed.v1.key.original'),
		);
		await fixture.prepareReconnect();
		await fixture.redial();
		const recovery = fixture.prepareReconnect();
		await timeout(30_000);
		await recovery;
		await fixture.finish();

		assert.deepStrictEqual(fixture.refreshTimes.map(time => time - start), [0, 30_000]);
	}));

	test('authentication challenges and reconnect preparation share credential renewal', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = await createRecoveryFixture();
		const authenticating = fixture.service.refreshSealedGitHubToken('env-1');
		const reconnecting = fixture.prepareReconnect();
		await fixture.response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.refreshed') });
		const [sealed] = await Promise.all([authenticating, reconnecting]);
		await fixture.finish();

		assert.deepStrictEqual({ sealed, requests: fixture.refreshCalls() }, {
			sealed: 'copilot-sealed.v1.key.refreshed', requests: 1,
		});
	}));

	for (const reason of ['expired challenge', 'fresh initialization']) {
		for (const sealed of [undefined, '', 'copilot-sealed.v1.key.original', 'plaintext']) {
			test(`requires a new sealed credential for ${reason}: ${sealed ?? 'omitted'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const fixture = await createRecoveryFixture(
					async () => ({ kind: 'token', token: { ...clientToken(sealed), encrypted_github_token: sealed } }),
					clientToken('copilot-sealed.v1.key.original'),
				);
				try {
					if (reason === 'fresh initialization') {
						await fixture.resolveAuthentication();
					}
					await assert.rejects(
						reason === 'expired challenge' ? fixture.service.refreshSealedGitHubToken('env-1') : fixture.prepareAuthentication(),
						/did not provide a new sealed token/,
					);
				} finally {
					await fixture.finish();
				}
			}));
		}
	}

	test('a relay-only refresh does not count as renewed authentication', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let refreshes = 0;
		const fixture = await createRecoveryFixture(
			async () => ({ kind: 'token', token: clientToken(++refreshes === 1 ? undefined : 'copilot-sealed.v1.key.renewed') }),
			clientToken('copilot-sealed.v1.key.original'),
		);
		try {
			await fixture.resolveAuthentication();
			fixture.setState('connected');
			await fixture.prepareReconnect();
			await fixture.prepareReconnect();
			const authenticating = fixture.prepareAuthentication();
			await timeout(30_000);
			await authenticating;
			const authentication = await fixture.resolveAuthentication();

			assert.deepStrictEqual({ token: authentication?.token, refreshes }, {
				token: 'copilot-sealed.v1.key.renewed', refreshes: 2,
			});
		} finally {
			await fixture.finish();
		}
	}));

	test('cancels an authentication renewal owned by a replaced protocol client', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = await createRecoveryFixture(undefined, clientToken('copilot-sealed.v1.key.original'));
		const cancelled = assert.rejects(fixture.service.refreshSealedGitHubToken('env-1'), isCancellationError);
		await fixture.redial();
		await cancelled;
		await fixture.response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.late') });
		const sealed = fixture.service.getSealedGitHubToken('env-1');
		await fixture.finish();

		assert.deepStrictEqual({ sealed, requests: fixture.refreshCalls() }, {
			sealed: 'copilot-sealed.v1.key.original', requests: 1,
		});
	}));

	test('refreshes expired credentials before reconnect even before the first successful connection', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = await createRecoveryFixture(undefined, {
			...clientToken('copilot-sealed.v1.key.original'), expires_at: new Date(Date.now() + 120_000).toISOString(),
		});
		await timeout(120_000);
		const preparing = fixture.prepareReconnect();
		const sealedWhileRefreshing = fixture.service.getSealedGitHubToken('env-1');
		await fixture.response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.refreshed') });
		await preparing;
		const sealedAfterRefresh = fixture.service.getSealedGitHubToken('env-1');
		await fixture.finish();

		assert.deepStrictEqual({ calls: fixture.refreshCalls(), sealedWhileRefreshing, sealedAfterRefresh }, {
			calls: 1, sealedWhileRefreshing: fixture.initialToken.encrypted_github_token, sealedAfterRefresh: 'copilot-sealed.v1.key.refreshed',
		});
	}));

	test('disposes recovery refresh with the connection resources and ignores its late result', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = await createRecoveryFixture();
		const preparing = assert.rejects(fixture.prepareReconnect(), isCancellationError);
		fixture.resources.dispose();
		await preparing;
		await fixture.response.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.late') });
		await timeout(60_000);
		const sealedAfterDisposal = fixture.service.getSealedGitHubToken('env-1');
		await fixture.finish();

		assert.deepStrictEqual({ calls: fixture.refreshCalls(), sealedAfterDisposal }, {
			calls: 1, sealedAfterDisposal: fixture.initialToken.encrypted_github_token,
		});
	}));

	test('preserves a permanent refresh stop across automatic client replacements', () => runWithFakedTimers({}, async () => {
		const fixture = await createRecoveryFixture(async () => { throw new CloudSandboxRequestError(404, 'environment gone'); });
		await assert.rejects(fixture.prepareReconnect(), error => error instanceof NonReconnectableTransportError && error.reason === AgentHostTransportFailureReason.HostNotRunning);
		for (let redial = 0; redial < 2; redial++) {
			await assert.rejects(fixture.redial(), /No cloud sandbox connection is staged/);
			await timeout(60_000);
		}
		await fixture.finish();

		assert.deepStrictEqual({
			calls: fixture.refreshCalls(),
			stops: fixture.events.filter(event => event.eventName === 'cloudSandboxCredentialRefreshStopped').map(event => event.data),
		}, {
			calls: 1,
			stops: [{ reason: 'permanentError', consecutiveFailures: 0, statusCode: 404 }],
		});
	}));

	test('preserves the refresh failure limit across automatic client replacements', () => runWithFakedTimers({}, async () => {
		const fixture = await createRecoveryFixture(async () => { throw new CloudSandboxRequestError(503, 'unavailable'); });
		await assert.rejects(fixture.prepareReconnect(), /could not be refreshed/);
		await timeout(30_000);
		const callsBeforeReplacement = fixture.refreshCalls();
		for (let attempt = 1; attempt < 4; attempt++) {
			await fixture.redial();
			await assert.rejects(fixture.prepareReconnect(), /could not be refreshed/);
		}
		await assert.rejects(fixture.prepareReconnect(), /stopped/);
		await fixture.redial();
		await assert.rejects(fixture.prepareReconnect(), /stopped/);
		await timeout(60_000);
		await fixture.finish();

		assert.deepStrictEqual({
			callsBeforeReplacement,
			calls: fixture.refreshCalls(),
			stops: fixture.events.filter(event => event.eventName === 'cloudSandboxCredentialRefreshStopped').map(event => event.data),
		}, {
			callsBeforeReplacement: 1,
			calls: 4,
			stops: [{ reason: 'consecutiveFailures', consecutiveFailures: 4, statusCode: 503 }],
		});
	}));

	test('preserves the refresh backoff deadline across automatic client replacement', () => runWithFakedTimers({}, async () => {
		const start = Date.now();
		let refreshes = 0;
		const fixture = await createRecoveryFixture(async () => {
			if (++refreshes === 1) {
				throw new CloudSandboxRequestError(503, 'unavailable');
			}
			return { kind: 'token', token: clientToken('copilot-sealed.v1.key.refreshed') };
		});
		await assert.rejects(fixture.prepareReconnect(), /could not be refreshed/);
		await timeout(10_000);
		await fixture.redial();
		const recovery = fixture.prepareReconnect();
		await timeout(19_999);
		const callsBeforeRetry = fixture.refreshCalls();
		await timeout(2);
		await recovery;
		await fixture.finish();
		await timeout(60_000);

		assert.deepStrictEqual({ callsBeforeRetry, times: fixture.refreshTimes.map(time => time - start) }, {
			callsBeforeRetry: 1, times: [0, 30_000],
		});
	}));

	test('retains the initial client identity while waiting for the sealed GitHub token', async () => {
		const request = { environmentId: 'env-1', sessionId: 'session-1' };
		const cts = store.add(new CancellationTokenSource());
		const { service, requests } = createService(store, [
			{ kind: 'token', token: clientToken(undefined, 'initial-client') },
			{ kind: 'token', token: clientToken(undefined, 'initial-client') },
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload', 'initial-client') },
		]);

		await service.connect({ ...request, name: 'Sandbox' }, cts.token);

		assert.deepStrictEqual({
			requests: requests.map(({ method, request, clientId, token }) => ({
				method, environmentId: request.environmentId, sessionId: request.sessionId, clientId, sharesCancellation: token === requests[0].token,
			})),
			clientId: service.clientIdAtEstablish,
			sealed: service.sealedTokenAtEstablish,
		}, {
			requests: [
				{ method: 'connect', ...request, clientId: undefined, sharesCancellation: true },
				{ method: 'reconnect', ...request, clientId: 'initial-client', sharesCancellation: true },
				{ method: 'reconnect', ...request, clientId: 'initial-client', sharesCancellation: true },
			],
			clientId: 'initial-client',
			sealed: 'copilot-sealed.v1.key.payload',
		});
	});

	test('uses connect while waking and retains the first minted client for credential refresh', () => runWithFakedTimers({}, async () => {
		const { service, requests } = createService(store, [
			{ kind: 'waking', waking: { retryAfterSeconds: 2 } },
			{ kind: 'token', token: clientToken(undefined, 'awakened-client') },
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload', 'awakened-client') },
		]);

		await service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		service.dispose();

		assert.deepStrictEqual(requests.map(({ method, clientId }) => ({ method, clientId })), [
			{ method: 'connect', clientId: undefined },
			{ method: 'connect', clientId: undefined },
			{ method: 'reconnect', clientId: 'awakened-client' },
		]);
	}));

	test('cancellation during credential refresh prevents staging a late result', async () => {
		const started = new DeferredPromise<void>();
		const refreshed = new DeferredPromise<CloudSandboxConnectResult>();
		const cts = store.add(new CancellationTokenSource());
		const fixture = createService(store, [
			{ kind: 'token', token: clientToken(undefined) },
			() => {
				started.complete();
				return refreshed.p;
			},
		]);
		fixture.service.connectThroughFactory = true;

		const connecting = assert.rejects(fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, cts.token), isCancellationError);
		await started.p;
		cts.cancel();
		await refreshed.complete({ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload') });
		await connecting;

		assert.deepStrictEqual({
			requests: fixture.requests.map(({ method, clientId, token }) => ({ method, clientId, cancelled: token.isCancellationRequested })),
			staged: fixture.getFactory().entries.get(),
		}, {
			requests: [
				{ method: 'connect', clientId: undefined, cancelled: true },
				{ method: 'reconnect', clientId: 'client-1', cancelled: true },
			],
			staged: [],
		});
	});

	test('disconnect removes staged credentials as well as the live connection', async () => {
		const fixture = createService(store, [{ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload') }]);
		fixture.service.connectThroughFactory = true;
		const connecting = fixture.service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		await fixture.started;
		fixture.settle();
		const address = await connecting;
		await fixture.service.disconnect(address);

		assert.deepStrictEqual({
			entries: fixture.getFactory().entries.get(),
			sealed: fixture.service.getSealedGitHubToken('env-1'),
			removed: fixture.removed,
		}, { entries: [], sealed: undefined, removed: [address] });
	});

	test('a replaced dial cannot discard the new connection configuration when it fails late', async () => {
		const first = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
		const second = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
		const secondStarted = new DeferredPromise<void>();
		let waits = 0;
		const fixture = createService(store, [
			{ kind: 'token', token: clientToken('copilot-sealed.v1.old.payload') },
			{ kind: 'token', token: clientToken('copilot-sealed.v1.new.payload') },
		], () => {
			if (++waits === 1) {
				return first.p;
			}
			secondStarted.complete();
			return second.p;
		});
		fixture.service.connectThroughFactory = true;
		const options = { environmentId: 'env-1', name: 'Sandbox' };
		const previous = assert.rejects(fixture.service.connect(options, CancellationToken.None), /old dial failed/);
		await fixture.started;
		const address = cloudSandboxAddress(options.environmentId);
		await fixture.service.disconnect(address);
		const current = fixture.service.connect(options, CancellationToken.None);
		await secondStarted.p;
		await first.error(new Error('old dial failed'));
		await previous;
		await second.complete({ address, name: options.name, status: RemoteAgentHostConnectionStatus.connected });
		await current;

		assert.deepStrictEqual({
			entries: fixture.getFactory().entries.get().length,
			sealed: fixture.service.getSealedGitHubToken(options.environmentId),
			removed: fixture.removed,
		}, { entries: 1, sealed: 'copilot-sealed.v1.new.payload', removed: [address] });
	});

	suite('connection telemetry', () => {
		const options: ICloudSandboxConnectOptions = { environmentId: 'env-1', name: 'Sandbox' };
		const sealedToken: CloudSandboxConnectResult = { kind: 'token', token: clientToken('copilot-sealed.v1.key.payload') };

		for (const taskCreationPath of [undefined, 'reservationClaimed', 'reservationFallback'] as const) {
			test(`a later independent dial does not reuse ${taskCreationPath ?? 'unknown'} provisioning provenance or start time`, () => runWithFakedTimers({}, async () => {
				const fixture = createService(store, [sealedToken]);
				fixture.service.connectThroughFactory = true;
				const provisioningStartedAt = Date.now();
				const reservationWaitMs = taskCreationPath === undefined ? undefined : 250;
				await timeout(1000);
				const connecting = fixture.service.connect({ ...options, connectionSource: 'created', provisioningStartedAt, taskCreationPath, reservationWaitMs }, CancellationToken.None);
				await fixture.started;
				await timeout(100);
				fixture.settle();
				await connecting;
				const factory = fixture.getFactory();
				const entry = factory.entries.get()[0];
				factory.getConnectionObserver?.(entry)('failed');
				await timeout(5000);
				const nextObserver = factory.getConnectionObserver?.(entry);
				await timeout(200);
				nextObserver?.('connected');
				fixture.service.dispose();
				assert.deepStrictEqual(fixture.events.filter(event => event.eventName === 'cloudSandboxConnectionOutcome').map(event => event.data), [
					{
						...connectionDetails, operation: 'connect', source: 'created', outcome: 'success', stage: 'connection',
						environmentOperation: 'provision', provisioningMs: 1000, readinessMs: 1100,
						taskCreationPath: taskCreationPath ?? 'unknown', reservationWaitMs,
						durationMs: 100, connectionMs: 100, credentialOperations: 1,
					},
					{
						...connectionDetails, operation: 'connect', outcome: 'success', stage: 'connection',
						readinessMs: 200, durationMs: 200, connectionMs: 200,
					},
				]);
			}));
		}

		test('separates a blocking credential response from connection setup without requiring a waking response', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [async () => {
				await timeout(2000);
				return sealedToken;
			}]);
			fixture.service.connectThroughFactory = true;
			const connecting = fixture.service.connect(options, CancellationToken.None);
			await fixture.started;
			await timeout(5000);
			fixture.settle();
			await connecting;
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [{
				eventName: 'cloudSandboxConnectionOutcome', data: {
					...connectionDetails, operation: 'connect', outcome: 'success', stage: 'connection', durationMs: 7000,
					readinessMs: 7000,
					preparationMs: 2000, connectionMs: 5000, credentialOperations: 1, credentialsMs: 2000,
				},
			}]);
		}));

		test('includes waking and credential waiting through AHP readiness, and excludes ready reuse', () => runWithFakedTimers({}, async () => {
			const started = Date.now();
			const fixture = createService(store, [
				async () => {
					await timeout(1000);
					return { kind: 'waking', waking: { retryAfterSeconds: 2 } };
				},
				{ kind: 'token', token: clientToken(undefined) },
				async () => {
					await timeout(1000);
					return sealedToken;
				},
			]);
			fixture.service.connectThroughFactory = true;
			const connecting = fixture.service.connect(options, CancellationToken.None);
			await fixture.started;
			await timeout(5000);
			fixture.settle();
			await connecting;
			await fixture.service.connect(options, CancellationToken.None);
			const durationMs = Date.now() - started;
			fixture.service.dispose();
			assert.deepStrictEqual({ calls: fixture.requestCalls(), events: fixture.events, withinExpectedWindow: durationMs >= 9_000 && durationMs < 9_400 }, {
				calls: 3,
				events: [{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'success', stage: 'connection', durationMs, readinessMs: durationMs, preparationMs: durationMs - 5000, connectionMs: 5000, credentialOperations: 3, wakingResponses: 1, credentialsMs: durationMs - 5000 } }],
				withinExpectedWindow: true,
			});
		}));

		test('overlapping callers and duplicate completion do not multiply a physical connect', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [sealedToken]);
			fixture.service.connectThroughFactory = true;
			const first = fixture.service.connect(options, CancellationToken.None);
			const second = fixture.service.connect(options, CancellationToken.None);
			await fixture.started;
			await timeout(3000);
			fixture.settle();
			await Promise.all([first, second]);
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'success', stage: 'connection', durationMs: 3000, readinessMs: 3000, connectionMs: 3000, credentialOperations: 2 } },
			]);
		}));

		test('a failed credential request joining recovery does not discard the ongoing outage or healthy exposure', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [sealedToken, new Error('mint failed')]);
			fixture.service.connectThroughFactory = true;
			const connecting = fixture.service.connect(options, CancellationToken.None);
			await fixture.started;
			fixture.settle();
			await connecting;
			await timeout(1000);
			fixture.setState('reconnecting');
			await timeout(1000);
			await assert.rejects(fixture.service.connect(options, CancellationToken.None));
			await timeout(2000);
			fixture.setState('connected');
			await timeout(1000);
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'success', stage: 'connection', durationMs: 0, credentialOperations: 1 } },
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'recover', environmentOperation: 'recover', outcome: 'success', stage: 'credentials', durationMs: 3000, readinessMs: 3000, preparationMs: 2000, connectionMs: 1000, credentialOperations: 1, firstFailurePhase: 'credentials', firstFailureCategory: 'unknown', credentialFailures: 1 } },
				{ eventName: 'cloudSandboxConnectionHealth', data: { environmentKind: 'cloud', connectedMs: 2000, unexpectedDisconnects: 1, receivedFrames: 0 } },
			]);
		}));

		test('a failed redial joining recovery is a failure, not a cleanup cancellation', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [sealedToken]);
			fixture.service.connectThroughFactory = true;
			const connecting = fixture.service.connect(options, CancellationToken.None);
			await fixture.started;
			fixture.settle();
			await connecting;
			await timeout(1000);
			fixture.setState('reconnecting');
			await timeout(1000);
			const redial = assert.rejects(fixture.service.connect(options, CancellationToken.None));
			await timeout(1000);
			fixture.settle(new Error('dial failed'));
			await redial;
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'success', stage: 'connection', durationMs: 0, credentialOperations: 1 } },
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'recover', environmentOperation: 'recover', outcome: 'failure', stage: 'connection', durationMs: 2000, readinessMs: 2000, connectionMs: 2000, credentialOperations: 1 } },
				{ eventName: 'cloudSandboxConnectionHealth', data: { environmentKind: 'cloud', connectedMs: 1000, unexpectedDisconnects: 1, receivedFrames: 0 } },
			]);
		}));

		test('reports a mint failure before any protocol client is created', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [async () => {
				await timeout(1700);
				throw new Error('private request details must not escape');
			}]);
			await assert.rejects(fixture.service.connect(options, CancellationToken.None));
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'failure', stage: 'credentials', durationMs: 1700, readinessMs: 1700, preparationMs: 1700, credentialOperations: 1, credentialsMs: 1700, firstFailurePhase: 'credentials', firstFailureCategory: 'unknown', credentialFailures: 1 } },
			]);
		}));

		test('reports an authentication failure before cleanup can relabel it as cancellation', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [sealedToken]);
			fixture.service.connectThroughFactory = true;
			const connecting = assert.rejects(fixture.service.connect(options, CancellationToken.None), InitialAuthenticationError);
			await fixture.started;
			await timeout(2400);
			fixture.settle(new InitialAuthenticationError(new Error('private token details')));
			await connecting;
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'failure', stage: 'connection', durationMs: 2400, readinessMs: 2400, connectionMs: 2400, credentialOperations: 1 } },
			]);
		}));

		test('cancellation while waiting for credentials wins over a late token', () => runWithFakedTimers({}, async () => {
			const minted = new DeferredPromise<CloudSandboxConnectResult>();
			const fixture = createService(store, [() => minted.p]);
			fixture.service.connectThroughFactory = true;
			const cts = store.add(new CancellationTokenSource());
			const connecting = assert.rejects(fixture.service.connect(options, cts.token), isCancellationError);
			await timeout(1100);
			cts.cancel();
			await timeout(900);
			minted.complete(sealedToken);
			await connecting;
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'cancelled', stage: 'credentials', durationMs: 1100, readinessMs: 1100, preparationMs: 1100, credentialOperations: 1, credentialsMs: 1100 } },
			]);
		}));

		test('cancellation of a pending handshake ignores late readiness callbacks', () => runWithFakedTimers({}, async () => {
			const fixture = createService(store, [sealedToken]);
			fixture.service.connectThroughFactory = true;
			const cts = store.add(new CancellationTokenSource());
			const connecting = assert.rejects(fixture.service.connect(options, cts.token), isCancellationError);
			await fixture.started;
			await timeout(1200);
			cts.cancel();
			fixture.settle();
			await connecting;
			fixture.service.dispose();
			assert.deepStrictEqual(fixture.events, [
				{ eventName: 'cloudSandboxConnectionOutcome', data: { ...connectionDetails, operation: 'connect', outcome: 'cancelled', stage: 'connection', durationMs: 1200, readinessMs: 1200, connectionMs: 1200, credentialOperations: 1 } },
			]);
		}));
	});

	test('bounds credential refreshes without allocating additional clients', async () => {
		const { service, requests } = createService(store, [
			{ kind: 'token', token: clientToken(undefined) },
		]);

		await service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);

		assert.deepStrictEqual({
			requests: requests.map(({ method, clientId }) => ({ method, clientId })),
			sealed: service.sealedTokenAtEstablish,
		}, {
			requests: [
				{ method: 'connect', clientId: undefined },
				...Array.from({ length: MAX_SEALED_TOKEN_RETRIES }, () => ({ method: 'reconnect', clientId: 'client-1' })),
			],
			sealed: undefined,
		});
	});

	test('does not re-mint when the first credentials already carry a sealed token', async () => {
		const { service, requests } = createService(store, [
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload') },
		]);

		await service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);

		assert.deepStrictEqual(requests.map(({ method }) => method), ['connect']);
	});

	test('keeps re-minting when the value is present but not a sealed envelope', async () => {
		// A plaintext bearer is refused when forwarding, so accepting it here would skip re-minting.
		const { service, requestCalls } = createService(store, [
			{ kind: 'token', token: clientToken('ghu_plaintext') },
			{ kind: 'token', token: clientToken('copilot-sealed.v1.key.payload') },
		]);

		await service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);

		assert.deepStrictEqual({ calls: requestCalls(), sealed: service.sealedTokenAtEstablish }, {
			calls: 2,
			sealed: 'copilot-sealed.v1.key.payload',
		});
	});

	test('connects with the initial credentials when a re-mint fails', async () => {
		// A transient failure while chasing the seal must not discard credentials that work.
		const { service } = createService(store, [
			{ kind: 'token', token: clientToken(undefined) },
			new Error('network blip'),
		]);

		const address = await service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);

		assert.deepStrictEqual({ address, sealed: service.sealedTokenAtEstablish }, {
			address: cloudSandboxAddress('env-1'),
			sealed: undefined,
		});
	});

	test('retains the credential retry limit and delay when the environment keeps reporting waking', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = Date.now();
		const { service, requestCalls } = createService(store, [
			{ kind: 'token', token: clientToken(undefined) },
			{ kind: 'waking', waking: { retryAfterSeconds: 1 } },
		]);

		await service.connect({ environmentId: 'env-1', name: 'Sandbox' }, CancellationToken.None);
		const elapsed = Date.now() - started;
		service.dispose();

		assert.deepStrictEqual({
			calls: requestCalls(), sealed: service.sealedTokenAtEstablish, preservedDelay: elapsed >= 55_000 && elapsed < 66_000,
		}, {
			calls: MAX_SEALED_TOKEN_RETRIES + 1,
			sealed: undefined,
			preservedDelay: true,
		});
	}));
});
