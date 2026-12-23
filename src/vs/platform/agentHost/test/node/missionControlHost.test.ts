/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { hostname } from 'os';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService, type ITelemetryData } from '../../../telemetry/common/telemetry.js';
import { AgentHostClientFileSystemProvider } from '../../common/agentHostClientFileSystemProvider.js';
import { AgentHostLaunchKind } from '../../common/agentHostTelemetry.js';
import { IAgentService } from '../../common/agentService.js';
import { IAgent, IAgentChatSessionEvent } from '../../common/agent.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { ActionType, type ActionEnvelope } from '../../common/state/sessionActions.js';
import { chatTurnStarted } from '../common/chatActionBuilders.js';
import { buildDefaultChatUri, ROOT_STATE_URI, SessionStatus, withSessionExternal, type ISessionWithDefaultChat, type SessionSummary } from '../../common/state/sessionState.js';
import { IAgentHostGitHubEndpointService } from '../../node/agentHostGitHubEndpointService.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { IAgentHostProxyResolver } from '../../node/agentHostProxyResolver.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { MissionControlEnvironment, type IMissionControlEnvironmentHost, type IMissionControlRelayDiagnostic } from '../../node/missionControl/missionControlEnvironment.js';
import { formatMissionControlEnvironmentName, getMissionControlEnvironmentName, MissionControlHost, type MissionControlOperationClassification, type MissionControlPublishSummaryClassification } from '../../node/missionControl/missionControlHost.js';
import { MissionControlProtocolServer } from '../../node/missionControl/missionControlProtocolServer.js';
import { MissionControlProjects } from '../../node/missionControl/missionControlProjects.js';
import { missionControlSessionConfigAdapter } from '../../node/missionControl/missionControlSessionConfig.js';
import { toMissionControlSessionList } from '../../node/missionControl/missionControlSessionList.js';
import { MissionControlSdkEventSource } from '../../node/missionControl/missionControlSdkEventSource.js';
import { MissionControlSessionMirror, type MissionControlMirrorEvent } from '../../node/missionControl/missionControlSessionMirror.js';
import { URI } from '../../../../base/common/uri.js';
import { AhpErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { ProtocolServerHandler, type IProtocolServerConfig } from '../../node/protocolServerHandler.js';
import { AhpJsonlLogger, AhpJsonlLogRetention } from '../../common/ahpJsonlLogger.js';
import { IFileService } from '../../../files/common/files.js';
import { MISSION_CONTROL_AHP_LOG_ID, MissionControlUseLocalCredentialsConfigKey } from '../../common/missionControlEnvironment.js';
import { evaluateRemoteControlPolicy, GITHUB_ENVIRONMENTS_POLICY_KEY, readGitHubEnvironmentsHostPolicy, tenantSlugFromGheComHost } from '../../common/missionControlRemoteControlPolicy.js';
import { ICopilotApiService } from '../../node/shared/copilotApiService.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import { AgentHostAuthenticationService, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostAhpJsonlLoggingEnabledConfigKey, type ISchema, type SchemaDefinition, type SchemaValue } from '../../common/agentHostSchema.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { MissionControlSessionPublisher } from '../../node/missionControl/missionControlSessionPublisher.js';
import { AgentHostAuthenticationScope } from '../../node/agentHostAuthenticationScope.js';
import { captureCredentialSource } from '../../common/agentHostCredentials.js';
import { AgentHostCompletions, CompletionTriggerCharacter, IAgentHostCompletions } from '../../node/agentHostCompletions.js';
import { CompletionItemKind } from '../../common/state/protocol/commands.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

suite('Mission Control host integration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const [quality, nameShort, expected] of [
		['stable', 'Visual Studio Code', 'VS Code'],
		['insider', 'Visual Studio Code - Insiders', 'VS Code Insiders'],
		[undefined, 'Code - OSS', 'VS Code OSS'],
		[undefined, 'Code - OSS Dev', 'VS Code OSS'],
		['exploration', 'Code - Exploration', 'Code - Exploration'],
	] as const) {
		test(`uses a machine-first name with the ${nameShort} application in parentheses`, () => {
			const product = new class extends mock<IProductService>() {
				override readonly quality = quality;
				override readonly nameShort = nameShort;
			}();
			const machineNames = ['Robs-MacBook-Pro.local', 'Robs-MacBook-Pro.LOCAL', 'WORKSTATION-01', 'workstation.example.com', 'local-server', 'machine.local.example.com'];
			assert.deepStrictEqual(machineNames.map(name => getMissionControlEnvironmentName(product, name)), [
				`Robs-MacBook-Pro (${expected})`,
				`Robs-MacBook-Pro (${expected})`,
				`WORKSTATION-01 (${expected})`,
				`workstation.example.com (${expected})`,
				`local-server (${expected})`,
				`machine.local.example.com (${expected})`,
			]);
		});
	}

	test('defaults to the owning machine hostname', () => {
		const product = new class extends mock<IProductService>() {
			override readonly quality = 'insider';
		}();
		assert.strictEqual(getMissionControlEnvironmentName(product), `${hostname().replace(/\.local$/i, '')} (VS Code Insiders)`);
	});

	test('keeps a client-supplied name as given', () => {
		const product = new class extends mock<IProductService>() {
			override readonly quality = 'insider';
		}();
		assert.strictEqual(formatMissionControlEnvironmentName(product, 'build.local'), 'build.local (VS Code Insiders)');
	});

	function createHost(instantiation = store.add(new TestInstantiationService()), stateManager?: AgentHostStateManager, providers?: IAgentHostProviderService, agentService?: IAgentService, quality: IProductService['quality'] = 'stable', sessionDataService?: ISessionDataService, copilotApiService?: ICopilotApiService) {
		const counts = { requests: 0, handlers: 0 };
		const events: { eventName: string; data: ITelemetryData | undefined }[] = [];
		const rootConfigChanged = store.add(new Emitter<void>());
		const rootValues: Record<string, unknown> = {};
		instantiation.stub(IAgentConfigurationService, new class extends mock<IAgentConfigurationService>() {
			override readonly onDidRootConfigChange = rootConfigChanged.event;
			override publishRootTransientValues(patch: Readonly<Record<string, unknown>>): void {
				Object.assign(rootValues, patch);
				rootConfigChanged.fire();
			}
			override getRootValue<D extends SchemaDefinition, K extends keyof D & string>(
				schema: ISchema<D>, key: K,
			): SchemaValue<D[K]> | undefined {
				const value = rootValues[key];
				if (value === undefined) {
					return undefined;
				}
				schema.assertValid(key, value);
				return value;
			}
		}());
		instantiation.stub(INativeEnvironmentService, new class extends mock<INativeEnvironmentService>() {
			override readonly isBuilt = true;
			override readonly userDataPath = '/unused-mission-control-test-profile';
			override readonly logsHome = URI.file('/mission-control-test-logs');
		}());
		instantiation.stub(IProductService, new class extends mock<IProductService>() {
			override readonly quality = quality;
			override readonly nameShort = 'Visual Studio Code';
		}());
		instantiation.stub(IAgentHostProxyResolver, new class extends mock<IAgentHostProxyResolver>() {
			override async fetch(): Promise<never> {
				counts.requests++;
				throw new Error('Registration must not start before opt-in');
			}
		}());
		instantiation.stub(IAgentHostGitHubEndpointService, new class extends mock<IAgentHostGitHubEndpointService>() {
			override readonly onDidChange = Event.None;
			override getApiBaseUri(): string { return 'https://api.github.com'; }
			override getCopilotResource() { return { resource: 'https://api.github.com', scopes_supported: ['read:user'] }; }
			override getRepoResource() { return { resource: 'https://api.github.com/repos', scopes_supported: ['repo'] }; }
		}());
		instantiation.stub(IAgentService, agentService ?? new class extends mock<IAgentService>() { }());
		instantiation.stub(IAgentHostStateManager, stateManager ?? new class extends mock<AgentHostStateManager>() { }());
		instantiation.stub(IAgentHostChatOwnershipService, stateManager ? createTestChatOwnershipService(stateManager) : new class extends mock<IAgentHostChatOwnershipService>() { }());
		instantiation.stub(IAgentHostGitService, new TestAgentHostGitService());
		instantiation.stub(ISessionDataService, sessionDataService ?? new class extends mock<ISessionDataService>() { }());
		instantiation.stub(IAgentHostProviderService, providers ?? new class extends mock<IAgentHostProviderService>() { }());
		instantiation.stubInstance(MissionControlProjects, new class extends mock<MissionControlProjects>() {
			override get roots() { return []; }
			override dispose(): void { }
		}());
		instantiation.stub(ILogService, new NullLogService());
		const completions = store.add(instantiation.createInstance(AgentHostCompletions));
		instantiation.stub(IAgentHostCompletions, completions);
		const credentialValidations: string[] = [];
		const authentication = store.add(new AgentHostAuthenticationService(new NullLogService(), async (_url, init) => {
			credentialValidations.push(new Headers(init?.headers).get('Authorization') ?? '');
			return Response.json({ id: 123, type: 'User' });
		}, {
			isEnabled: () => rootValues[MissionControlUseLocalCredentialsConfigKey] === true,
			getResources: () => [{ resource: 'https://api.github.com', scopes_supported: ['read:user'] }, { resource: 'https://api.github.com/repos', scopes_supported: ['repo'] }],
			onDidChange: rootConfigChanged.event,
		}));
		instantiation.stub(IAgentHostAuthenticationService, authentication);
		instantiation.stub(IFileService, new class extends mock<IFileService>() { }());
		instantiation.stub(ICopilotApiService, copilotApiService ?? new class extends mock<ICopilotApiService>() { }());
		instantiation.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(eventName: string, data?: ITelemetryData): void {
				events.push({ eventName, data });
			}
		}());
		const host = store.add(instantiation.createInstance(MissionControlHost, {
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			publishTelemetryClock: StopWatch.create(false),
			clientFileSystemProvider: store.add(instantiation.createInstance(AgentHostClientFileSystemProvider)),
			trackProtocolHandler: handler => {
				counts.handlers++;
				return toDisposable(() => handler.dispose());
			},
		}));
		return { host, counts, events, rootValues, rootConfigChanged, authentication, credentialValidations, completions };
	}

	suite('bounded publish telemetry', () => {
		function fixture(connected = true) {
			const instantiation = store.add(new TestInstantiationService());
			const creations = sinon.spy(instantiation, 'createInstance');
			store.add(toDisposable(() => creations.restore()));
			const { host, events } = createHost(instantiation);
			const options = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
			const setServiceConnected = (connected: boolean) => options.onPublishDiagnostic!({
				operationId: '', phase: 'relayConnection', timestamp: Date.now(), outcome: 'info', connected,
			});
			setServiceConnected(connected);
			const publish = (bytes = 100, frameCount = 1, durationMs = 10, queueWaitMs = 2, ackLatencyMs = 8) => options.onPublishDiagnostic!({
				operationId: 'private-client-id', phase: 'relayPublish', timestamp: Date.now(), outcome: 'succeeded', durationMs,
				detail: 'private paths and credentials',
				measurements: { bytes, frameCount, chunked: frameCount > 1, queueWaitMs, ackLatencyMs, maxAckLatencyMs: ackLatencyMs, peakInFlight: frameCount },
			});
			const error = (failure: 'ackTimeout' | 'publishRejected' | 'socketFailure' | 'queueLimit' | 'mirrorBackpressure' = 'ackTimeout') => options.onPublishDiagnostic!({
				operationId: 'private-client-id', phase: 'relayPublish', timestamp: Date.now(), outcome: 'failed', failure,
				detail: 'private failure', error: { name: 'private error', message: 'private-token' },
			});
			const summaries = () => events.filter(event => event.eventName === 'agentHost.missionControlPublishSummary');
			return { host, options, publish, error, summaries, setServiceConnected };
		}

		test('counts background-only mirroring and backpressure while connected to the service without any clients', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			for (let index = 0; index < 1_000; index++) {
				f.publish();
				f.error('mirrorBackpressure');
				f.options.onPublishDiagnostic!({ operationId: '', phase: 'relayQueue', timestamp: Date.now(), outcome: 'info', measurements: { frames: 40, bytes: 50_000 } });
			}
			clock.tick(10 * 60_000);
			assert.deepStrictEqual(f.summaries().map(event => ({
				publishCount: event.data!.publishCount, peakOutstandingFrames: event.data!.peakOutstandingFrames,
				mirrorBackpressureCount: event.data!.mirrorBackpressureCount,
			})), [{ publishCount: 1_000, peakOutstandingFrames: 40, mirrorBackpressureCount: 1_000 }]);
		});

		test('ignores healthy traffic and backpressure without a service connection', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture(false);
			for (let index = 0; index < 1_000; index++) {
				f.publish();
				f.error('mirrorBackpressure');
				f.options.onPublishDiagnostic!({ operationId: '', phase: 'relayQueue', timestamp: Date.now(), outcome: 'info', measurements: { frames: 40, bytes: 50_000 } });
			}
			clock.tick(10 * 60_000);
			const offline = f.summaries().length;
			f.setServiceConnected(true);
			f.publish();
			clock.tick(5 * 60_000);
			assert.deepStrictEqual({
				offline, summaries: f.summaries().map(event => ({
					publishCount: event.data!.publishCount, peakOutstandingFrames: event.data!.peakOutstandingFrames,
					mirrorBackpressureCount: event.data!.mirrorBackpressureCount,
				})),
			}, { offline: 0, summaries: [{ publishCount: 1, peakOutstandingFrames: 0, mirrorBackpressureCount: 0 }] });
		});

		test('drops healthy-only statistics on service disconnection and retains the budget across service reconnects', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			f.publish();
			f.publish();
			f.publish();
			clock.tick(5 * 60_000);
			f.publish();
			f.setServiceConnected(false);
			f.options.onDiagnostic!({ operationId: '', phase: 'relayDisconnected', timestamp: Date.now(), outcome: 'info' });
			clock.tick(5 * 60_000);
			const afterLastDisconnect = f.summaries().length;
			f.setServiceConnected(true);
			f.publish();
			f.error();
			f.setServiceConnected(false);
			f.setServiceConnected(true);
			f.publish();
			f.error();
			const beforeNextBudget = f.summaries().length;
			clock.tick(5 * 60_000);
			f.setServiceConnected(false);
			assert.deepStrictEqual({
				afterLastDisconnect, beforeNextBudget,
				publishCounts: f.summaries().map(event => event.data!.publishCount),
			}, { afterLastDisconnect: 1, beforeNextBudget: 2, publishCounts: [3, 1, 1] });
		});

		test('reports failures without a service connection but shares the budget with later connected traffic', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture(false);
			f.error();
			f.publish();
			f.error('publishRejected');
			clock.tick(60_000);
			f.setServiceConnected(true);
			f.publish();
			f.setServiceConnected(false);
			f.publish();
			clock.tick(4 * 60_000);
			assert.deepStrictEqual(f.summaries().map(event => ({
				publishCount: event.data!.publishCount, timeouts: event.data!.ackTimeoutCount, rejections: event.data!.publishRejectedCount,
			})), [
				{ publishCount: 0, timeouts: 1, rejections: 0 },
				{ publishCount: 1, timeouts: 0, rejections: 1 },
			]);
		});

		test('aggregates heavy traffic once per period and emits nothing when idle', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			clock.tick(10 * 60_000);
			const idleCount = f.summaries().length;
			for (let index = 0; index < 10_000; index++) {
				f.publish();
			}
			clock.tick(5 * 60_000 - 1);
			const beforePeriod = f.summaries().length;
			clock.tick(1);
			const first = f.summaries()[0].data!;
			clock.tick(10 * 60_000);
			assert.deepStrictEqual({
				idleCount, beforePeriod, count: f.summaries().length,
				publishCount: first.publishCount, bytes: first.bytes, windowDurationMs: first.windowDurationMs,
			}, { idleCount: 0, beforePeriod: 0, count: 1, publishCount: 10_000, bytes: 1_000_000, windowDurationMs: 5 * 60_000 });
		});

		test('shares the five-minute budget across errors, traffic and reconnects', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			f.error();
			for (let index = 0; index < 1_000; index++) {
				f.error('publishRejected');
				f.publish();
				f.options.onDiagnostic!({ operationId: '', phase: 'relayDisconnected', timestamp: Date.now(), outcome: 'info' });
				f.options.onError(new Error('private reconnect error'));
			}
			const beforePeriod = f.summaries().length;
			clock.tick(5 * 60_000 - 1);
			const beforeDeadline = f.summaries().length;
			clock.tick(1);
			const second = f.summaries()[1].data!;
			f.error('socketFailure');
			f.host.dispose();
			clock.tick(10 * 60_000);
			assert.deepStrictEqual({
				beforePeriod, beforeDeadline, count: f.summaries().length,
				firstError: f.summaries()[0].data!.ackTimeoutCount,
				publishCount: second.publishCount, rejectedCount: second.publishRejectedCount,
			}, { beforePeriod: 1, beforeDeadline: 1, count: 2, firstError: 1, publishCount: 1_000, rejectedCount: 1_000 });
		});

		test('summarizes typed measurements and bounded failures without exporting diagnostic identity or content', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			f.options.onPublishDiagnostic!({ operationId: 'private-id', phase: 'relayQueue', timestamp: Date.now(), outcome: 'info', measurements: { frames: 40, bytes: 50_000 } });
			f.publish(100, 1, 10, 2, 8);
			f.publish(300, 3, 30, 6, 24);
			f.error('mirrorBackpressure');
			clock.tick(100);
			f.error('queueLimit');
			type ClassifiedSample<T> = { [K in Exclude<keyof T, 'owner' | 'comment'>]: T[K] extends { isMeasurement: true } ? number | undefined : string };
			const expected: ClassifiedSample<MissionControlPublishSummaryClassification> = {
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess, windowDurationMs: 100,
				publishCount: 2, chunkedPublishCount: 1, frameCount: 4, bytes: 400,
				meanQueueWaitMs: 4, maxQueueWaitMs: 6, meanAckLatencyMs: 8, maxAckLatencyMs: 24,
				meanPublishDurationMs: 20, maxPublishDurationMs: 30,
				peakInFlight: 3, peakOutstandingFrames: 40, peakOutstandingBytes: 50_000,
				ackTimeoutCount: 0, publishRejectedCount: 0, socketFailureCount: 0, queueLimitCount: 1, mirrorBackpressureCount: 1,
			};
			assert.deepStrictEqual(f.summaries(), [{ eventName: 'agentHost.missionControlPublishSummary', data: expected }]);
		});

		test('counts every failure kind but leaves unavailable timing averages absent', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			f.error('ackTimeout');
			f.error('publishRejected');
			f.error('socketFailure');
			f.error('queueLimit');
			f.error('mirrorBackpressure');
			clock.tick(5 * 60_000);
			const second = f.summaries()[1].data!;
			assert.deepStrictEqual({
				count: f.summaries().length, firstTimeouts: f.summaries()[0].data!.ackTimeoutCount,
				rejections: second.publishRejectedCount, sockets: second.socketFailureCount, limits: second.queueLimitCount, backpressure: second.mirrorBackpressureCount,
				meanQueueWaitMs: second.meanQueueWaitMs, meanAckLatencyMs: second.meanAckLatencyMs, meanPublishDurationMs: second.meanPublishDurationMs,
			}, {
				count: 2, firstTimeouts: 1, rejections: 1, sockets: 1, limits: 1, backpressure: 1,
				meanQueueWaitMs: undefined, meanAckLatencyMs: undefined, meanPublishDurationMs: undefined,
			});
		});

		test('emits at most twelve summaries in an hour of continuous error and reconnect storms', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			for (let minute = 0; minute < 60; minute++) {
				for (let index = 0; index < 100; index++) {
					f.error();
					f.publish();
					f.options.onDiagnostic!({ operationId: '', phase: 'relayDisconnected', timestamp: Date.now(), outcome: 'info' });
				}
				clock.tick(minute === 59 ? 59_999 : 60_000);
			}
			f.host.dispose();
			assert.strictEqual(f.summaries().length, 12);
		});

		test('flushes on disposal when the shared budget permits and cancels the idle timer', () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = fixture();
			f.publish();
			clock.tick(100);
			f.host.dispose();
			f.publish();
			clock.tick(10 * 60_000);
			assert.deepStrictEqual(f.summaries().map(event => ({
				publishCount: event.data!.publishCount, windowDurationMs: event.data!.windowDurationMs,
			})), [{ publishCount: 1, windowDurationMs: 100 }]);
		});
	});

	test('registration counts registry identities without requesting session metadata', async () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		let countReads = 0;
		const agentService = new class extends mock<IAgentService>() {
			override async getSessionCount(): Promise<number> {
				countReads++;
				return 42;
			}
			override async listSessions(): Promise<never> {
				throw new Error('Mission Control must not load provider metadata to count sessions');
			}
		}();
		createHost(instantiation, undefined, undefined, agentService);
		const creation = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment);
		assert.ok(creation);
		const options = creation.args[1] as IMissionControlEnvironmentHost;
		assert.deepStrictEqual({ count: await options.getSessionCount?.(), countReads }, { count: 42, countReads: 1 });
	});

	function createMirror(git?: IAgentHostGitService, repositoryMetadataEnabled = true) {
		const instantiation = store.add(new TestInstantiationService());
		const state = store.add(new AgentHostStateManager(store.add(new NullLogService())));
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		const providers = new class extends mock<IAgentHostProviderService>() {
			override readonly onDidRegisterProvider = Event.None;
			override getProviders() { return []; }
			override getProviderForSession() { return undefined; }
		}();
		const { host } = createHost(instantiation, state, providers);
		if (git) {
			instantiation.stub(IAgentHostGitService, git);
		}
		const enabled = sinon.stub(host.environment, 'isEnabled').get(() => true);
		store.add(toDisposable(() => enabled.restore()));
		const metadataEnabled = sinon.stub(host.environment, 'isRepositoryMetadataEnabled').get(() => repositoryMetadataEnabled);
		store.add(toDisposable(() => metadataEnabled.restore()));
		const creation = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment);
		assert.ok(creation);
		const options = creation.args[1] as IMissionControlEnvironmentHost;
		const { mirror, source } = options.createMirror!('env');
		const publisher = creations.getCalls().find(call => call.args[0] === MissionControlSessionPublisher)!.returnValue as MissionControlSessionPublisher;
		store.add(mirror);
		store.add(source);
		const events: MissionControlMirrorEvent[] = [];
		store.add(mirror.attach(event => { events.push(event); }));
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		store.add(toDisposable(() => clock.restore()));
		return { host, state, mirror, publisher, events, clock };
	}

	test('publishes canonical repository metadata on the first host frame without changing the local project', async () => {
		const folder = URI.file('/checkout');
		const git = new class extends TestAgentHostGitService {
			override async getRepositoryRoot() { return folder; }
			override async getFetchRemotes() { return [{ name: 'origin', url: 'git@github.com:microsoft/vscode.git' }]; }
		}();
		const f = createMirror(git);
		const session = 'ahp-session:/repository';
		const project = { uri: folder.toString(), displayName: 'checkout' };
		f.state.restoreSession({
			resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilotcli', title: 'Repository',
			status: SessionStatus.Idle, createdAt: '2026-10-15T00:00:00Z', modifiedAt: '2026-10-15T00:00:00Z',
			project, workingDirectories: [folder.toString()],
		}, [], creationTimeChatStorageResource);
		f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
		await f.publisher.registerSession(session);
		f.clock.runAll();
		assert.deepStrictEqual({
			projects: f.events.flatMap(event => event.event === 'sessionEvents' ? [event.data.project] : []),
			localProject: f.state.getSessionSummary(session)?.project,
		}, {
			projects: [{ uri: 'https://github.com/microsoft/vscode', display_name: 'microsoft/vscode' }],
			localProject: project,
		});
	});

	test('omits repository metadata on host frames when disabled without changing the local project', async () => {
		const f = createMirror(undefined, false);
		const session = 'ahp-session:/without-repository';
		const project = { uri: URI.file('/checkout').toString(), displayName: 'checkout' };
		f.state.restoreSession({
			resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilotcli', title: 'Repository',
			status: SessionStatus.Idle, createdAt: '2026-10-15T00:00:00Z', modifiedAt: '2026-10-15T00:00:00Z',
			project, workingDirectories: [project.uri],
		}, [], creationTimeChatStorageResource);
		f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
		await f.publisher.registerSession(session);
		f.clock.runAll();
		assert.deepStrictEqual({
			projects: f.events.flatMap(event => event.event === 'sessionEvents' ? [event.data.project] : []),
			localProject: f.state.getSessionSummary(session)?.project,
		}, { projects: [undefined], localProject: project });
	});

	for (const session of ['ahp-session:/draft', 'copilotcli:/draft']) {
		const summary = { resource: session, provider: 'copilotcli', title: '', status: SessionStatus.Idle, createdAt: '2026-10-07T18:00:00Z', modifiedAt: '2026-10-07T18:00:00Z', defaultChat: buildDefaultChatUri(session) };

		test(`does not mirror an abandoned provisional draft (${session})`, () => {
			const f = createMirror();
			f.state.createSession(summary, { emitNotification: false });
			f.state.dispatchServerAction(session, { type: ActionType.SessionConfigChanged, config: { model: 'test-model' } });
			f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Draft title' });
			f.state.dispatchServerAction(session, { type: ActionType.SessionIsReadChanged, isRead: true });
			f.state.deleteSession(session);
			f.clock.runAll();
			assert.deepStrictEqual({ events: f.events, sessions: f.mirror.statistics.sessions }, { events: [], sessions: 0 });
		});

		test(`mirrors the first user message and subsequent actions after a provisional draft becomes active (${session})`, async () => {
			const f = createMirror();
			f.state.createSession(summary, { emitNotification: false });
			f.state.dispatchServerAction(session, { type: ActionType.SessionConfigChanged, config: { model: 'test-model' } });
			const envelopes: ActionEnvelope[] = [];
			store.add(f.state.onDidEmitEnvelope(envelope => {
				if (envelope.channel !== ROOT_STATE_URI) {
					envelopes.push(envelope);
				}
			}));
			f.state.dispatchServerAction(buildDefaultChatUri(session), chatTurnStarted('first-turn', 'First user message', summary.createdAt));
			f.state.dispatchServerAction(session, { type: ActionType.SessionReady });
			f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Real conversation' });
			await f.publisher.registerSession(session);
			f.clock.runAll();
			assert.deepStrictEqual({
				envelopes: f.events.flatMap(event => event.event === 'sessionEvents' && event.data.ns === 'ahp' && event.data.payload.kind === 'message' ? [event.data.payload.data] : []),
				lifecycle: f.events.flatMap(event => event.event === 'sessionLifecycle' ? [event.data.kind] : []),
				failure: f.mirror.getSessionStatus(session).failure,
			}, { envelopes: JSON.parse(JSON.stringify(envelopes)), lifecycle: ['started'], failure: undefined });
		});
	}

	test('continues mirroring restored sessions even when their history is empty', async () => {
		const f = createMirror();
		const session = 'ahp-session:/restored';
		f.state.restoreSession({ resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilotcli', title: 'Restored', status: SessionStatus.Idle, createdAt: '2026-10-07T18:00:00Z', modifiedAt: '2026-10-07T18:00:00Z' }, [], creationTimeChatStorageResource);
		f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
		await f.publisher.registerSession(session);
		f.clock.runAll();
		assert.deepStrictEqual(f.events.flatMap(event => event.event === 'sessionEvents' && event.data.ns === 'ahp' && event.data.payload.kind === 'message' ? [event.data.payload.data] : []),
			[{ channel: session, action: { type: ActionType.SessionTitleChanged, title: 'Renamed' }, serverSeq: f.state.serverSeq }]);
	});

	for (const evicted of [false, true]) {
		test(`archives an archived session's task once Mission Control ingests its publication, not before${evicted ? ', even after the session is evicted' : ''}`, async () => {
			const f = createMirror();
			const session = 'ahp-session:/archived';
			const api = 'cmc_internal/api/agents';
			// The task stays archived until Mission Control ingests the publication, which reactivates it.
			const task = { archived: true };
			const requests: string[] = [];
			const requestApi = sinon.stub(f.host.environment, 'requestApi').callsFake(async (method, path) => {
				requests.push(`${method} ${path}`);
				if (path.startsWith(`${api}/sessions?`)) {
					return { data: { sessions: [{ id: 's1', task_id: 't1', ahp_resource_uri: session }] } };
				}
				if (path.startsWith(`${api}/tasks/batch?`)) {
					return { data: { tasks: [{ id: 't1', archived_at: task.archived ? '2026-10-07T18:00:00Z' : null, session_count: 1 }] } };
				}
				task.archived = true;
				return { data: {} };
			});
			store.add(toDisposable(() => requestApi.restore()));
			f.state.restoreSession({ resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilotcli', title: 'Archived', status: SessionStatus.Idle | SessionStatus.IsArchived, createdAt: '2026-10-07T18:00:00Z', modifiedAt: '2026-10-07T18:00:00Z' }, [], creationTimeChatStorageResource);
			f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
			await f.publisher.registerSession(session);
			await f.clock.tickAsync(2_100);
			const beforeIngestion = [...requests];
			if (evicted) {
				f.state.removeSession(session);
			}
			task.archived = false;
			f.mirror.ingestAck({ watermarks: { [session]: { ahp: f.mirror.getSessionStatus(session).publishedSeq } } });
			await f.clock.tickAsync(2_100);
			assert.deepStrictEqual({ beforeIngestion, requests, archived: task.archived }, {
				beforeIngestion: [],
				requests: [`GET ${api}/sessions?environment_id=env&page_size=100`, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
				archived: true,
			});
		});
	}

	test('archives a locally archived session\'s task again once Mission Control ingests its archived publication, not on acknowledging earlier frames', async () => {
		const f = createMirror();
		const session = 'ahp-session:/archiving';
		const api = 'cmc_internal/api/agents';
		const task = { archived: false };
		const requests: string[] = [];
		const requestApi = sinon.stub(f.host.environment, 'requestApi').callsFake(async (method, path) => {
			requests.push(`${method} ${path}`);
			if (path.startsWith(`${api}/sessions?`)) {
				return { data: { sessions: [{ id: 's1', task_id: 't1', ahp_resource_uri: session }] } };
			}
			if (path.startsWith(`${api}/tasks/batch?`)) {
				return { data: { tasks: [{ id: 't1', archived_at: task.archived ? '2026-10-07T18:00:00Z' : null, session_count: 1 }] } };
			}
			task.archived = true;
			return { data: {} };
		});
		store.add(toDisposable(() => requestApi.restore()));
		f.state.restoreSession({ resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilotcli', title: 'Archiving', status: SessionStatus.Idle, createdAt: '2026-10-07T18:00:00Z', modifiedAt: '2026-10-07T18:00:00Z' }, [], creationTimeChatStorageResource);
		f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
		await f.publisher.registerSession(session);
		await f.clock.tickAsync(10);
		const beforeArchive = f.mirror.getSessionStatus(session).publishedSeq;
		f.state.dispatchServerAction(session, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		await f.clock.tickAsync(2_100);
		const archived = [...requests];
		// Mission Control acknowledges the frames published before the archive only after the local archive is synced.
		f.mirror.ingestAck({ watermarks: { [session]: { ahp: beforeArchive } } });
		await f.clock.tickAsync(2_100);
		const earlierAcknowledged = [...requests];
		// Ingesting the archived publication reactivates the task.
		task.archived = false;
		f.mirror.ingestAck({ watermarks: { [session]: { ahp: f.mirror.getSessionStatus(session).publishedSeq } } });
		await f.clock.tickAsync(2_100);
		const list = `GET ${api}/sessions?environment_id=env&page_size=100`;
		assert.deepStrictEqual({ archived, earlierAcknowledged, requests, taskArchived: task.archived }, {
			archived: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			earlierAcknowledged: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			requests: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			taskArchived: true,
		});
	});

	test('constructs in a built product without starting registration before opt-in', async () => {
		const { host, counts } = createHost();
		await host.environment.configure(undefined);
		assert.deepStrictEqual({
			constructed: host.environment instanceof MissionControlEnvironment,
			enabled: host.environment.isEnabled,
			environmentId: host.environment.environmentId,
			...counts,
		}, { constructed: true, enabled: false, environmentId: undefined, requests: 0, handlers: 0 });
	});

	for (const session of ['ahp-session:/external', 'copilotcli:/external']) {
		test(`does not mirror external session actions (${session})`, () => {
			const f = createMirror();
			const register = sinon.spy(f.publisher, 'registerSession');
			store.add(toDisposable(() => register.restore()));
			f.state.restoreSession({
				resource: session, defaultChat: buildDefaultChatUri(session), provider: 'copilotcli', title: 'External',
				status: SessionStatus.Idle, createdAt: '2026-10-07T18:00:00Z', modifiedAt: '2026-10-07T18:00:00Z',
				_meta: withSessionExternal(undefined, true),
			}, [], creationTimeChatStorageResource);
			f.state.dispatchServerAction(session, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
			f.state.dispatchServerAction(buildDefaultChatUri(session), chatTurnStarted('external-turn', 'External user message', '2026-10-07T18:00:00Z'));
			f.clock.runAll();
			assert.deepStrictEqual({
				events: f.events, sessions: f.mirror.statistics.sessions, registrations: register.callCount,
			}, { events: [], sessions: 0, registrations: 0 });
		});
	}

	for (const useLocalCredentials of [false, true]) {
		test(`uses ${useLocalCredentials ? 'local' : 'client'} credentials for both Copilot and repositories`, async () => {
			const instantiation = store.add(new TestInstantiationService());
			const creations = sinon.spy(instantiation, 'createInstance');
			store.add(toDisposable(() => creations.restore()));
			instantiation.stubInstance(ProtocolServerHandler, new class extends mock<ProtocolServerHandler>() {
				override dispose(): void { }
			}());
			const { authentication, credentialValidations } = createHost(instantiation);
			const resource = 'https://api.github.com';
			const repository = `${resource}/repos`;
			const mcp = 'https://mcp.example.test';
			const provider = new class extends mock<IAgent>() {
				override getProtectedResources() { return [{ resource }, { resource: repository }]; }
				override async authenticate() { return true; }
			}();
			await authentication.authenticate({ resource, token: 'desktop-token', scopes: ['read:user'] }, [provider]);
			await authentication.authenticate({ resource: repository, token: 'desktop-repository-token', scopes: ['repo'] }, [provider]);
			const environment = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
			assert.ok(environment.configureExecutionAuthentication);
			environment.configureExecutionAuthentication(useLocalCredentials);
			store.add(environment.attach(new class extends mock<MissionControlProtocolServer>() { }(), [], () => [], () => []));
			const config = creations.getCalls().find(call => call.args[0] === ProtocolServerHandler)!.args[4] as IProtocolServerConfig;
			const principal = { apiOrigin: resource, userId: '123' };
			const resolveCredentials = config.resolveRelayCredentials;
			const scope = store.add(new AgentHostAuthenticationScope(
				async params => params,
				() => { },
				principal,
				resolveCredentials ? target => resolveCredentials(principal, target) : undefined,
			));
			await scope.authenticate({ resource, token: 'ios-token', scopes: ['mobile-scope'] }, [resource, repository]);
			const repositoryWithoutClientAuthentication = scope.getCredential({ resource: repository })?.token;
			await scope.authenticate({ resource: repository, token: 'ios-repository-token' }, [resource, repository]);
			await scope.authenticate({ resource: mcp, token: 'mcp-token' }, [mcp]);
			const captured = captureCredentialSource(scope, [{ resource }]);
			assert.deepStrictEqual({
				scoped: config.scopedRelayCredentials,
				delegated: !!config.resolveRelayCredentials,
				automationsUseHostCredentials: config.relayAutomationsUseHostCredentials,
				copilot: captured.getCredential({ resource })?.token,
				repository: scope.getCredential({ resource: repository })?.token,
				repositoryWithoutClientAuthentication,
				validations: credentialValidations,
				desktop: authentication.getAuthToken({ resource, scopes: ['read:user'] }),
				mcp: scope.getCredential({ resource: mcp })?.token,
			}, {
				scoped: true,
				delegated: useLocalCredentials,
				automationsUseHostCredentials: useLocalCredentials,
				copilot: useLocalCredentials ? 'desktop-token' : 'ios-token',
				repository: useLocalCredentials ? 'desktop-repository-token' : 'ios-repository-token',
				repositoryWithoutClientAuthentication: useLocalCredentials ? 'desktop-repository-token' : undefined,
				validations: [],
				desktop: 'desktop-token',
				mcp: 'mcp-token',
			});
			if (useLocalCredentials) {
				assert.ok(resolveCredentials);
				const differentRecordedOwner = await resolveCredentials({ ...principal, userId: '456' }, resource);
				assert.strictEqual(differentRecordedOwner?.getCredential({ resource })?.token, 'desktop-token');
				await authentication.authenticate({ resource, token: 'rotated-desktop-token', scopes: ['read:user'] }, [provider]);
				const rotated = captureCredentialSource(scope, [{ resource }]);
				assert.strictEqual(rotated.getCredential({ resource })?.token, 'rotated-desktop-token');
				await authentication.authenticate({ resource, token: '', scopes: ['read:user'] }, [provider]);
				assert.deepStrictEqual({
					live: scope.getCredential({ resource }),
					captured: captured.getCredential({ resource }),
					rotated: rotated.getCredential({ resource }),
				}, { live: undefined, captured: undefined, rotated: undefined });
				await assert.rejects(scope.authenticate({ resource, token: 'ios-token' }, [resource]), { code: AhpErrorCodes.AuthRequired });
			}
		});
	}

	test('advertises registered completions, terminal commands and host extensions without forwarding the host diagnostic log stream', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		instantiation.stubInstance(ProtocolServerHandler, new class extends mock<ProtocolServerHandler>() {
			override dispose(): void { }
		}());
		const { completions } = createHost(instantiation);
		store.add(completions.registerProvider({
			kinds: new Set([CompletionItemKind.UserMessage]),
			triggerCharacters: [CompletionTriggerCharacter.Slash, CompletionTriggerCharacter.File],
			async provideCompletionItems() { return []; },
		}));
		const environmentCreation = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment);
		assert.ok(environmentCreation);
		const options = environmentCreation.args[1] as IMissionControlEnvironmentHost;
		const relay = new class extends mock<MissionControlProtocolServer>() { }();
		store.add(options.attach(relay, [], () => [], () => []));
		const handlerCreation = creations.getCalls().find(call => call.args[0] === ProtocolServerHandler);
		assert.ok(handlerCreation);
		const config = handlerCreation.args[4] as IProtocolServerConfig;
		const summary = { resource: 'ahp-session:/external', provider: 'copilotcli', title: 'External', status: SessionStatus.Idle, createdAt: '2026-10-18T00:00:00Z', modifiedAt: '2026-10-18T00:00:00Z' };
		assert.deepStrictEqual({
			hostManagement: config.allowExtensionMethods,
			diagnosticLogs: config.otlpLogEmitter,
			modelProviders: config.advertisedModelProviders,
			completionTriggerCharacters: config.completionTriggerCharacters,
			terminalCommandPrefix: config.terminalCommandPrefix,
			ahpLogDirectory: config.ahpLogDirectory?.toString(),
			sessionConfig: config.sessionConfigAdapter === missionControlSessionConfigAdapter,
			sessionList: config.sessionListAdapter === toMissionControlSessionList,
			externalVisible: config.sessionSummaryFilter?.({ ...summary, _meta: withSessionExternal(undefined, true) }),
			adoptedVisible: config.sessionSummaryFilter?.({ ...summary, _meta: withSessionExternal(undefined, false) }),
			internalVisible: config.sessionSummaryFilter?.(summary),
		}, { hostManagement: true, diagnosticLogs: undefined, modelProviders: ['copilotcli'], completionTriggerCharacters: ['/', '@'], terminalCommandPrefix: '!', ahpLogDirectory: 'file:///mission-control-test-logs/ahp', sessionConfig: true, sessionList: true, externalVisible: false, adoptedVisible: true, internalVisible: true });
	});

	test('keeps the browsing default and recent project catalogue separate from filesystem grants', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		instantiation.stubInstance(ProtocolServerHandler, new class extends mock<ProtocolServerHandler>() { override dispose(): void { } }());
		const state = new class extends mock<AgentHostStateManager>() {
			override getOverlaySessionSummaries() { return []; }
		}();
		const { host } = createHost(instantiation, state);
		const environment = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
		const projectOptions = creations.getCalls().find(call => call.args[0] === MissionControlProjects)!.args[1] as ConstructorParameters<typeof MissionControlProjects>[0];
		const home = '/home/test';
		const defaultCloneRoot = projectOptions.getCloneRoot!();
		const cloneRoot = '/another-drive/clones';
		sinon.stub(host.environment, 'cloneRoot').get(() => cloneRoot);
		let projects = ['/home/test/code/project'];
		const relay = new class extends mock<MissionControlProtocolServer>() { override readonly rootMeta = {}; }();
		store.add(environment.attach(relay, [home], () => [home], () => projects, `${home}/.copilot`));
		const config = creations.getCalls().find(call => call.args[0] === ProtocolServerHandler)!.args[4] as IProtocolServerConfig;
		const initialProjects = projectOptions.getProjectRoots!();
		projects = ['/another-drive/project'];
		assert.deepStrictEqual({
			defaultDirectory: config.defaultDirectory,
			grants: config.relayResourceRoots!(false),
			initialProjects,
			updatedProjects: projectOptions.getProjectRoots!(),
			catalogueGrants: projectOptions.getRoots(),
			defaultCloneRoot,
			cloneRoot: projectOptions.getCloneRoot!(),
		}, {
			defaultDirectory: URI.file(`${home}/.copilot`).toString(),
			grants: [home], initialProjects: ['/home/test/code/project'],
			updatedProjects: ['/another-drive/project'], catalogueGrants: [home],
			defaultCloneRoot: undefined, cloneRoot,
		});
	});

	test('lets read-only content access reach the data of every loaded chat, also a moved chat\'s first session (Block 4)', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		instantiation.stubInstance(ProtocolServerHandler, new class extends mock<ProtocolServerHandler>() { override dispose(): void { } }());
		const session = 'copilotcli:/content-session';
		const peer = 'ahp-chat:/content-peer';
		const origin = 'copilotcli:/content-origin';
		const state = new class extends mock<AgentHostStateManager>() {
			override getOverlaySessionSummaries() { return [{ resource: session } as SessionSummary]; }
			override getSessionState() { return { chats: [{ resource: buildDefaultChatUri(session) }, { resource: peer }] } as ISessionWithDefaultChat; }
			override getChatAttachmentScopes(chat: string) { return chat === peer ? [session, peer, origin] : [session]; }
		}();
		const dataDirectory = (resource: URI) => URI.file(`/data/${resource.scheme}${resource.path}`);
		createHost(instantiation, state, undefined, undefined, undefined, new class extends mock<ISessionDataService>() {
			override getSessionDataDir(resource: URI) { return dataDirectory(resource); }
		}());
		const environment = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
		store.add(environment.attach(new class extends mock<MissionControlProtocolServer>() { override readonly rootMeta = {}; }(), [], () => [], () => []));
		const config = creations.getCalls().find(call => call.args[0] === ProtocolServerHandler)!.args[4] as IProtocolServerConfig;

		assert.deepStrictEqual({ readOnly: config.relayResourceRoots!(true), writable: config.relayResourceRoots!(false) }, {
			readOnly: [session, peer, origin].map(scope => dataDirectory(URI.parse(scope)).fsPath),
			writable: [],
		});
	});

	test('creates lane-owned Mission Control JSONL loggers in the host log directory', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		instantiation.stubInstance(AhpJsonlLogger, new class extends mock<AhpJsonlLogger>() {
			override dispose(): void { }
		}());
		createHost(instantiation, undefined, undefined, undefined, 'insider');
		const environmentCreation = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!;
		const options = environmentCreation.args[1] as IMissionControlEnvironmentHost;
		store.add(options.createAhpLogger!('mobile-client', 42));
		store.add(options.createAhpLogger!('mobile-client', 43));
		const loggerCreations = creations.getCalls().filter(call => call.args[0] === AhpJsonlLogger);
		const loggerOptions = loggerCreations[0].args[1] as ConstructorParameters<typeof AhpJsonlLogger>[0];
		const nextLoggerOptions = loggerCreations[1].args[1] as ConstructorParameters<typeof AhpJsonlLogger>[0];
		const retentionCreation = creations.getCalls().find(call => call.args[0] === AhpJsonlLogRetention)!;
		assert.deepStrictEqual({
			...loggerOptions,
			isEnabled: loggerOptions.isEnabled?.(),
			retention: loggerOptions.retention instanceof AhpJsonlLogRetention,
			sharedRetention: loggerOptions.retention === nextLoggerOptions.retention,
		}, {
			logsHome: URI.file('/mission-control-test-logs'),
			logId: MISSION_CONTROL_AHP_LOG_ID,
			connectionId: 'mobile-client-42',
			transport: 'mission-control',
			retention: true,
			sharedRetention: true,
			isEnabled: true,
		});
		assert.deepStrictEqual(retentionCreation.args[1], {
			logsHome: URI.file('/mission-control-test-logs'), logId: MISSION_CONTROL_AHP_LOG_ID,
			maxFiles: 10, maxSizeBytes: 750 * 1024 * 1024,
		});
	});

	test('does not enable Mission Control JSONL capture by default in Stable', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		createHost(instantiation);
		const { args } = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!;
		const options = args[1] as IMissionControlEnvironmentHost;
		instantiation.stubInstance(AhpJsonlLogger, new class extends mock<AhpJsonlLogger>() { override dispose(): void { } }());
		store.add(options.createAhpLogger!('mobile', 1));
		const loggerOptions = creations.getCalls().find(call => call.args[0] === AhpJsonlLogger)!.args[1] as ConstructorParameters<typeof AhpJsonlLogger>[0];
		assert.strictEqual(loggerOptions.isEnabled?.(), false);
	});

	test('applies live root configuration to an existing Mission Control logger', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		instantiation.stubInstance(AhpJsonlLogger, new class extends mock<AhpJsonlLogger>() { override dispose(): void { } }());
		const { rootValues, rootConfigChanged } = createHost(instantiation);
		const options = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
		store.add(options.createAhpLogger!('mobile', 1));
		const loggerOptions = creations.getCalls().find(call => call.args[0] === AhpJsonlLogger)!.args[1] as ConstructorParameters<typeof AhpJsonlLogger>[0];
		const enabled = [loggerOptions.isEnabled?.()];
		for (const value of [true, false, true]) {
			rootValues[AgentHostAhpJsonlLoggingEnabledConfigKey] = value;
			rootConfigChanged.fire();
			enabled.push(loggerOptions.isEnabled?.());
		}
		assert.deepStrictEqual(enabled, [false, true, false, true]);
	});

	test('reports bounded host lifecycle metadata without exporting errors or successful heartbeat traffic', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		const { events } = createHost(instantiation);
		const creation = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment);
		assert.ok(creation);
		const options = creation.args[1] as IMissionControlEnvironmentHost;
		for (const [phase, outcome] of [
			['register', 'started'], ['register', 'succeeded'], ['heartbeat', 'succeeded'], ['checkIn', 'succeeded'],
			['heartbeat', 'failed'], ['relay', 'succeeded'], ['relayDisconnected', 'info'], ['private-phase', 'failed'],
		] as const) {
			options.onDiagnostic?.({
				operationId: 'private-id', phase, outcome, timestamp: 0, durationMs: 42,
				detail: 'private response',
				error: outcome === 'failed' ? { name: 'Error', message: 'private server response (requestId=ABCD:1234:5678:90AB:CDEF)', status: 503, requestId: 'ABCD:1234:5678:90AB:CDEF' } : undefined,
			});
		}
		const relayDiagnostic = (phase: 'relayRecovery' | 'relayDisconnected', outcome: 'succeeded' | 'info', error?: IMissionControlRelayDiagnostic['error']): IMissionControlRelayDiagnostic => ({
			operationId: '', phase, outcome, timestamp: 0, durationMs: 42, error,
			relay: { reason: 'socketClose', closeCode: 1006, activeClients: 2, attempts: 3, interruptedClients: phase === 'relayRecovery' ? 1 : undefined },
		});
		options.onDiagnostic?.(relayDiagnostic('relayRecovery', 'succeeded'));
		options.onDiagnostic?.(relayDiagnostic('relayDisconnected', 'info', { name: 'Error', message: 'private close reason', code: 'ECONNRESET' }));
		type ClassifiedSample<T> = { [K in keyof Omit<T, 'owner' | 'comment'>]: NonNullable<T[K]> extends { isMeasurement: true } ? number : string };
		const sample: ClassifiedSample<MissionControlOperationClassification> = {
			operation: 'heartbeat', outcome: 'failed', durationMs: 42, statusCode: 503, hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			closeReason: 'socketClose', closeCode: 1006, activeClients: 2, recoveryAttempts: 3, interruptedClients: 1,
		};
		const { closeReason: _closeReason, closeCode: _closeCode, activeClients: _activeClients, recoveryAttempts: _recoveryAttempts, interruptedClients: _interruptedClients, ...base } = sample;
		const relay = { closeReason: 'socketClose', closeCode: 1006, activeClients: 2, recoveryAttempts: 3 };
		assert.deepStrictEqual(events, [
			{ eventName: 'agentHost.missionControlOperation', data: { ...base, operation: 'register', outcome: 'succeeded', statusCode: undefined } },
			{ eventName: 'agentHost.missionControlOperation', data: { ...base, errorCategory: 'httpServer' } },
			{ eventName: 'agentHost.missionControlOperation', data: { ...base, operation: 'relay', outcome: 'succeeded', statusCode: undefined } },
			{ eventName: 'agentHost.missionControlOperation', data: { ...base, operation: 'relayDisconnected', outcome: 'info', statusCode: undefined } },
			{ eventName: 'agentHost.missionControlOperation', data: { ...base, ...relay, operation: 'relayRecovery', outcome: 'succeeded', statusCode: undefined, interruptedClients: 1 } },
			{ eventName: 'agentHost.missionControlOperation', data: { ...base, ...relay, operation: 'relayDisconnected', outcome: 'info', statusCode: undefined, errorCategory: 'network', interruptedClients: undefined } },
		]);
	});

	test('logs heartbeat responses and publish failures without adding heartbeat telemetry or logging mirror backpressure', () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		const { events } = createHost(instantiation);
		const logService = instantiation.get(ILogService);
		const info = sinon.spy(logService, 'info');
		const warn = sinon.spy(logService, 'warn');
		store.add(toDisposable(() => {
			info.restore();
			warn.restore();
		}));
		const options = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
		options.onDiagnostic!({
			operationId: '', phase: 'heartbeatResponse', timestamp: 0, outcome: 'info',
			detail: 'environmentId=environment; advertisedStatus=online; httpStatus=200',
		});
		for (const failure of ['queueLimit', 'mirrorBackpressure'] as const) {
			options.onPublishDiagnostic!({
				operationId: '', phase: 'relayPublish', timestamp: 0, outcome: 'failed', failure,
				detail: 'queuedFrames=508; inFlightFrames=4; attemptedFrames=1',
			});
		}
		for (const detail of [undefined, '']) {
			options.onPublishDiagnostic!({
				operationId: '', phase: 'relayPublish', timestamp: 0, outcome: 'failed', failure: 'socketFailure', detail,
			});
		}
		assert.deepStrictEqual({
			info: info.args, warnings: warn.args,
			heartbeatTelemetry: events.filter(event => event.eventName === 'agentHost.missionControlOperation'),
		}, {
			info: [['[AgentHost] Mission Control heartbeat response; environmentId=environment; advertisedStatus=online; httpStatus=200']],
			warnings: [
				['[AgentHost] Mission Control publish failed; reason=queueLimit; queuedFrames=508; inFlightFrames=4; attemptedFrames=1'],
				['[AgentHost] Mission Control publish failed; reason=socketFailure'],
				['[AgentHost] Mission Control publish failed; reason=socketFailure'],
			],
			heartbeatTelemetry: [],
		});
	});

	test('routes Copilot compatibility requests by advertised session ownership and publishes plan refresh hints', async () => {
		const instantiation = store.add(new TestInstantiationService());
		const creations = sinon.spy(instantiation, 'createInstance');
		store.add(toDisposable(() => creations.restore()));
		const state = store.add(new AgentHostStateManager(new NullLogService()));
		const session = URI.parse('ahp-session:/opaque-native-conversation');
		const now = new Date().toISOString();
		state.createSession({ resource: session.toString(), provider: 'copilotcli', title: 'Test', status: SessionStatus.Idle, createdAt: now, modifiedAt: now, defaultChat: buildDefaultChatUri(session.toString()) });
		const defaultChat = state.getSessionSummary(session.toString())?.defaultChat;
		assert.ok(defaultChat);
		const chat = URI.parse(defaultChat);
		state.dispatchServerAction(session.toString(), { type: ActionType.SessionMetaChanged, _meta: { existing: 'keep' } });
		const events = store.add(new Emitter<IAgentChatSessionEvent>());
		const calls: { session: string; enabled?: boolean }[] = [];
		const plan = { plan: { exists: false, content: null, path: null }, todos: [], dependencies: [] };
		const provider = new class extends mock<IAgent>() {
			override readonly onDidChatSessionEvent = events.event;
			override async getSessionPlan(resource: URI) { calls.push({ session: resource.toString() }); return plan; }
			override async setSessionApproveAll(resource: URI, enabled: boolean) { calls.push({ session: resource.toString(), enabled }); }
		}();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override readonly onDidRegisterProvider = Event.None;
			override getProviders() { return [provider]; }
			override getProviderForSession() { return provider; }
		}();
		instantiation.stubInstance(ProtocolServerHandler, new class extends mock<ProtocolServerHandler>() { override dispose(): void { } }());
		instantiation.stubInstance(MissionControlSdkEventSource, new class extends mock<MissionControlSdkEventSource>() {
			override observeSession(): void { }
			override dispose(): void { }
		}());
		instantiation.stubInstance(MissionControlSessionMirror, new class extends mock<MissionControlSessionMirror>() {
			override readonly onDidAcknowledge = Event.None;
			override registerSession(): void { }
			override setLifecycle(): void { }
			override enqueue(): boolean { return true; }
			override dispose(): void { }
		}());
		const { host } = createHost(instantiation, state, providers);
		const enabled = sinon.stub(host.environment, 'isEnabled').get(() => true);
		store.add(toDisposable(() => enabled.restore()));
		const environment = creations.getCalls().find(call => call.args[0] === MissionControlEnvironment)!.args[1] as IMissionControlEnvironmentHost;
		store.add(environment.attach(new class extends mock<MissionControlProtocolServer>() { override readonly rootMeta = {}; }(), [], () => [], () => []));
		const config = creations.getCalls().find(call => call.args[0] === ProtocolServerHandler)!.args[4] as IProtocolServerConfig;
		const requests = config.extension!.requests;
		const getPlan = requests.get('extensions/getPlan')!;
		const setApproveAll = requests.get('extensions/setSessionApproveAll')!;
		const result = await getPlan.handle({ channel: session.toString() }, () => { });
		await setApproveAll.handle({ channel: session.toString(), enabled: true }, () => { });
		await assert.rejects(setApproveAll.handle({ channel: session.toString(), enabled: 'true' }, () => { }), ProtocolError);
		await assert.rejects(getPlan.handle({ channel: 'ahp-session:/missing' }, () => { }), ProtocolError);
		const mirror = environment.createMirror!('environment');
		store.add(mirror.source);
		store.add(mirror.mirror);
		for (const [type, id, data] of [
			['session.plan_changed', 'plan-1', { operation: 'update' }],
			['session.todos_changed', 'todos-1', {}],
		] as const) {
			events.fire({ chat, id, type, data, timestamp: now, persisted: true });
		}
		assert.deepStrictEqual({
			result, calls,
			meta: state.getSessionState(session.toString())?._meta,
			extension: {
				meta: config.extension?.rootMeta,
				methods: [...requests.keys()],
				plan: { readOnly: getPlan.readOnly, requiresChannel: getPlan.requiresChannel },
				approval: { readOnly: setApproveAll.readOnly, requiresChannel: setApproveAll.requiresChannel },
			},
		}, {
			result: plan,
			calls: [{ session: session.toString() }, { session: session.toString(), enabled: true }],
			meta: { existing: 'keep', 'copilot.planHint': { operation: 'update', eventId: 'plan-1' }, 'copilot.todosHint': { eventId: 'todos-1' } },
			extension: {
				meta: { 'copilot.projectManagement': { available: true } },
				methods: ['extensions/listProjects', 'extensions/addProject', 'extensions/removeProject', 'extensions/cloneProject', 'extensions/getPlan', 'extensions/setSessionApproveAll'],
				plan: { readOnly: true, requiresChannel: true },
				approval: { readOnly: false, requiresChannel: true },
			},
		});
	});

	test('evaluates remoteControl requireSSO policy against org membership and GHE.com domains', () => {
		assert.deepStrictEqual({
			unmanaged: evaluateRemoteControlPolicy(undefined, undefined),
			enabled: evaluateRemoteControlPolicy({ mode: 'enabled' }, undefined),
			disabled: evaluateRemoteControlPolicy({ mode: 'disabled' }, { organizations: ['octo'] }),
			unknownMode: evaluateRemoteControlPolicy({ mode: 'mystery' }, { organizations: ['octo'] }),
			emptyRequireSSO: evaluateRemoteControlPolicy({ mode: 'requireSSO' }, { organizations: ['octo'] }),
			orgMatched: evaluateRemoteControlPolicy(
				{ mode: 'requireSSO', githubDotComOrganizations: ['OctoOrg'] },
				{ organizations: ['other', 'octoorg'] },
			),
			orgMissed: evaluateRemoteControlPolicy(
				{ mode: 'requireSSO', githubDotComOrganizations: ['OctoOrg'] },
				{ organizations: ['other'] },
			),
			gheMatched: evaluateRemoteControlPolicy(
				{ mode: 'requireSSO', githubEnterpriseCloudDomains: ['https://OctoCorp.ghe.com/'] },
				{ enterpriseHost: 'octocorp.ghe.com' },
			),
			gheApiMatched: evaluateRemoteControlPolicy(
				{ mode: 'requireSSO', githubEnterpriseCloudDomains: ['octocorp'] },
				{ enterpriseHost: 'https://api.octocorp.ghe.com' },
			),
			gheMissed: evaluateRemoteControlPolicy(
				{ mode: 'requireSSO', githubEnterpriseCloudDomains: ['octocorp.ghe.com'] },
				{ enterpriseHost: 'other.ghe.com' },
			),
			gheDoesNotMatchDotComOrgs: evaluateRemoteControlPolicy(
				{ mode: 'requireSSO', githubDotComOrganizations: ['OctoOrg'], githubEnterpriseCloudDomains: ['octocorp.ghe.com'] },
				{ enterpriseHost: 'unapproved.ghe.com', organizations: ['OctoOrg'] },
			),
			slugs: [
				tenantSlugFromGheComHost('https://octocorp.ghe.com'),
				tenantSlugFromGheComHost('api.octocorp.ghe.com'),
				tenantSlugFromGheComHost('octocorp'),
				tenantSlugFromGheComHost('github.com'),
			],
		}, {
			unmanaged: 'allowed',
			enabled: 'allowed',
			disabled: 'disabled',
			unknownMode: 'allowed',
			emptyRequireSSO: 'requireSSOUnsatisfied',
			orgMatched: 'allowed',
			orgMissed: 'requireSSOUnsatisfied',
			gheMatched: 'allowed',
			gheApiMatched: 'allowed',
			gheMissed: 'requireSSOUnsatisfied',
			gheDoesNotMatchDotComOrgs: 'requireSSOUnsatisfied',
			slugs: ['octocorp', 'octocorp', 'octocorp', undefined],
		});
	});

	test('publishes evaluated GitHub Environments remoteControl policy to root transient config', async () => {
		let remoteControl: Record<string, unknown> | undefined = { mode: 'requireSSO', githubDotComOrganizations: ['approved-org'] };
		let organizations: readonly string[] = ['other-org'];
		const instantiation = store.add(new TestInstantiationService());
		let shouldFail = false;
		const copilotProvider = new class extends mock<IAgent>() {
			override getProtectedResources() {
				return [{ resource: 'https://api.github.com', scopes_supported: ['read:user'] }];
			}
			override async authenticate(): Promise<boolean> { return true; }
			override async getRemoteControlManagedSettings(): Promise<Record<string, unknown> | undefined> {
				if (shouldFail) {
					throw new Error('failClosed');
				}
				return remoteControl;
			}
		}();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override getProvider(id: string): IAgent | undefined {
				return id === 'copilotcli' ? copilotProvider : undefined;
			}
		}();
		const copilotApi = new class extends mock<ICopilotApiService>() {
			override async resolveOrganizationLogins(): Promise<readonly string[] | undefined> {
				return organizations;
			}
		}();
		const { host, authentication, rootValues } = createHost(instantiation, undefined, providers, undefined, 'stable', undefined, copilotApi);

		await authentication.authenticate({ resource: 'https://api.github.com', token: 'gho_test', scopes: ['read:user'] }, [copilotProvider]);
		await host.refreshAdvertisedPolicy();
		const denied = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);

		organizations = ['approved-org'];
		await host.refreshAdvertisedPolicy();
		const allowed = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);

		remoteControl = { mode: 'disabled' };
		await host.refreshAdvertisedPolicy();
		const disabled = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);

		shouldFail = true;
		await authentication.authenticate({ resource: 'https://api.github.com', token: 'gho_other_account', scopes: ['read:user'] }, [copilotProvider]);
		await host.refreshAdvertisedPolicy();
		const clearedOnFailure = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);

		assert.deepStrictEqual({ denied, allowed, disabled, clearedOnFailure }, {
			denied: 'requireSSOUnsatisfied',
			allowed: 'allowed',
			disabled: 'disabled',
			clearedOnFailure: undefined,
		});
	});

	test('clears advertised policy without refetch loop on invalidation and supersedes stalled lookups', async () => {
		const refreshed = store.add(new Emitter<{ readonly githubToken: string; readonly context: undefined }>());
		let lookupCount = 0;
		let stallNextLookup = false;
		const stalledLookup = new DeferredPromise<readonly string[] | undefined>();
		const instantiation = store.add(new TestInstantiationService());
		const copilotProvider = new class extends mock<IAgent>() {
			override getProtectedResources() {
				return [{ resource: 'https://api.github.com', scopes_supported: ['read:user'] }];
			}
			override async authenticate(): Promise<boolean> { return true; }
			override async getRemoteControlManagedSettings(): Promise<Record<string, unknown> | undefined> {
				return { mode: 'requireSSO', githubDotComOrganizations: ['approved-org'] };
			}
		}();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override getProvider(id: string): IAgent | undefined {
				return id === 'copilotcli' ? copilotProvider : undefined;
			}
		}();
		const copilotApi = new class extends mock<ICopilotApiService>() {
			override readonly onDidRefreshCopilotUser = refreshed.event;
			override async resolveOrganizationLogins(): Promise<readonly string[] | undefined> {
				lookupCount++;
				if (stallNextLookup) {
					return stalledLookup.p;
				}
				return ['approved-org'];
			}
		}();
		const { host, authentication, rootValues } = createHost(instantiation, undefined, providers, undefined, 'stable', undefined, copilotApi);

		await authentication.authenticate({ resource: 'https://api.github.com', token: 'gho_a', scopes: ['read:user'] }, [copilotProvider]);
		await host.refreshAdvertisedPolicy();
		const initial = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);
		const lookupsAfterInitial = lookupCount;

		// Unrelated token invalidation leaves the current advertisement intact.
		refreshed.fire({ githubToken: 'gho_other', context: undefined });
		const afterUnrelated = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);

		// Current token invalidation clears the advertisement without triggering a refetch.
		refreshed.fire({ githubToken: 'gho_a', context: undefined });
		const afterInvalidation = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);
		const lookupsAfterInvalidation = lookupCount;

		// A stalled lookup does not block sign-out from clearing the advertised state immediately.
		await host.refreshAdvertisedPolicy();
		stallNextLookup = true;
		const pending = host.refreshAdvertisedPolicy();
		await authentication.authenticate({ resource: 'https://api.github.com', token: '', scopes: ['read:user'] }, [copilotProvider]);
		await host.refreshAdvertisedPolicy();
		const afterSignOutWhileStalled = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);
		await stalledLookup.complete(['approved-org']);
		await pending;
		const afterStalledResolves = readGitHubEnvironmentsHostPolicy(rootValues[GITHUB_ENVIRONMENTS_POLICY_KEY]);

		assert.deepStrictEqual({
			initial,
			afterUnrelated,
			afterInvalidation,
			refetchedOnInvalidation: lookupsAfterInvalidation > lookupsAfterInitial,
			afterSignOutWhileStalled,
			afterStalledResolves,
		}, {
			initial: 'allowed',
			afterUnrelated: 'allowed',
			afterInvalidation: undefined,
			refetchedOnInvalidation: false,
			afterSignOutWhileStalled: undefined,
			afterStalledResolves: undefined,
		});
	});
});
