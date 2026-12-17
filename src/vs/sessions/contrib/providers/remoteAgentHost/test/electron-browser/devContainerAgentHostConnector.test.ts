/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IRequestService } from '../../../../../../platform/request/common/request.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { IChannel, ProxyChannel } from '../../../../../../base/parts/ipc/common/ipc.js';
import { URI } from '../../../../../../base/common/uri.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { DevContainerAgentHostSource, DevContainerEngine, IDevContainerAgentHostConfig, IDevContainerAgentHostConnectFailure, IDevContainerAgentHostMainService, IDevContainerAgentHostUserStateReport, IDevContainerEngines } from '../../../../../../platform/agentHost/common/devContainerAgentHost.js';
import { createDevContainerAgentHostChannel } from '../../../../../../platform/agentHost/common/devContainerAgentHostIpc.js';
import { devContainerEnvironmentImage, devContainerEnvironmentUri, localDevContainerEnvironmentUri } from '../../../../../../platform/agentHost/common/devContainerEnvironments.js';
import { getAgentHostExtensionInitializeResultMeta } from '../../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { devContainerSamples, devContainerSampleUri, IDevContainerSampleSource } from '../../../../../../platform/agentHost/common/devContainerSamples.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostTransportFailureReason, isClientTransport, NonReconnectableTransportError } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { getEntryAddress, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IPickOptions, IQuickInputService, IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ISharedProcessService } from '../../../../../../platform/ipc/electron-browser/services.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { ITelemetryData, ITelemetryService, TelemetryLevel } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustUriInfo } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IOutputChannel, IOutputService } from '../../../../../../workbench/services/output/common/output.js';
import { ITreatmentWithAssignment, IWorkbenchAssignmentService } from '../../../../../../workbench/services/assignment/common/assignmentService.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerCredentialForwardingEnabledSettingId, DevContainerEngineSettingId, DevContainerEnvironmentsEnabledSettingId, DevContainerIdleTimeoutSettingId, DevContainerSamplesEnabledSettingId, DevContainerStateVolumeEnabledSettingId, DevContainerWorktreeEnabledSettingId, DevContainerWslcEnabledSettingId } from '../../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { WorkspaceHistoryLoadState } from '../../../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ISessionFolder, ISessionWorkspace } from '../../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IRecentWorkspace, ISessionsRecentWorkspacesService } from '../../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { DevContainerAgentHostConnector, DevContainerStateVolumeAssignmentTimeoutMs, ensureDevContainerAgentHostsEnabled, getDevContainerEnvironment, isDevContainerWorkspaceAvailable, RemoteDevContainerService, reportDevContainerEnvironment, requestDevContainerStateVolumeTreatment, resolveDevContainerEngine, resolveDevContainerStateVolume } from '../../electron-browser/devContainerAgentHostConnector.contribution.js';

suite('Dev Container Agent Host Connector', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	/** Connections that need no engine choice never show a pick. */
	const quickInputService = new class extends mock<IQuickInputService>() { }();
	/** No experiment assigns the state volume setting. */
	const assignmentService = new class extends mock<IWorkbenchAssignmentService>() {
		override async getTreatmentWithAssignment<T extends string | number | boolean>(): Promise<ITreatmentWithAssignment<T>> {
			return { value: undefined, hasAssignment: Promise.resolve(false) };
		}
	}();
	/** Folders are trusted, except where a test revokes their trust. */
	const workspaceTrustManagementService = new class extends mock<IWorkspaceTrustManagementService>() {
		override async getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo> {
			return { trusted: true, uri };
		}
	}();

	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	// Capture these before configuration registry tests clear global registrations.
	const devContainerAgentHostEnabledProperty = configurationRegistry.getConfigurationProperties()[DevContainerAgentHostEnabledSettingId];
	const devContainerIdleTimeoutProperty = configurationRegistry.getConfigurationProperties()[DevContainerIdleTimeoutSettingId];
	const devContainerWorktreeEnabledProperty = configurationRegistry.getExcludedConfigurationProperties()[DevContainerWorktreeEnabledSettingId];
	const devContainerStateVolumeEnabledProperty = configurationRegistry.getConfigurationProperties()[DevContainerStateVolumeEnabledSettingId];
	const devContainerSamplesProperty = configurationRegistry.getConfigurationProperties()[DevContainerSamplesEnabledSettingId];

	for (const sandboxEnabled of [false, true]) {
		test(`relay reconnect retains requested sandbox options and reads the state volume setting again (requested: ${sandboxEnabled})`, async () => {
			const configs: IDevContainerAgentHostConfig[] = [];
			const events: Array<{ eventName: string; data: unknown }> = [];
			const service = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = Event.None;
				override readonly onDidChangeSandboxSupport = Event.None;
				override readonly onDidReportUserState = Event.None;
				override readonly onDidFailConnect = Event.None;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
				override async connect(config: IDevContainerAgentHostConfig) {
					configs.push(config);
					return { connectionId: config.connectionId, address: 'devcontainer:sample', name: config.name, remoteWorkspaceFolder: '/workspace', sandboxSupported: !sandboxEnabled, sharesClientNetwork: true };
				}
				override async disconnect() { }
			}();
			const configuration = new TestConfigurationService({
				[DevContainerSamplesEnabledSettingId]: true,
				[DevContainerAgentHostEnabledSettingId]: true,
				[RemoteAgentHostsEnabledSettingId]: true,
			});
			const connector = store.add(new DevContainerAgentHostConnector(
				new class extends mock<ISharedProcessService>() {
					override getChannel(): IChannel {
						const channel = ProxyChannel.fromService(service, store.add(new DisposableStore()), { unbufferedEvents: ['onDidChangeSandboxSupport', 'onDidReportUserState'] });
						return {
							listen: (event, arg) => channel.listen(undefined, event, arg),
							call: (command, arg) => channel.call(undefined, command, arg),
						};
					}
				}(),
				store.add(new TestInstantiationService()),
				store.add(new NullLogService()),
				configuration,
				new class extends mock<IEnvironmentService>() { }(),
				new class extends mock<IOutputService>() {
					override getChannel() {
						return new class extends mock<IOutputChannel>() { override append() { } }();
					}
				}(),
				new class extends mock<IFileService>() { }(),
				new class extends mock<IRemoteAgentHostService>() { }(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IRequestService>() { override async loadCertificates(): Promise<string[]> { return ['CLIENT CA']; } }(),
				new class extends mock<ITelemetryService>() {
					override publicLog2(eventName: string, data?: ITelemetryData): void {
						const { durationMs, ...rest } = data as { durationMs: unknown };
						assert.strictEqual(typeof durationMs, 'number');
						events.push({ eventName, data: rest });
					}
				}(),
				quickInputService,
				assignmentService,
				workspaceTrustManagementService,
			));
			const target = await connector.createConnection(devContainerSampleUri(devContainerSamples[0]), 'devcontainer:sample', CancellationToken.None, { resume: true, sandboxEnabled });
			store.add(target.transportDisposable!);
			assert.deepStrictEqual({ enabled: target.clientCertificates?.isEnabled(), certificates: await target.clientCertificates?.loadCertificates() }, { enabled: true, certificates: ['CLIENT CA'] });
			const first = store.add(target.transportFactory());
			assert.ok(isClientTransport(first));
			await first.connect();
			// A container created on reconnect follows the current setting.
			await configuration.setUserConfiguration(DevContainerStateVolumeEnabledSettingId, true);
			await configuration.setUserConfiguration(DevContainerCredentialForwardingEnabledSettingId, false);
			const reconnected = store.add(target.transportFactory());
			assert.ok(isClientTransport(reconnected));
			await reconnected.connect();
			const connected = { success: true, cancelled: false, source: 'sample', initiation: 'user', hostKind: 'local', sandboxed: sandboxEnabled, sample: true, remote: false, engine: 'docker', failureStage: undefined, failureCause: undefined, failureConfigCause: undefined, failureCliInstallStep: undefined, engineErrorCode: undefined };
			assert.deepStrictEqual({
				configs: configs.map(config => ({ resume: config.resume, sandboxEnabled: config.sandboxEnabled, persistUserState: config.persistUserState })),
				events,
			}, {
				configs: [
					{ resume: true, sandboxEnabled, persistUserState: undefined },
					{ resume: false, sandboxEnabled, persistUserState: true },
				],
				events: [
					{ eventName: 'vscodeAgents.devContainer/connect', data: { ...connected, reconnect: false, stateVolume: false, stateVolumeSource: 'configuration', credentialForwarding: true } },
					{ eventName: 'vscodeAgents.devContainer/connect', data: { ...connected, reconnect: true, stateVolume: true, stateVolumeSource: 'setting', credentialForwarding: false } },
				],
			});
		});
	}

	test('waits briefly for the state volume treatment, but not with an explicit value', () => runWithFakedTimers({}, async () => {
		const never = new Promise<boolean | undefined>(() => { });
		const unset = new TestExperimentConfigurationService({});
		const assigned = (value: boolean) => new TestExperimentConfigurationService({ [DevContainerStateVolumeEnabledSettingId]: value });
		const resolve = async (configuration: TestConfigurationService, treatment: Promise<boolean | undefined>) => {
			const start = Date.now();
			const resolved = await resolveDevContainerStateVolume(configuration, treatment, DevContainerStateVolumeAssignmentTimeoutMs);
			return { ...resolved, waitedMs: Date.now() - start };
		};
		assert.deepStrictEqual({
			explicit: await resolve(new TestExperimentConfigurationService({}, { [DevContainerStateVolumeEnabledSettingId]: false }), never),
			late: await resolve(unset, timeout(1000).then(() => true)),
			applied: await resolve(assigned(true), Promise.resolve(true)),
			changed: await resolve(assigned(true), Promise.resolve(false)),
			unassigned: await resolve(unset, Promise.resolve(undefined)),
			hung: await resolve(unset, never),
		}, {
			explicit: { enabled: false, source: 'setting', waitedMs: 0 },
			// The treatment arrives after the window opened, before the configuration has it.
			late: { enabled: true, source: 'assignment', waitedMs: 1000 },
			applied: { enabled: true, source: 'configuration', waitedMs: 0 },
			// The assignment changed, e.g., to the control group, before the configuration followed.
			changed: { enabled: false, source: 'assignment', waitedMs: 0 },
			unassigned: { enabled: false, source: 'configuration', waitedMs: 0 },
			hung: { enabled: false, source: 'timeout', waitedMs: DevContainerStateVolumeAssignmentTimeoutMs },
		});
	}));

	test('requests the state volume treatment without failing on its assignment lookup', async () => {
		const request = (result: () => Promise<ITreatmentWithAssignment<boolean>>) => requestDevContainerStateVolumeTreatment(new class extends mock<IWorkbenchAssignmentService>() {
			override getTreatmentWithAssignment<T extends string | number | boolean>(): Promise<ITreatmentWithAssignment<T>> {
				return result() as Promise<ITreatmentWithAssignment<T>>;
			}
		}());
		assert.deepStrictEqual({
			// An experiment override resolves before its assignment lookup, which can still fail.
			override: await request(async () => ({ value: true, hasAssignment: Promise.reject(new Error('lookup failed')) })),
			failed: await request(() => Promise.reject(new Error('request failed'))),
		}, { override: true, failed: undefined });
	});

	for (const changedWhilePreparing of [false, true]) {
		test(`follows the state volume treatment that has not reached the configuration yet, also when it changes while preparing (changed: ${changedWhilePreparing})`, async () => {
			const configs: IDevContainerAgentHostConfig[] = [];
			const treatments: string[] = [];
			const events: Record<string, unknown>[] = [];
			let treatment = true;
			const userState = store.add(new Emitter<IDevContainerAgentHostUserStateReport>());
			const service = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = Event.None;
				override readonly onDidChangeSandboxSupport = Event.None;
				override readonly onDidReportUserState = userState.event;
				override readonly onDidFailConnect = Event.None;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override async getEngines(): Promise<IDevContainerEngines> {
					// Preparing resolves the engine.
					if (changedWhilePreparing) {
						treatment = false;
					}
					return { available: ['docker'] };
				}
				override async connect(config: IDevContainerAgentHostConfig) {
					configs.push(config);
					userState.fire({ connectionId: config.connectionId, stage: 'mount', outcome: 'added' });
					return { connectionId: config.connectionId, address: 'devcontainer:sample', name: config.name, remoteWorkspaceFolder: '/workspace' };
				}
				override async disconnect() { }
			}();
			const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
			const connector = store.add(new DevContainerAgentHostConnector(
				new class extends mock<ISharedProcessService>() {
					override getChannel(): IChannel {
						return {
							listen: (event, arg) => channel.listen('', event, arg),
							call: (command, arg) => channel.call('', command, arg),
						};
					}
				}(),
				store.add(new TestInstantiationService()),
				store.add(new NullLogService()),
				new TestConfigurationService({ [DevContainerSamplesEnabledSettingId]: true, [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true }),
				new class extends mock<IEnvironmentService>() { }(),
				new class extends mock<IOutputService>() {
					override getChannel() {
						return new class extends mock<IOutputChannel>() { override append() { } }();
					}
				}(),
				new class extends mock<IFileService>() { }(),
				new class extends mock<IRemoteAgentHostService>() { }(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IRequestService>() { }(),
				new class extends mock<ITelemetryService>() {
					override publicLog2(eventName: string, data?: ITelemetryData): void {
						const { stateVolume, stateVolumeSource, enabled } = data as Record<string, unknown>;
						events.push(eventName === 'vscodeAgents.devContainer/connect' ? { eventName, stateVolume, stateVolumeSource } : { eventName, enabled });
					}
				}(),
				quickInputService,
				new class extends mock<IWorkbenchAssignmentService>() {
					override async getTreatmentWithAssignment<T extends string | number | boolean>(name: string): Promise<ITreatmentWithAssignment<T>> {
						treatments.push(name);
						return { value: treatment as T, hasAssignment: Promise.resolve(true) };
					}
				}(),
				workspaceTrustManagementService,
			));
			store.add((await connector.createConnection(devContainerSampleUri(devContainerSamples[0]), 'devcontainer:sample', CancellationToken.None)).transportDisposable!);
			assert.deepStrictEqual({ treatments, persistUserState: configs.map(config => config.persistUserState), events }, {
				// Requested before preparing, to load assignments meanwhile, and after, for the current treatment.
				treatments: [`config.${DevContainerStateVolumeEnabledSettingId}`, `config.${DevContainerStateVolumeEnabledSettingId}`],
				persistUserState: [changedWhilePreparing ? undefined : true],
				events: [
					{ eventName: 'vscodeAgents.devContainer/stateVolume', enabled: !changedWhilePreparing },
					{ eventName: 'vscodeAgents.devContainer/connect', stateVolume: !changedWhilePreparing, stateVolumeSource: changedWhilePreparing ? 'configuration' : 'assignment' },
				],
			});
		});
	}

	test('selects the engine of an existing container, else the requested or the setting\'s available engine, or asks', async () => {
		const picks: (readonly DevContainerEngine[])[] = [];
		const resolve = (engines: IDevContainerEngines, setting: unknown, picked: DevContainerEngine | 'dismiss' | 'noPrompt' = 'wslc', requested?: DevContainerEngine) => resolveDevContainerEngine(engines, setting, picked === 'noPrompt' ? undefined : async available => {
			picks.push(available);
			return picked === 'dismiss' ? undefined : picked;
		}, requested).then(engine => engine, error => isCancellationError(error) ? 'cancelled' : String(error));
		const both: DevContainerEngine[] = ['docker', 'wslc'];
		assert.deepStrictEqual({
			docker: await resolve({ available: both }, 'docker'),
			wslc: await resolve({ available: both }, 'wslc'),
			unset: await resolve({ available: both }, undefined),
			dockerWithoutDocker: await resolve({ available: ['wslc'] }, 'docker'),
			askWithoutDocker: await resolve({ available: ['wslc'] }, 'ask'),
			wslcWithoutWslc: await resolve({ available: ['docker'] }, 'wslc'),
			existing: await resolve({ available: both, existing: 'docker' }, 'wslc'),
			askExisting: await resolve({ available: both, existing: 'wslc' }, 'ask', 'docker'),
			asked: await resolve({ available: both }, 'ask', 'docker'),
			dismissed: await resolve({ available: both }, 'ask', 'dismiss'),
			// Agents' containers do not show the pick.
			askWithoutPrompt: await resolve({ available: both }, 'ask', 'noPrompt'),
			askWithoutPromptOrDocker: await resolve({ available: ['wslc'] }, 'ask', 'noPrompt'),
			requested: await resolve({ available: both }, 'ask', 'docker', 'wslc'),
			requestedExisting: await resolve({ available: both, existing: 'docker' }, 'wslc', 'docker', 'wslc'),
			requestedUnavailable: await resolve({ available: ['docker'] }, 'docker', 'noPrompt', 'wslc'),
			appleContainer: await resolve({ available: ['docker', 'appleContainer'] }, 'appleContainer'),
			appleContainerWithoutAppleContainer: await resolve({ available: ['docker'] }, 'appleContainer'),
			dockerWithOnlyAppleContainer: await resolve({ available: ['appleContainer'] }, 'docker'),
			requestedAppleContainerUnavailable: await resolve({ available: ['docker'] }, 'docker', 'noPrompt', 'appleContainer'),
			// Connecting then reports that Docker is not available.
			none: await resolve({ available: [] }, 'wslc'),
			picks,
		}, {
			docker: 'docker',
			wslc: 'wslc',
			unset: 'docker',
			dockerWithoutDocker: 'wslc',
			askWithoutDocker: 'wslc',
			wslcWithoutWslc: 'docker',
			existing: 'docker',
			askExisting: 'wslc',
			asked: 'docker',
			dismissed: 'cancelled',
			askWithoutPrompt: 'docker',
			askWithoutPromptOrDocker: 'wslc',
			requested: 'wslc',
			requestedExisting: 'docker',
			requestedUnavailable: 'Error: WSL containers (wslc) are not available on the machine that runs this Dev Container.',
			appleContainer: 'appleContainer',
			appleContainerWithoutAppleContainer: 'docker',
			dockerWithOnlyAppleContainer: 'appleContainer',
			requestedAppleContainerUnavailable: 'Error: Apple container is not available on the machine that runs this Dev Container.',
			none: 'docker',
			picks: [both, both],
		});
	});

	test('with WSLc turned off, a new Dev Container uses Docker without falling back to WSLc or asking, while existing and remembered WSLc containers keep it', async () => {
		const picks: (readonly DevContainerEngine[])[] = [];
		const resolve = (engines: IDevContainerEngines, setting: unknown, requested?: DevContainerEngine) => resolveDevContainerEngine(engines, setting, async available => {
			picks.push(available);
			return 'wslc';
		}, requested, engine => engine !== 'wslc');
		const both: DevContainerEngine[] = ['docker', 'wslc'];
		assert.deepStrictEqual({
			wslc: await resolve({ available: both }, 'wslc'),
			ask: await resolve({ available: both }, 'ask'),
			// Connecting then reports that Docker is not available.
			withoutDocker: await resolve({ available: ['wslc'] }, 'docker'),
			askWithoutDocker: await resolve({ available: ['wslc'] }, 'ask'),
			existing: await resolve({ available: both, existing: 'wslc' }, 'docker'),
			// A host with one engine does not look for an existing container, so the remembered engine tells.
			remembered: await resolve({ available: ['wslc'] }, 'docker', 'wslc'),
			picks,
		}, {
			wslc: 'docker',
			ask: 'docker',
			withoutDocker: 'docker',
			askWithoutDocker: 'docker',
			existing: 'wslc',
			remembered: 'wslc',
			picks: [],
		});
	});

	test('with Apple container turned off, a new Dev Container uses Docker without asking, while existing and remembered Apple containers keep it', async () => {
		const picks: (readonly DevContainerEngine[])[] = [];
		const resolve = (engines: IDevContainerEngines, setting: unknown, requested?: DevContainerEngine) => resolveDevContainerEngine(engines, setting, async available => {
			picks.push(available);
			return 'appleContainer';
		}, requested, engine => engine !== 'appleContainer');
		const both: DevContainerEngine[] = ['docker', 'appleContainer'];
		assert.deepStrictEqual({
			appleContainer: await resolve({ available: both }, 'appleContainer'),
			ask: await resolve({ available: both }, 'ask'),
			existing: await resolve({ available: both, existing: 'appleContainer' }, 'docker'),
			remembered: await resolve({ available: both }, 'docker', 'appleContainer'),
			picks,
		}, {
			appleContainer: 'docker',
			ask: 'docker',
			existing: 'appleContainer',
			remembered: 'appleContainer',
			picks: [],
		});
	});

	test('offers new Dev Containers on a host with only WSLc only while WSLc is on, and keeps connecting existing ones there', async () => {
		const engines: (DevContainerEngine | undefined)[] = [];
		const existingUri = URI.file('/existing');
		const service = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidChangeSandboxSupport = Event.None;
			override readonly onDidReportUserState = Event.None;
			override readonly onDidFailConnect = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			// Hosts report a source's existing WSLc container also without Docker.
			override async getEngines(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
				return source === existingUri.fsPath ? { available: ['wslc'], existing: 'wslc' } : { available: ['wslc'] };
			}
			override async connect(config: IDevContainerAgentHostConfig) {
				engines.push(config.engine);
				return { connectionId: config.connectionId, address: 'devcontainer:project', name: config.name, remoteWorkspaceFolder: '/workspaces/project' };
			}
			override async disconnect() { }
		}();
		const configuration = new TestConfigurationService({
			[DevContainerAgentHostEnabledSettingId]: true,
			[RemoteAgentHostsEnabledSettingId]: true,
			[DevContainerSamplesEnabledSettingId]: true,
			[DevContainerEnvironmentsEnabledSettingId]: true,
			[DevContainerEngineSettingId]: 'wslc',
			[DevContainerWslcEnabledSettingId]: false,
		});
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
					return {
						listen: (event, arg) => channel.listen('', event, arg),
						call: (command, arg) => channel.call('', command, arg),
					};
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			configuration,
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
			}(),
			new class extends mock<IFileService>() { override async exists() { return true; } }(),
			new class extends mock<IRemoteAgentHostService>() { }(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { }(),
			NullTelemetryService,
			quickInputService,
			assignmentService,
			workspaceTrustManagementService,
		));
		const workspaceUri = URI.file('/project');
		const availability = async () => ({
			workspace: await connector.isAvailable(workspaceUri),
			existingWorkspace: await connector.isAvailable(existingUri),
			sample: await connector.isAvailable(devContainerSampleUri(devContainerSamples[0])),
			newEnvironments: await connector.isLocalContainerEngineAvailable(),
			existingEnvironment: await connector.isAvailable(localDevContainerEnvironmentUri('environment')),
		});
		const off = await availability();
		// The setting's WSLc is not used, while existing containers keep WSLc, whether the host or a remembered engine tells.
		store.add((await connector.createConnection(workspaceUri, 'devcontainer:project', CancellationToken.None)).transportDisposable!);
		store.add((await connector.createConnection(workspaceUri, 'devcontainer:project', CancellationToken.None, { resume: true, engine: 'wslc' })).transportDisposable!);
		store.add((await connector.createConnection(existingUri, 'devcontainer:existing', CancellationToken.None)).transportDisposable!);
		await configuration.setUserConfiguration(DevContainerWslcEnabledSettingId, true);
		assert.deepStrictEqual({ off, on: await availability(), engines }, {
			off: { workspace: false, existingWorkspace: true, sample: false, newEnvironments: false, existingEnvironment: true },
			on: { workspace: true, existingWorkspace: true, sample: true, newEnvironments: true, existingEnvironment: true },
			// Docker is omitted.
			engines: [undefined, 'wslc', 'wslc'],
		});
	});

	test('uses Docker for a new Dev Container when WSLc is picked after it was turned off', async () => {
		const engines: (DevContainerEngine | undefined)[] = [];
		const service = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidChangeSandboxSupport = Event.None;
			override readonly onDidReportUserState = Event.None;
			override readonly onDidFailConnect = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker', 'wslc'] }; }
			override async connect(config: IDevContainerAgentHostConfig) {
				engines.push(config.engine);
				return { connectionId: config.connectionId, address: 'devcontainer:project', name: config.name, remoteWorkspaceFolder: '/workspaces/project' };
			}
			override async disconnect() { }
		}();
		const configuration = new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerEngineSettingId]: 'ask' });
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
					return {
						listen: (event, arg) => channel.listen('', event, arg),
						call: (command, arg) => channel.call('', command, arg),
					};
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			configuration,
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
			}(),
			new class extends mock<IFileService>() { override async exists() { return true; } }(),
			new class extends mock<IRemoteAgentHostService>() { }(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { }(),
			NullTelemetryService,
			new class extends mock<IQuickInputService>() {
				override async pick<T extends IQuickPickItem>(items: T[]): Promise<T | undefined> {
					// An experiment turns WSLc off while the pick is open.
					await configuration.setUserConfiguration(DevContainerWslcEnabledSettingId, false);
					return items.find(item => item.label === 'WSLc');
				}
			}(),
			assignmentService,
			workspaceTrustManagementService,
		));
		store.add((await connector.createConnection(URI.file('/project'), 'devcontainer:project', CancellationToken.None)).transportDisposable!);
		// Docker is omitted.
		assert.deepStrictEqual(engines, [undefined]);
	});

	test('asks for the engine of a new Dev Container and keeps it when the relay reconnects', async () => {
		const configs: IDevContainerAgentHostConfig[] = [];
		const engineSources: (DevContainerAgentHostSource | undefined)[] = [];
		const connectEngines: unknown[] = [];
		const picks: { readonly labels: string[]; readonly placeHolder: string | undefined }[] = [];
		const service = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidChangeSandboxSupport = Event.None;
			override readonly onDidReportUserState = Event.None;
			override readonly onDidFailConnect = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async getEngines(source?: DevContainerAgentHostSource): Promise<IDevContainerEngines> {
				engineSources.push(source);
				return { available: ['docker', 'wslc'] };
			}
			override async connect(config: IDevContainerAgentHostConfig) {
				configs.push(config);
				return { connectionId: config.connectionId, address: 'devcontainer:project', name: config.name, remoteWorkspaceFolder: '/workspaces/project' };
			}
			override async disconnect() { }
		}();
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
					return {
						listen: (event, arg) => channel.listen('', event, arg),
						call: (command, arg) => channel.call('', command, arg),
					};
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerEngineSettingId]: 'ask' }),
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
			}(),
			new class extends mock<IFileService>() { override async exists() { return true; } }(),
			new class extends mock<IRemoteAgentHostService>() { }(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { }(),
			new class extends mock<ITelemetryService>() {
				override publicLog2(eventName: string, data?: ITelemetryData): void {
					if (eventName === 'vscodeAgents.devContainer/connect') {
						connectEngines.push(data?.engine);
					}
				}
			}(),
			new class extends mock<IQuickInputService>() {
				override async pick<T extends IQuickPickItem>(items: T[], options?: IPickOptions<T>): Promise<T | undefined> {
					picks.push({ labels: items.map(item => item.label), placeHolder: options?.placeHolder });
					return items.find(item => item.label === 'WSLc');
				}
			}(),
			assignmentService,
			workspaceTrustManagementService,
		));
		const workspaceUri = URI.file('/project');
		const target = await connector.createConnection(workspaceUri, 'devcontainer:project', CancellationToken.None);
		store.add(target.transportDisposable!);
		const first = store.add(target.transportFactory());
		assert.ok(isClientTransport(first));
		await first.connect();
		const reconnected = store.add(target.transportFactory());
		assert.ok(isClientTransport(reconnected));
		await reconnected.connect();
		assert.deepStrictEqual({ engineSources, picks, engines: configs.map(config => config.engine), connectEngines, reportedEngine: target.engine }, {
			engineSources: [workspaceUri.fsPath],
			picks: [{ labels: ['Docker', 'WSLc'], placeHolder: 'Select the container engine for \'project Dev Container\'' }],
			engines: ['wslc', 'wslc'],
			connectEngines: ['wslc', 'wslc'],
			reportedEngine: 'wslc',
		});
	});

	test('connects only while the folder is trusted, also when the relay reconnects or connecting is cancelled meanwhile', async () => {
		const connects: string[] = [];
		let trust: () => Promise<boolean> = async () => true;
		const service = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidChangeSandboxSupport = Event.None;
			override readonly onDidReportUserState = Event.None;
			override readonly onDidFailConnect = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
			override async connect(config: IDevContainerAgentHostConfig) {
				connects.push(config.connectionId);
				return { connectionId: config.connectionId, address: 'devcontainer:project', name: config.name, remoteWorkspaceFolder: '/workspaces/project' };
			}
			override async disconnect() { }
		}();
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
					return {
						listen: (event, arg) => channel.listen('', event, arg),
						call: (command, arg) => channel.call('', command, arg),
					};
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true }),
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
				override async showChannel(): Promise<void> { }
			}(),
			new class extends mock<IFileService>() { override async exists() { return true; } }(),
			new class extends mock<IRemoteAgentHostService>() { }(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { }(),
			NullTelemetryService,
			quickInputService,
			assignmentService,
			new class extends mock<IWorkspaceTrustManagementService>() {
				override async getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo> {
					return { trusted: await trust(), uri };
				}
			}(),
		));
		const workspaceUri = URI.file('/project');
		const target = await connector.createConnection(workspaceUri, 'devcontainer:project', CancellationToken.None);
		store.add(target.transportDisposable!);
		const first = store.add(target.transportFactory());
		assert.ok(isClientTransport(first));
		await first.connect();
		// For example, in Manage Workspace Trust, while the session stays open.
		trust = async () => false;
		const reconnected = store.add(target.transportFactory());
		assert.ok(isClientTransport(reconnected));
		const outcome = (error: unknown) => isCancellationError(error) ? 'cancelled' : error instanceof NonReconnectableTransportError ? `nonReconnectable: ${error.message}` : String(error);
		const reconnect = await reconnected.connect().then(() => 'connected', outcome);
		const connect = await connector.createConnection(workspaceUri, 'devcontainer:project', CancellationToken.None).then(() => 'connected', outcome);
		const lookupStarted = new DeferredPromise<void>();
		const lookup = new DeferredPromise<boolean>();
		trust = () => {
			lookupStarted.complete();
			return lookup.p;
		};
		const tokenSource = store.add(new CancellationTokenSource());
		const cancelling = connector.createConnection(workspaceUri, 'devcontainer:project', tokenSource.token).then(() => 'connected', outcome);
		await lookupStarted.p;
		tokenSource.cancel();
		await lookup.complete(true);
		assert.deepStrictEqual({
			reconnect,
			connect,
			cancelled: await cancelling,
			// None of them starts the container, which could run the host's initializeCommand.
			connects: connects.length,
		}, {
			reconnect: 'nonReconnectable: Cannot connect to the Dev Container of \'project\' because its folder is not trusted.',
			connect: 'nonReconnectable: Cannot connect to the Dev Container of \'project\' because its folder is not trusted.',
			cancelled: 'cancelled',
			connects: 1,
		});
	});

	test('reports why preparing the first attempt failed, or that it was cancelled, without connecting', async () => {
		const run = async (available: DevContainerEngine[], setting: string, engine?: DevContainerEngine) => {
			const configs: IDevContainerAgentHostConfig[] = [];
			const events: Array<{ eventName: string; data: unknown }> = [];
			const tokenSource = store.add(new CancellationTokenSource());
			const service = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = Event.None;
				override readonly onDidChangeSandboxSupport = Event.None;
				override readonly onDidReportUserState = Event.None;
				override readonly onDidFailConnect = Event.None;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override async getEngines(): Promise<IDevContainerEngines> { return { available }; }
				override async connect(config: IDevContainerAgentHostConfig) {
					configs.push(config);
					return { connectionId: config.connectionId, address: 'devcontainer:project', name: config.name, remoteWorkspaceFolder: '/workspaces/project' };
				}
				override async disconnect() { }
			}();
			const connector = store.add(new DevContainerAgentHostConnector(
				new class extends mock<ISharedProcessService>() {
					override getChannel(): IChannel {
						const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
						return {
							listen: (event, arg) => channel.listen('', event, arg),
							call: (command, arg) => channel.call('', command, arg),
						};
					}
				}(),
				store.add(new TestInstantiationService()),
				store.add(new NullLogService()),
				new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerEngineSettingId]: setting }),
				new class extends mock<IEnvironmentService>() { }(),
				new class extends mock<IOutputService>() {
					override getChannel() {
						return new class extends mock<IOutputChannel>() { override append() { } }();
					}
					override async showChannel(): Promise<void> { }
				}(),
				new class extends mock<IFileService>() { override async exists() { return true; } }(),
				new class extends mock<IRemoteAgentHostService>() { }(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IRequestService>() { }(),
				new class extends mock<ITelemetryService>() {
					override publicLog2(eventName: string, data?: ITelemetryData): void {
						const { success, cancelled, reconnect, engine, failureStage, failureCause } = data as Record<string, unknown>;
						events.push({ eventName, data: { success, cancelled, reconnect, engine, failureStage, failureCause } });
					}
				}(),
				new class extends mock<IQuickInputService>() {
					override async pick<T extends IQuickPickItem>(items: T[]): Promise<T | undefined> {
						// The connection is cancelled while the user picks the engine.
						tokenSource.cancel();
						return items[0];
					}
				}(),
				assignmentService,
				workspaceTrustManagementService,
			));
			const error = await connector.createConnection(URI.file('/project'), 'devcontainer:project', tokenSource.token, { resume: true, ...(engine ? { engine } : {}) })
				.then(() => undefined, error => isCancellationError(error) ? 'cancelled' : String(error));
			return { error, connects: configs.length, events };
		};
		const eventName = 'vscodeAgents.devContainer/connect';
		assert.deepStrictEqual({
			requestedUnavailable: await run(['docker'], 'docker', 'wslc'),
			cancelledWhilePicking: await run(['docker', 'wslc'], 'ask'),
		}, {
			requestedUnavailable: {
				error: 'Error: WSL containers (wslc) are not available on the machine that runs this Dev Container.',
				connects: 0,
				events: [{ eventName, data: { success: false, cancelled: false, reconnect: false, engine: 'wslc', failureStage: 'prepare', failureCause: 'engineUnavailable' } }],
			},
			cancelledWhilePicking: {
				error: 'cancelled',
				connects: 0,
				events: [{ eventName, data: { success: false, cancelled: true, reconnect: false, engine: 'docker', failureStage: undefined, failureCause: undefined } }],
			},
		});
	});

	test('sample setting is application scoped, experiment controlled, and off by default', () => {
		assert.deepStrictEqual({
			scope: devContainerSamplesProperty.scope,
			default: devContainerSamplesProperty.default,
			tags: devContainerSamplesProperty.tags,
			experiment: devContainerSamplesProperty.experiment,
		}, {
			scope: ConfigurationScope.APPLICATION,
			default: false,
			tags: ['onExP'],
			experiment: { mode: 'auto' },
		});
	});

	test('routes sample lifecycle with a sample identity and reconnects after the picker opt-in is disabled', async () => {
		const configs: IDevContainerAgentHostConfig[] = [];
		const lifecycle: (string | IDevContainerSampleSource)[] = [];
		const repository = { repositoryPath: 'https://github.com/Microsoft/vscode-remote-try-go', volumeName: 'sample-volume', folder: 'vscode-remote-try-go' };
		const configuration = new TestConfigurationService({
			[DevContainerSamplesEnabledSettingId]: true,
			[DevContainerAgentHostEnabledSettingId]: true,
			[RemoteAgentHostsEnabledSettingId]: true,
		});
		const service = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidChangeSandboxSupport = Event.None;
			override readonly onDidReportUserState = Event.None;
			override readonly onDidFailConnect = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async isDockerAvailable() { return true; }
			override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
			override async connect(config: IDevContainerAgentHostConfig) {
				configs.push(config);
				return { connectionId: config.connectionId, address: 'devcontainer:sample', name: config.name, remoteWorkspaceFolder: '/workspaces/vscode-remote-try-go', repository };
			}
			override async disconnect() { }
			override async stopContainer(source: string | IDevContainerSampleSource) { lifecycle.push(source); return true; }
			override async removeContainer(source: string | IDevContainerSampleSource) { lifecycle.push(source); return true; }
		}();
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					const channel = ProxyChannel.fromService(service, store.add(new DisposableStore()), { unbufferedEvents: ['onDidChangeSandboxSupport', 'onDidReportUserState'] });
					return {
						listen: (event, arg) => channel.listen(undefined, event, arg),
						call: (command, arg) => channel.call(undefined, command, arg),
					};
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			configuration,
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
			}(),
			new class extends mock<IFileService>() {
				override async exists(): Promise<never> { throw new Error('Samples do not have a host path'); }
			}(),
			new class extends mock<IRemoteAgentHostService>() { }(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { override async loadCertificates(): Promise<string[]> { return ['CLIENT CA']; } }(),
			NullTelemetryService,
			quickInputService,
			assignmentService,
			workspaceTrustManagementService,
		));
		const source = devContainerSampleUri(devContainerSamples[0]);
		await connector.isAvailable(source);
		const beforeConnect = configs.length;
		const target = await connector.createConnection(source, 'devcontainer:sample', CancellationToken.None);
		store.add(target.transportDisposable!);
		await configuration.setUserConfiguration(DevContainerSamplesEnabledSettingId, false);
		const selectableAfterOptOut = await connector.isAvailable(source);
		const reconnected = await connector.createConnection(source, 'devcontainer:sample', CancellationToken.None, { resume: false });
		store.add(reconnected.transportDisposable!);
		await configuration.setUserConfiguration('chat.disableAIFeatures', true);
		await assert.rejects(connector.createConnection(source, 'devcontainer:sample', CancellationToken.None), /AI features are disabled/);
		await connector.stopContainer(source);
		await connector.removeContainer(source);
		assert.deepStrictEqual({
			beforeConnect,
			selectableAfterOptOut,
			configs: configs.map(config => hasKey(config, { sampleId: true }) ? { sampleId: config.sampleId, resume: config.resume } : config),
			lifecycle,
			repository: target.repository,
			hostWorkspaceFolder: target.hostWorkspaceFolder,
			workspace: target.workspaceUri.path,
		}, {
			beforeConnect: 0,
			selectableAfterOptOut: false,
			configs: [{ sampleId: 'go', resume: true }, { sampleId: 'go', resume: false }],
			lifecycle: [{ sampleId: 'go' }, { sampleId: 'go' }],
			repository,
			hostWorkspaceFolder: undefined,
			workspace: '/workspaces/vscode-remote-try-go',
		});
	});

	test('routes Dev Container environments on this computer to the local service without a source host', async () => {
		const configs: IDevContainerAgentHostConfig[] = [];
		const removed: DevContainerAgentHostSource[] = [];
		const output: string[] = [];
		const displayNames = new Map<string, string>();
		const configuration = new TestConfigurationService({
			[DevContainerEnvironmentsEnabledSettingId]: true,
			[DevContainerAgentHostEnabledSettingId]: true,
			[RemoteAgentHostsEnabledSettingId]: true,
			[DevContainerStateVolumeEnabledSettingId]: true,
		});
		const service = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidChangeSandboxSupport = Event.None;
			override readonly onDidReportUserState = Event.None;
			override readonly onDidFailConnect = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async isDockerAvailable() { return true; }
			override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
			override async connect(config: IDevContainerAgentHostConfig) {
				configs.push(config);
				return { connectionId: config.connectionId, address: 'devcontainer:environment', name: config.name, remoteWorkspaceFolder: '/workspaces' };
			}
			override async disconnect() { }
			override async removeContainer(source: DevContainerAgentHostSource) { removed.push(source); return true; }
		}();
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					const channel = ProxyChannel.fromService(service, store.add(new DisposableStore()), { unbufferedEvents: ['onDidChangeSandboxSupport', 'onDidReportUserState'] });
					return {
						listen: (event, arg) => channel.listen(undefined, event, arg),
						call: (command, arg) => channel.call(undefined, command, arg),
					};
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			configuration,
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append(value: string) { output.push(value); } }();
				}
			}(),
			new class extends mock<IFileService>() {
				override async exists(): Promise<never> { throw new Error('Environments do not have a host path'); }
			}(),
			new class extends mock<IRemoteAgentHostService>() {
				override readonly configuredEntries = [];
				override getDisplayNameOverride(address: string) { return displayNames.get(address); }
			}(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { }(),
			NullTelemetryService,
			quickInputService,
			assignmentService,
			workspaceTrustManagementService,
		));
		const source = localDevContainerEnvironmentUri('environment');
		const available = await connector.isAvailable(source);
		const connect = async () => {
			const target = await connector.createConnection(source, 'devcontainer:environment', CancellationToken.None, { resume: true, name: 'Dev Container 2' });
			store.add(target.transportDisposable!);
			return target;
		};
		const target = await connect();
		const relay = async () => {
			const transport = store.add(target.transportFactory());
			assert.ok(isClientTransport(transport));
			await transport.connect();
		};
		await relay();
		await relay();
		// A rename in Remote Environments names the environment on the host from its next relay or connection on.
		displayNames.set('devcontainer:environment', 'Renamed');
		await relay();
		const renamed = await connect();
		// A rename the host would reject falls back to the environment's name rather than blocking the connection.
		displayNames.set('devcontainer:environment', 'Invalid\0');
		const invalid = await connect();
		await connector.removeContainer(source);
		await configuration.setUserConfiguration(DevContainerEnvironmentsEnabledSettingId, false);
		assert.deepStrictEqual({
			available,
			availableWhenDisabled: await connector.isAvailable(source),
			localDocker: await connector.isLocalContainerEngineAvailable(),
			configs: configs.map(config => hasKey(config, { environmentId: true }) ? { environmentId: config.environmentId, image: config.image, name: config.name, persistUserState: config.persistUserState } : config),
			headings: output.filter(value => value.includes('Starting')).map(value => value.trim()),
			connectionNames: [target.name, renamed.name, invalid.name],
			removed,
			workspace: target.workspaceUri.path,
		}, {
			available: true,
			availableWhenDisabled: false,
			localDocker: true,
			// Named after the environment, so environments on the same host can be told apart.
			configs: [
				{ environmentId: 'environment', image: devContainerEnvironmentImage, name: 'Dev Container 2', persistUserState: true },
				{ environmentId: 'environment', image: devContainerEnvironmentImage, name: 'Dev Container 2', persistUserState: true },
				{ environmentId: 'environment', image: devContainerEnvironmentImage, name: 'Renamed', persistUserState: true },
				{ environmentId: 'environment', image: devContainerEnvironmentImage, name: 'Renamed', persistUserState: true },
				{ environmentId: 'environment', image: devContainerEnvironmentImage, name: 'Dev Container 2', persistUserState: true },
			],
			// A relay reconnect gets a heading of its own only after a rename.
			headings: ['--- Starting Dev Container for Dev Container 2 ---', '--- Starting Dev Container for Renamed ---', '--- Starting Dev Container for Renamed ---', '--- Starting Dev Container for Dev Container 2 ---'],
			// The rename applies on top as the address's display name, so clearing it restores the environment's name.
			connectionNames: ['Dev Container 2', 'Dev Container 2', 'Dev Container 2'],
			removed: [{ environmentId: 'environment' }],
			workspace: '/workspaces',
		});
	});

	/** A connector whose shared process answers only the environment volume lookup, for environments on a remote host. */
	function createEnvironmentConnector(entry: IRemoteAgentHostEntry, hasEnvironmentVolume: (environmentId: string) => Promise<boolean>): DevContainerAgentHostConnector {
		const remoteService = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
			override async connect(config: IDevContainerAgentHostConfig) {
				return { connectionId: config.connectionId, address: 'devcontainer:environment', name: config.name, remoteWorkspaceFolder: '/workspaces/ubuntu' };
			}
			override async disconnect() { }
		}();
		const connection = new class extends mock<IAgentConnection>() {
			override readonly initializeResult = constObservable({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: getAgentHostExtensionInitializeResultMeta(true, true) });
			override readonly devContainerService = remoteService;
		}();
		return store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					return new class extends mock<IChannel>() {
						override async call<T>(command: string, arg?: unknown): Promise<T> {
							if (command !== 'hasEnvironmentVolume' || !Array.isArray(arg)) {
								throw new Error(`Must not run ${command} locally`);
							}
							return hasEnvironmentVolume(arg[0]) as Promise<T>;
						}
					}();
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [DevContainerEnvironmentsEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true }),
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
			}(),
			new class extends mock<IFileService>() { }(),
			new class extends mock<IRemoteAgentHostService>() {
				override readonly configuredEntries = [entry];
				override getConnection(): IAgentConnection { return connection; }
				override getDisplayNameOverride() { return undefined; }
			}(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { }(),
			NullTelemetryService,
			quickInputService,
			assignmentService,
			workspaceTrustManagementService,
		));
	}

	const wslEntry = { name: 'Ubuntu', connection: { type: RemoteAgentHostEntryType.WSL, address: 'wsl:Ubuntu', distro: 'Ubuntu' } } satisfies IRemoteAgentHostEntry;

	for (const [entry, localVolume] of [
		[wslEntry, true],
		[wslEntry, false],
		[{ name: 'Build', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build', hostName: 'build' } }, true],
	] satisfies [IRemoteAgentHostEntry, boolean][]) {
		test(`tells whether this computer's Docker engine has the volume of an environment on a ${entry.connection.type} host (${localVolume ? 'shared' : 'separate'} engine)`, async () => {
			const asked: string[] = [];
			const connector = createEnvironmentConnector(entry, async environmentId => {
				asked.push(environmentId);
				return localVolume;
			});
			const target = await connector.createConnection(devContainerEnvironmentUri(agentHostAuthority(getEntryAddress(entry)), 'environment'), 'devcontainer:environment', CancellationToken.None);
			target.transportDisposable?.dispose();
			await Promise.resolve();
			// Only an environment on WSL needs this computer's engine to open its volume in VS Code.
			const wsl = entry.connection.type === RemoteAgentHostEntryType.WSL;
			assert.deepStrictEqual({ volumeOnLocalDockerEngine: target.volumeOnLocalDockerEngine, asked }, {
				volumeOnLocalDockerEngine: wsl ? localVolume : undefined,
				asked: wsl ? ['environment'] : [],
			});
		});
	}

	test('connects an environment on WSL despite a stalled volume lookup, and cancels it with the connection', () => runWithFakedTimers({}, async () => {
		const source = devContainerEnvironmentUri(agentHostAuthority(getEntryAddress(wslEntry)), 'environment');
		const stalled = createEnvironmentConnector(wslEntry, () => new Promise<boolean>(() => { }));
		const timedOut = await stalled.createConnection(source, 'devcontainer:environment', CancellationToken.None);
		timedOut.transportDisposable?.dispose();
		await Promise.resolve();
		const tokenSource = new CancellationTokenSource();
		const cancelledDuringLookup = createEnvironmentConnector(wslEntry, () => {
			tokenSource.cancel();
			return new Promise<boolean>(() => { });
		});
		const cancelled = await cancelledDuringLookup.createConnection(source, 'devcontainer:environment', tokenSource.token).then(() => 'connected', error => isCancellationError(error) ? 'cancelled' : String(error));
		tokenSource.dispose();
		assert.deepStrictEqual({ timedOut: timedOut.volumeOnLocalDockerEngine, cancelled }, { timedOut: false, cancelled: 'cancelled' });
	}));

	for (const remote of [false, true]) {
		test(`publishes observed support before a failed connection (remote facade: ${remote})`, async () => {
			const support = store.add(new Emitter<{ connectionId: string; supported: boolean }>());
			const main = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = Event.None;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override readonly onDidChangeSandboxSupport = support.event;
				override readonly onDidReportUserState = Event.None;
				override readonly onDidFailConnect = Event.None;
				override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
				override async connect(config: IDevContainerAgentHostConfig): Promise<never> {
					support.fire({ connectionId: config.connectionId, supported: false });
					throw new Error('Unsupported sandbox startup');
				}
				override async disconnect(): Promise<void> { }
			}();
			const service = remote ? store.add(new RemoteDevContainerService(async () => main, new NullLogService())) : main;
			const channel = ProxyChannel.fromService(service, store.add(new DisposableStore()), { unbufferedEvents: ['onDidChangeSandboxSupport', 'onDidReportUserState'] });
			const connector = store.add(new DevContainerAgentHostConnector(
				new class extends mock<ISharedProcessService>() {
					override getChannel(): IChannel {
						return {
							listen: (event, arg) => channel.listen(undefined, event, arg),
							call: (command, arg) => channel.call(undefined, command, arg),
						};
					}
				}(),
				store.add(new TestInstantiationService()),
				new NullLogService(),
				new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true }),
				new class extends mock<IEnvironmentService>() { }(),
				new class extends mock<IOutputService>() {
					override getChannel() { return new class extends mock<IOutputChannel>() { override append() { } }(); }
					override async showChannel(): Promise<void> { }
				}(),
				new class extends mock<IFileService>() { }(),
				new class extends mock<IRemoteAgentHostService>() { }(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IRequestService>() { override async loadCertificates(): Promise<string[]> { return ['CLIENT CA']; } }(),
				NullTelemetryService,
				quickInputService,
				assignmentService,
				workspaceTrustManagementService,
			));
			const workspace = URI.file('/unsupported-project');
			const observed: { workspace: string; supported: boolean }[] = [];
			store.add(connector.onDidChangeSandboxSupport(event => observed.push({ workspace: event.workspaceUri.toString(), supported: event.supported })));
			await assert.rejects(connector.createConnection(workspace, 'devcontainer:unsupported', CancellationToken.None, { resume: true, sandboxEnabled: true }), /Unsupported sandbox startup/);
			assert.deepStrictEqual(observed, [{ workspace: workspace.toString(), supported: false }]);
		});

		test(`logs user state reports before a failed connection (remote facade: ${remote})`, async () => {
			const userState = store.add(new Emitter<IDevContainerAgentHostUserStateReport>());
			const connectFailure = store.add(new Emitter<IDevContainerAgentHostConnectFailure>());
			const configs: IDevContainerAgentHostConfig[] = [];
			const main = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = Event.None;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override readonly onDidChangeSandboxSupport = Event.None;
				override readonly onDidReportUserState = userState.event;
				override readonly onDidFailConnect = connectFailure.event;
				override async getEngines(): Promise<IDevContainerEngines> { return { available: ['docker'] }; }
				override async connect(config: IDevContainerAgentHostConfig): Promise<never> {
					configs.push(config);
					if (configs.length > 2) {
						connectFailure.fire({ connectionId: config.connectionId, stage: 'agentHostStart', cause: 'cliInstall', cliInstallStep: 'localDownload' });
						throw new Error('CLI download failed');
					}
					if (configs.length > 1) {
						connectFailure.fire({ connectionId: config.connectionId, stage: 'up', cause: 'config', configCause: 'serviceNotFound' });
						throw new Error('Service not found');
					}
					userState.fire({ connectionId: 'other', stage: 'mount', outcome: 'added' });
					userState.fire({ connectionId: config.connectionId, stage: 'mount', outcome: 'added', target: 'workspaces' });
					userState.fire({ connectionId: config.connectionId, stage: 'up', outcome: 'failed', reason: 'exitCode', exitCode: 1, errorCause: 'duplicateMount', lifecycleInUp: false });
					userState.fire({ connectionId: config.connectionId, stage: 'link', outcome: 'failed', reason: 'script', step: 'folders', exitCode: 1, target: 'workspaces', movedFolders: 1, skippedFolders: 2, skipReasons: 'mounted,symlink', scriptUser: 'root', capChown: true, capDacReadSearch: false, stateOwner: 'user', capDropChown: false, runtime: 'runc', errorMessage: 'Cannot link user state (exit 1):' });
					connectFailure.fire({ connectionId: 'other', stage: 'up', cause: 'daemon' });
					connectFailure.fire({ connectionId: config.connectionId, stage: 'link', cause: 'containerCommand' });
					throw new Error('Lifecycle failed');
				}
				override async disconnect(): Promise<void> { }
			}();
			const service = remote ? store.add(new RemoteDevContainerService(async () => main, new NullLogService())) : main;
			const channel = createDevContainerAgentHostChannel(service, store.add(new DisposableStore()));
			const events: Array<{ eventName: string; data: ITelemetryData | undefined }> = [];
			const connector = store.add(new DevContainerAgentHostConnector(
				new class extends mock<ISharedProcessService>() {
					override getChannel(): IChannel {
						return {
							listen: (event, arg) => channel.listen('', event, arg),
							call: (command, arg) => channel.call('', command, arg),
						};
					}
				}(),
				store.add(new TestInstantiationService()),
				new NullLogService(),
				new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerStateVolumeEnabledSettingId]: true }),
				new class extends mock<IEnvironmentService>() { }(),
				new class extends mock<IOutputService>() {
					override getChannel() { return new class extends mock<IOutputChannel>() { override append() { } }(); }
					override async showChannel(): Promise<void> { }
				}(),
				new class extends mock<IFileService>() { }(),
				new class extends mock<IRemoteAgentHostService>() { }(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IRequestService>() { }(),
				new class extends mock<ITelemetryService>() {
					override publicLog2(eventName: string, data?: ITelemetryData): void {
						if (eventName === 'vscodeAgents.devContainer/connect') {
							const { durationMs, ...rest } = data as { durationMs: unknown };
							assert.strictEqual(typeof durationMs, 'number');
							events.push({ eventName, data: rest });
						} else {
							events.push({ eventName, data });
						}
					}
				}(),
				quickInputService,
				assignmentService,
				workspaceTrustManagementService,
			));
			await assert.rejects(connector.createConnection(URI.file('/project'), 'devcontainer:project', CancellationToken.None), /Lifecycle failed/);
			await assert.rejects(connector.createConnection(URI.file('/project'), 'devcontainer:project', CancellationToken.None), /Service not found/);
			await assert.rejects(connector.createConnection(URI.file('/project'), 'devcontainer:project', CancellationToken.None), /CLI download failed/);
			const unset = { reason: undefined, errorCause: undefined, lifecycleInUp: undefined, step: undefined, target: undefined, skipReasons: undefined, exitCode: undefined, restoredFolders: undefined, movedFolders: undefined, createdFolders: undefined, existingFolders: undefined, skippedFolders: undefined, scriptUser: undefined, capChown: undefined, capDacOverride: undefined, capDacReadSearch: undefined, capFowner: undefined, stateOwner: undefined, volumeOwner: undefined, capDropChown: undefined, privileged: undefined, usernsMode: undefined, readonlyRootfs: undefined, runtime: undefined, errorMessage: undefined, enabled: true, sample: false, remote: false };
			const failed = { success: false, cancelled: false, reconnect: false, source: 'folder', initiation: 'user', hostKind: 'local', stateVolume: true, stateVolumeSource: 'setting', credentialForwarding: true, sandboxed: false, sample: false, remote: false, engine: 'docker', engineErrorCode: undefined, failureCliInstallStep: undefined };
			assert.deepStrictEqual({ persistUserState: configs.map(config => config.persistUserState), events }, {
				persistUserState: [true, true, true],
				events: [
					{ eventName: 'vscodeAgents.devContainer/stateVolume', data: { ...unset, stage: 'mount', outcome: 'added', target: 'workspaces' } },
					{ eventName: 'vscodeAgents.devContainer/stateVolume', data: { ...unset, stage: 'up', outcome: 'failed', reason: 'exitCode', exitCode: 1, errorCause: 'duplicateMount', lifecycleInUp: false } },
					{ eventName: 'vscodeAgents.devContainer/stateVolume', data: { ...unset, stage: 'link', outcome: 'failed', reason: 'script', step: 'folders', exitCode: 1, target: 'workspaces', movedFolders: 1, skippedFolders: 2, skipReasons: 'mounted,symlink', scriptUser: 'root', capChown: true, capDacReadSearch: false, stateOwner: 'user', capDropChown: false, runtime: 'runc', errorMessage: 'Cannot link user state (exit 1):' } },
					{ eventName: 'vscodeAgents.devContainer/connect', data: { ...failed, failureStage: 'link', failureCause: 'containerCommand', failureConfigCause: undefined } },
					{ eventName: 'vscodeAgents.devContainer/connect', data: { ...failed, failureStage: 'up', failureCause: 'config', failureConfigCause: 'serviceNotFound' } },
					{ eventName: 'vscodeAgents.devContainer/connect', data: { ...failed, failureStage: 'agentHostStart', failureCause: 'cliInstall', failureConfigCause: undefined, failureCliInstallStep: 'localDownload' } },
				],
			});
		});
	}

	test('sample availability requires its setting and Docker without reading a host workspace', async () => {
		let dockerChecks = 0;
		const fileService = new class extends mock<IFileService>() {
			override async exists(): Promise<never> { throw new Error('Samples have no host folder'); }
		}();
		const mainService = new class extends mock<IDevContainerAgentHostMainService>() {
			override async isDockerAvailable(): Promise<boolean> { dockerChecks++; return true; }
		}();
		const check = (enabled: boolean, hidden = false) => isDevContainerWorkspaceAvailable(
			devContainerSampleUri(devContainerSamples[0]), fileService, mainService,
			new TestConfigurationService({
				[DevContainerSamplesEnabledSettingId]: enabled,
				[DevContainerAgentHostEnabledSettingId]: true,
				[RemoteAgentHostsEnabledSettingId]: true,
				'chat.disableAIFeatures': hidden,
			}),
		);
		assert.deepStrictEqual({
			disabled: await check(false),
			enabled: await check(true),
			hidden: await check(true, true),
			dockerChecks,
		}, { disabled: false, enabled: true, hidden: false, dockerChecks: 1 });
	});

	test('requires Docker and a default Dev Container configuration', async () => {
		const workspaceUri = URI.file('/workspace');
		const check = (existingPaths: readonly string[], dockerAvailable: boolean, devContainerAgentHostsEnabled = true, remoteAgentHostsEnabled = true, uri = workspaceUri) => {
			const fileService = new class extends mock<IFileService>() {
				override async exists(resource: URI): Promise<boolean> {
					return existingPaths.includes(resource.path);
				}
			}();
			const mainService = new class extends mock<IDevContainerAgentHostMainService>() {
				override async isDockerAvailable(): Promise<boolean> {
					return dockerAvailable;
				}
			}();
			const configurationService = new TestConfigurationService({
				[DevContainerAgentHostEnabledSettingId]: devContainerAgentHostsEnabled,
				[RemoteAgentHostsEnabledSettingId]: remoteAgentHostsEnabled,
			});
			return isDevContainerWorkspaceAvailable(uri, fileService, mainService, configurationService);
		};

		assert.deepStrictEqual({
			nestedConfig: await check(['/workspace/.devcontainer/devcontainer.json'], true),
			rootConfig: await check(['/workspace/.devcontainer.json'], true),
			noDocker: await check(['/workspace/.devcontainer/devcontainer.json'], false),
			noConfig: await check([], true),
			devContainerAgentHostsDisabled: await check(['/workspace/.devcontainer/devcontainer.json'], true, false),
			remoteAgentHostsDisabled: await check(['/workspace/.devcontainer/devcontainer.json'], true, true, false),
			nonFileWorkspace: await check(['/workspace/.devcontainer/devcontainer.json'], true, true, true, URI.parse('vscode-remote://host/workspace')),
		}, {
			nestedConfig: true,
			rootConfig: true,
			noDocker: false,
			noConfig: false,
			devContainerAgentHostsDisabled: false,
			remoteAgentHostsDisabled: false,
			nonFileWorkspace: false,
		});
	});

	test('reports Docker independently from the Dev Container folder count', async () => {
		const existingPaths = new Set([
			'/first/.devcontainer/devcontainer.json',
			'/third/.devcontainer.json',
		]);
		const fileService = new class extends mock<IFileService>() {
			override async exists(resource: URI): Promise<boolean> {
				return existingPaths.has(resource.path);
			}
		}();
		const mainService = new class extends mock<IDevContainerAgentHostMainService>() {
			override async isDockerAvailable(): Promise<boolean> {
				return false;
			}
		}();

		assert.deepStrictEqual(
			await getDevContainerEnvironment(
				[URI.file('/first'), URI.file('/second'), URI.file('/third')],
				fileService,
				mainService,
			),
			{
				dockerAvailable: false,
				wslcAvailable: false,
				appleContainerAvailable: false,
				devContainerFolderCount: 2,
			},
		);
	});

	test('does not start a remote container after cancellation while reconnecting the source host', async () => {
		const source = new DeferredPromise<IDevContainerAgentHostMainService>();
		const service = store.add(new RemoteDevContainerService(() => source.p, store.add(new NullLogService())));
		const connecting = service.connect({ connectionId: 'cancelled', workspaceFolder: '/project', name: 'Project' });
		const rejected = assert.rejects(connecting, /Canceled/);
		await service.disconnect('cancelled');
		await source.complete(new class extends mock<IDevContainerAgentHostMainService>() {
			override async connect(): Promise<never> { throw new Error('Must not start a cancelled container'); }
		}());
		await rejected;
	});

	test('reports failures to reach the remote host, unless the connection was cancelled', async () => {
		let attempts = 0;
		const service = store.add(new RemoteDevContainerService(token => ++attempts === 1
			? Promise.reject(new Error('Could not connect to the SSH host'))
			: new Promise<never>((_, reject) => store.add(token.onCancellationRequested(() => reject(new Error('Connection closed'))))), store.add(new NullLogService())));
		const failures: IDevContainerAgentHostConnectFailure[] = [];
		store.add(service.onDidFailConnect(failure => failures.push(failure)));
		await assert.rejects(service.connect({ connectionId: 'unreachable', workspaceFolder: '/project', name: 'Project' }), /Could not connect to the SSH host/);
		const cancelled = assert.rejects(service.connect({ connectionId: 'cancelled', workspaceFolder: '/project', name: 'Project' }), /Connection closed/);
		await service.disconnect('cancelled');
		await cancelled;
		assert.deepStrictEqual(failures, [{ connectionId: 'unreachable', stage: 'host', cause: 'hostConnection' }]);
	});

	test('reports why the first attempt failed to reach the host of a remote container, unless it was cancelled, and how it started', async () => {
		const entry: IRemoteAgentHostEntry = { name: 'SSH Host', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:server', hostName: 'server' } };
		const workspaceUri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(getEntryAddress(entry)), path: '/remote/project' });
		const events: unknown[] = [];
		let connection: IAgentConnection | undefined;
		let waitForConnection: () => Promise<never> = () => Promise.reject(new Error('Could not connect to the SSH host'));
		const connector = store.add(new DevContainerAgentHostConnector(
			new class extends mock<ISharedProcessService>() {
				override getChannel(): IChannel {
					return new class extends mock<IChannel>() {
						override async call<T>(): Promise<T> { throw new Error('Must not run Docker locally'); }
					}();
				}
			}(),
			store.add(new TestInstantiationService()),
			store.add(new NullLogService()),
			new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true }),
			new class extends mock<IEnvironmentService>() { }(),
			new class extends mock<IOutputService>() {
				override getChannel() {
					return new class extends mock<IOutputChannel>() { override append() { } }();
				}
				override async showChannel(): Promise<void> { }
			}(),
			new class extends mock<IFileService>() { }(),
			new class extends mock<IRemoteAgentHostService>() {
				override readonly configuredEntries = [entry];
				override getConnection() { return connection; }
				override reconnect(): void { }
				override waitForConnection() { return waitForConnection(); }
			}(),
			new class extends mock<ISessionsProvidersService>() { override getProviders() { return []; } }(),
			new class extends mock<IRequestService>() { }(),
			new class extends mock<ITelemetryService>() {
				override publicLog2(eventName: string, data?: ITelemetryData): void {
					const { success, cancelled, reconnect, source, initiation, hostKind, remote, failureStage, failureCause } = data as Record<string, unknown>;
					events.push({ eventName, success, cancelled, reconnect, source, initiation, hostKind, remote, failureStage, failureCause });
				}
			}(),
			quickInputService,
			assignmentService,
			workspaceTrustManagementService,
		));

		await assert.rejects(connector.createConnection(workspaceUri, 'devcontainer:test', CancellationToken.None), /Could not connect to the SSH host/);
		waitForConnection = () => Promise.reject(new NonReconnectableTransportError('Permission denied', AgentHostTransportFailureReason.SSHAuthenticationFailed));
		// For example, rebuilding the connection without user action.
		await assert.rejects(connector.createConnection(workspaceUri, 'devcontainer:test', CancellationToken.None, { resume: false, automatic: true }), /Permission denied/);
		connection = new class extends mock<IAgentConnection>() {
			override get initializeResult() {
				return constObservable({ _meta: {} } as ReturnType<IAgentConnection['initializeResult']['get']>);
			}
		}();
		await assert.rejects(connector.createConnection(workspaceUri, 'devcontainer:test', CancellationToken.None), /does not support Dev Container sessions/);
		connection = undefined;
		const tokenSource = store.add(new CancellationTokenSource());
		waitForConnection = () => {
			tokenSource.cancel();
			return Promise.reject(new Error('Connection closed'));
		};
		await assert.rejects(connector.createConnection(workspaceUri, 'devcontainer:test', tokenSource.token), /Connection closed/);
		const failed = { eventName: 'vscodeAgents.devContainer/connect', success: false, cancelled: false, reconnect: false, source: 'folder', initiation: 'user', hostKind: 'ssh', remote: true, failureStage: 'host' };
		assert.deepStrictEqual(events, [
			{ ...failed, failureCause: 'hostConnection' },
			{ ...failed, initiation: 'automatic', failureCause: 'hostAuthentication' },
			{ ...failed, failureCause: 'hostUnsupported' },
			{ ...failed, cancelled: true, failureStage: undefined, failureCause: undefined },
		]);
	});

	test('a stale failed connection does not disconnect its same-ID replacement', async () => {
		const firstSource = new DeferredPromise<IDevContainerAgentHostMainService>();
		const replacementSource = new DeferredPromise<IDevContainerAgentHostMainService>();
		const replacementStarted = new DeferredPromise<void>();
		let resolveCalls = 0;
		const relay = store.add(new RemoteDevContainerService(() => {
			if (++resolveCalls === 1) {
				return firstSource.p;
			}
			void replacementStarted.complete();
			return replacementSource.p;
		}, store.add(new NullLogService())));
		const config = { connectionId: 'shared', workspaceFolder: '/project', name: 'Project' };
		const first = relay.connect(config);
		const firstRejected = assert.rejects(first, /Canceled/);
		const replacement = relay.connect(config);
		await replacementStarted.p;

		const calls: string[] = [];
		const source = new class extends mock<IDevContainerAgentHostMainService>() {
			override readonly onDidOutput = Event.None;
			override readonly onDidRelayMessage = Event.None;
			override readonly onDidRelayActivity = Event.None;
			override readonly onDidRelayClose = Event.None;
			override readonly onDidCloseConnection = Event.None;
			override async connect(config: IDevContainerAgentHostConfig) {
				calls.push(`connect:${config.connectionId}`);
				return { ...config, address: 'devcontainer:replacement', remoteWorkspaceFolder: '/workspaces/project' };
			}
			override async relaySend(id: string, message: string): Promise<void> { calls.push(`send:${id}:${message}`); }
			override async disconnect(id: string): Promise<void> { calls.push(`disconnect:${id}`); }
		}();
		await firstSource.complete(source);
		await firstRejected;
		await replacementSource.complete(source);
		const result = await replacement;
		await relay.relaySend(config.connectionId, 'message');
		await relay.disconnect(config.connectionId);
		assert.deepStrictEqual({ address: result.address, calls }, {
			address: 'devcontainer:replacement',
			calls: ['connect:shared', 'send:shared:message', 'disconnect:shared'],
		});
	});

	test('rebinds remote relays and output when the source client is replaced', async () => {
		const disconnected: string[] = [];
		const createSource = () => {
			const output = store.add(new Emitter<{ connectionId: string; data: string }>());
			const service = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = output.event;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override async connect(config: IDevContainerAgentHostConfig) {
					return { ...config, address: 'devcontainer:container', remoteWorkspaceFolder: '/workspaces/project' };
				}
				override async disconnect(id: string): Promise<void> { disconnected.push(id); }
			}();
			return { output, service };
		};
		const first = createSource();
		const second = createSource();
		let current = first;
		const relay = store.add(new RemoteDevContainerService(async () => current.service, store.add(new NullLogService())));
		const output: string[] = [];
		store.add(relay.onDidOutput(event => output.push(event.data)));
		await relay.connect({ connectionId: 'first', workspaceFolder: '/project', name: 'Project' });
		first.output.fire({ connectionId: 'first', data: 'first source' });
		first.output.fire({ connectionId: 'unrelated', data: 'unrelated connection' });
		await relay.disconnect('first');
		current = second;
		await relay.connect({ connectionId: 'second', workspaceFolder: '/project', name: 'Project' });
		first.output.fire({ connectionId: 'first', data: 'stale source' });
		second.output.fire({ connectionId: 'second', data: 'second source' });
		await relay.disconnect('second');
		assert.deepStrictEqual({ output, disconnected }, {
			output: ['first source', 'second source'],
			disconnected: ['first', 'second'],
		});
	});

	for (const entry of [
		{ name: 'SSH Host', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:server', hostName: 'server' } },
		{ name: 'Tunnel Host', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'server', clusterId: 'region' } },
		{ name: 'WSL Host', connection: { type: RemoteAgentHostEntryType.WSL, address: 'wsl:Ubuntu', distro: 'Ubuntu' } },
	] satisfies IRemoteAgentHostEntry[]) {
		test(`checks Docker and starts containers on the ${entry.name}, not the desktop`, async () => {
			const workspaceUri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(getEntryAddress(entry)), path: '/remote/project' });
			const configs: IDevContainerAgentHostConfig[] = [];
			const disconnected: string[] = [];
			const lifecycleOperations: string[] = [];
			const outputs = store.add(new Emitter<{ connectionId: string; data: string }>());
			const output: string[] = [];
			const writtenChannels: string[] = [];
			const shownChannels: string[] = [];
			let dockerChecks = 0;
			let dockerAvailable = true;
			let supported = true;
			const remoteService = new class extends mock<IDevContainerAgentHostMainService>() {
				override readonly onDidOutput = outputs.event;
				override readonly onDidRelayMessage = Event.None;
				override readonly onDidRelayActivity = Event.None;
				override readonly onDidRelayClose = Event.None;
				override readonly onDidCloseConnection = Event.None;
				override async isDockerAvailable(): Promise<boolean> {
					dockerChecks++;
					return dockerAvailable;
				}
				override async connect(config: IDevContainerAgentHostConfig) {
					configs.push(config);
					outputs.fire({ connectionId: config.connectionId, data: 'remote container output' });
					return { connectionId: config.connectionId, address: 'devcontainer:container', name: config.name, remoteWorkspaceFolder: '/workspaces/project', sharesClientNetwork: true };
				}
				override async disconnect(id: string): Promise<void> {
					disconnected.push(id);
				}
				override async stopContainer(path: string): Promise<boolean> {
					lifecycleOperations.push(`stop:${path}`);
					return true;
				}
				override async removeContainer(path: string): Promise<boolean> {
					lifecycleOperations.push(`remove:${path}`);
					return true;
				}
			}();
			const connection = new class extends mock<IAgentConnection>() {
				override get initializeResult() {
					return constObservable({ _meta: supported ? { 'vscode.devContainers': true } : {} } as ReturnType<IAgentConnection['initializeResult']['get']>);
				}
				override readonly devContainerService = remoteService;
			}();
			const connector = store.add(new DevContainerAgentHostConnector(
				new class extends mock<ISharedProcessService>() {
					override getChannel(): IChannel {
						return new class extends mock<IChannel>() {
							override async call<T>(): Promise<T> { throw new Error('Must not run Docker locally'); }
						}();
					}
				}(),
				store.add(new TestInstantiationService()),
				new class extends mock<ILogService>() { }(),
				new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true }),
				new class extends mock<IEnvironmentService>() { }(),
				new class extends mock<IOutputService>() {
					override getChannel(id: string): IOutputChannel {
						writtenChannels.push(id);
						return new class extends mock<IOutputChannel>() {
							override append(value: string): void { output.push(value); }
						}();
					}
					override async showChannel(id: string): Promise<void> {
						shownChannels.push(id);
					}
				}(),
				new class extends mock<IFileService>() {
					override async exists(uri: URI): Promise<boolean> {
						assert.strictEqual(uri.authority, workspaceUri.authority);
						return uri.path.endsWith('/.devcontainer/devcontainer.json');
					}
				}(),
				new class extends mock<IRemoteAgentHostService>() {
					override readonly configuredEntries = [entry];
					override getConnection(): IAgentConnection { return connection; }
				}(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IRequestService>() { override async loadCertificates(): Promise<string[]> { return ['CLIENT CA']; } }(),
				NullTelemetryService,
				quickInputService,
				assignmentService,
				workspaceTrustManagementService,
			));
			const available = await connector.isAvailable(workspaceUri);
			supported = false;
			const oldHostAvailable = await connector.isAvailable(workspaceUri);
			supported = true;
			dockerAvailable = false;
			const withoutDocker = await connector.isAvailable(workspaceUri);
			dockerAvailable = true;
			await connector.showLog(workspaceUri);
			const target = await connector.createConnection(workspaceUri, 'devcontainer:test', CancellationToken.None);
			assert.strictEqual(target.clientCertificates, undefined);
			await connector.showLog(workspaceUri);
			assert.deepStrictEqual(shownChannels, [writtenChannels[0], writtenChannels[0]]);
			target.transportDisposable?.dispose();
			await Promise.resolve();
			await connector.stopContainer(workspaceUri);
			await connector.removeContainer(workspaceUri);
			assert.deepStrictEqual({
				available, oldHostAvailable, withoutDocker, dockerChecks,
				workspaces: configs.map(config => hasKey(config, { workspaceFolder: true }) ? config.workspaceFolder : undefined),
				output: output.filter(value => value === 'remote container output'),
				workspace: target.workspaceUri,
				sandboxSupported: target.sandboxSupported,
				disconnected: disconnected.length,
				lifecycleOperations,
			}, {
				// The third check selects the engine of the new container on the host.
				available: true, oldHostAvailable: false, withoutDocker: false, dockerChecks: 3,
				workspaces: ['/remote/project'],
				output: ['remote container output'],
				workspace: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority('devcontainer:test'), path: '/workspaces/project' }),
				sandboxSupported: undefined,
				disconnected: 1,
				lifecycleOperations: ['stop:/remote/project', 'remove:/remote/project'],
			});
		});
	}

	test('reports the disabled setting after resolving unique recent local folders', async () => {
		const historyLoadState = observableValue<WorkspaceHistoryLoadState>({}, 'loading');
		const folder = (root: URI) => new class extends mock<ISessionFolder>() {
			override readonly root = root;
		}();
		const workspace = (root: URI) => new class extends mock<ISessionWorkspace>() {
			override readonly folders = [folder(root)];
		}();
		const recentWorkspace = (workspace: ISessionWorkspace): IRecentWorkspace => ({
			workspace,
			providerId: 'local-agent-host',
			checked: false,
			source: 'vscode',
		});
		const recentWorkspacesService = new class extends mock<ISessionsRecentWorkspacesService>() {
			override readonly historyLoadState = historyLoadState;
			override getRecentWorkspaces(): IRecentWorkspace[] {
				return [
					recentWorkspace(workspace(URI.file('/first'))),
					recentWorkspace(workspace(URI.file('/second'))),
					recentWorkspace(workspace(URI.file('/first'))),
					recentWorkspace(workspace(URI.parse('vscode-remote://host/remote'))),
				];
			}
		}();
		const environmentInputs: string[][] = [];
		const events: Array<{ eventName: string; data: ITelemetryData | undefined }> = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override readonly telemetryLevel = TelemetryLevel.USAGE;
			override publicLog2(eventName: string, data?: ITelemetryData): void {
				events.push({ eventName, data });
			}
		}();
		const report = reportDevContainerEnvironment(
			recentWorkspacesService,
			async workspaceUris => {
				environmentInputs.push(workspaceUris.map(uri => uri.path));
				return { dockerAvailable: true, wslcAvailable: true, appleContainerAvailable: false, devContainerFolderCount: 1 };
			},
			new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: false }),
			telemetryService,
		);
		await Promise.resolve();
		const beforeHistoryLoaded = { environmentInputs: [...environmentInputs], events: [...events] };

		historyLoadState.set('loaded', undefined);
		await report;

		assert.deepStrictEqual({
			beforeHistoryLoaded,
			environmentInputs,
			events,
		}, {
			beforeHistoryLoaded: { environmentInputs: [], events: [] },
			environmentInputs: [['/first', '/second']],
			events: [{
				eventName: 'vscodeAgents.devContainer/environment',
				data: { dockerAvailable: true, wslcAvailable: true, appleContainerAvailable: false, devContainerFolderCount: 1, devContainerEnabled: false },
			}],
		});
	});

	test('does not inspect recent workspaces when usage telemetry is disabled', async () => {
		const calls: string[] = [];
		const recentWorkspacesService = new class extends mock<ISessionsRecentWorkspacesService>() {
			override readonly historyLoadState = observableValue<WorkspaceHistoryLoadState>({}, 'loading');
			override getRecentWorkspaces(): IRecentWorkspace[] {
				calls.push('getRecentWorkspaces');
				return [];
			}
		}();
		const telemetryService = new class extends mock<ITelemetryService>() {
			override readonly telemetryLevel = TelemetryLevel.ERROR;
			override publicLog2(): void {
				calls.push('publicLog2');
			}
		}();

		await reportDevContainerEnvironment(
			recentWorkspacesService,
			async () => {
				calls.push('getEnvironment');
				return { dockerAvailable: true, wslcAvailable: false, appleContainerAvailable: false, devContainerFolderCount: 0 };
			},
			new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: false }),
			telemetryService,
		);

		assert.deepStrictEqual(calls, []);
	});

	test('registers an enabled-by-default user setting', () => {
		assert.deepStrictEqual({
			default: devContainerAgentHostEnabledProperty.default,
			scope: devContainerAgentHostEnabledProperty.scope,
			tags: devContainerAgentHostEnabledProperty.tags,
			experiment: devContainerAgentHostEnabledProperty.experiment,
		}, {
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['onExP'],
			experiment: { mode: 'auto' },
		});
	});

	test('registers a fifteen-minute Dev Container idle timeout in seconds', () => {
		assert.deepStrictEqual({
			type: devContainerIdleTimeoutProperty.type,
			default: devContainerIdleTimeoutProperty.default,
			minimum: devContainerIdleTimeoutProperty.minimum,
			scope: devContainerIdleTimeoutProperty.scope,
		}, {
			type: 'integer',
			default: 900,
			minimum: 0,
			scope: ConfigurationScope.APPLICATION,
		});
	});

	test('registers a hidden experimental setting for combining Dev Containers and worktrees', () => {
		assert.deepStrictEqual({
			default: devContainerWorktreeEnabledProperty.default,
			scope: devContainerWorktreeEnabledProperty.scope,
			tags: devContainerWorktreeEnabledProperty.tags,
			experiment: devContainerWorktreeEnabledProperty.experiment,
		}, {
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'onExP'],
			experiment: { mode: 'auto' },
		});
	});

	test('registers an experimental setting for keeping Dev Container state on a volume', () => {
		assert.deepStrictEqual({
			default: devContainerStateVolumeEnabledProperty.default,
			scope: devContainerStateVolumeEnabledProperty.scope,
			tags: devContainerStateVolumeEnabledProperty.tags,
			experiment: devContainerStateVolumeEnabledProperty.experiment,
		}, {
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'onExP'],
			experiment: { mode: 'auto' },
		});
	});

	test('rejects connections when Dev Container or remote Agent Hosts are disabled', () => {
		const configurationService = (devContainerAgentHostsEnabled: boolean, remoteAgentHostsEnabled: boolean) => new TestConfigurationService({
			[DevContainerAgentHostEnabledSettingId]: devContainerAgentHostsEnabled,
			[RemoteAgentHostsEnabledSettingId]: remoteAgentHostsEnabled,
		});

		assert.throws(() => ensureDevContainerAgentHostsEnabled(configurationService(false, true)), /Dev Container Agent Host connections are not enabled/);
		assert.throws(() => ensureDevContainerAgentHostsEnabled(configurationService(true, false)), /Remote Agent Host connections are not enabled/);
	});

	async function connectWithFailure(error: Error | RegExp, token: CancellationToken, onConnect?: () => void, runningFolderContainer?: boolean, folderContainerEngine?: DevContainerEngine): Promise<string[]> {
		const calls: string[] = [];
		const channel = new class extends mock<IChannel>() {
			override call<T>(command: string, args?: unknown): Promise<T> {
				const config = command === 'connect' && Array.isArray(args) ? args[0] as { readonly requireRunning?: boolean; readonly engine?: DevContainerEngine } : undefined;
				calls.push(config?.requireRunning ? `${command} if running${config.engine ? ` with ${config.engine}` : ''}` : command);
				if (command === 'listFolderContainers') {
					return Promise.resolve([{ folder: URI.file('/workspace').toString(), running: runningFolderContainer, ...(folderContainerEngine ? { engine: folderContainerEngine } : {}) }] as T);
				}
				if (command === 'connect') {
					onConnect?.();
					return Promise.reject(error);
				}
				const engines: IDevContainerEngines = { available: ['docker'] };
				return Promise.resolve((command === 'getEngines' ? engines : undefined) as T);
			}

			override listen<T>(): Event<T> {
				return Event.None;
			}
		}();
		const sharedProcessService = new class extends mock<ISharedProcessService>() {
			override getChannel(): IChannel {
				return channel;
			}
		}();
		const outputService = new class extends mock<IOutputService>() {
			override getChannel(id: string): IOutputChannel {
				calls.push(`get:${id}`);
				return new class extends mock<IOutputChannel>() {
					override append(): void { }
				}();
			}

			override async showChannel(id: string, preserveFocus?: boolean): Promise<void> {
				calls.push(`show:${id}:${preserveFocus}`);
			}
		}();
		const connector = store.add(new DevContainerAgentHostConnector(
			sharedProcessService,
			new TestInstantiationService(),
			new class extends mock<ILogService>() { }(),
			new TestConfigurationService({
				[DevContainerAgentHostEnabledSettingId]: true,
				[RemoteAgentHostsEnabledSettingId]: true,
			}),
			new class extends mock<IEnvironmentService>() { }(),
			outputService,
			new class extends mock<IFileService>() { }(),
			new class extends mock<IRemoteAgentHostService>() { }(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IRequestService>() { override async loadCertificates(): Promise<string[]> { return ['CLIENT CA']; } }(),
			NullTelemetryService,
			quickInputService,
			assignmentService,
			workspaceTrustManagementService,
		));

		await assert.rejects(
			// A stored connection requests the engine it remembers, which the engine of the running container replaces.
			connector.createConnection(URI.file('/workspace'), 'devcontainer:test', token, runningFolderContainer === undefined ? undefined : { resume: true, requireRunning: true, engine: 'docker' }),
			error,
		);
		return calls.map(call => call.replace(/devContainer\.[^:]+/, 'devContainer.<workspace>'));
	}

	test('reveals the Dev Container output channel when setup fails', async () => {
		const setupError = new Error('Dev Container setup failed');

		assert.deepStrictEqual(await connectWithFailure(setupError, CancellationToken.None), [
			'get:devContainer.<workspace>',
			'getEngines',
			'connect',
			'show:devContainer.<workspace>:true',
			'disconnect',
		]);
	});

	test('does not reveal the Dev Container output channel when setup is canceled', async () => {
		const canceledError = new Error('Canceled');
		canceledError.name = 'Canceled';
		const tokenSource = store.add(new CancellationTokenSource());
		assert.deepStrictEqual({
			serializedCancellation: await connectWithFailure(canceledError, CancellationToken.None),
			canceledToken: await connectWithFailure(new Error('Setup stopped'), tokenSource.token, () => tokenSource.cancel()),
		}, {
			serializedCancellation: ['get:devContainer.<workspace>', 'getEngines', 'connect', 'disconnect'],
			canceledToken: ['get:devContainer.<workspace>', 'getEngines', 'connect', 'disconnect', 'disconnect'],
		});
	});

	test('connects to a folder container that must run only while it runs, with its engine and without asking, revealing the log in neither case', async () => {
		const setupError = new Error('Dev Container setup failed');
		assert.deepStrictEqual({
			stopped: await connectWithFailure(/The Dev Container of 'workspace' is not running/, CancellationToken.None, undefined, false),
			running: await connectWithFailure(setupError, CancellationToken.None, undefined, true),
			runningInWslc: await connectWithFailure(setupError, CancellationToken.None, undefined, true, 'wslc'),
		}, {
			stopped: ['listFolderContainers'],
			// Older hosts list Docker's containers without an engine.
			running: ['listFolderContainers', 'get:devContainer.<workspace>', 'connect if running', 'disconnect'],
			runningInWslc: ['listFolderContainers', 'get:devContainer.<workspace>', 'connect if running with wslc', 'disconnect'],
		});
	});
});
