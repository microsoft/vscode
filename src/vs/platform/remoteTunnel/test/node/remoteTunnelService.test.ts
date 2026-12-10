/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event, Emitter } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { ISharedProcessLifecycleService } from '../../../lifecycle/node/sharedProcessLifecycleService.js';
import { LogLevel, NullLoggerService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { InMemoryStorageService } from '../../../storage/common/storage.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { ActiveTunnelMode, CONFIGURATION_KEY_HOST_NAME, TunnelMode, TunnelStates, TunnelStatus } from '../../common/remoteTunnel.js';
import { TunnelMachineStatus } from '../../common/tunnelMachineStatus.js';
import { ITunnelServiceCorrelation } from '../../common/tunnelServiceHeaders.js';
import { RemoteTunnelService } from '../../node/remoteTunnelService.js';
import { ITunnelProcessCoordinator, ITunnelProcessMachineStatus, ITunnelProcessOutput, ITunnelProcessStatus, TunnelProcessConnectionState, TunnelProcessMode } from '../../node/tunnelProcessCoordinator.js';
import sinon from 'sinon';

class TestTunnelProcessCoordinator implements ITunnelProcessCoordinator {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeStatus = new Emitter<ITunnelProcessStatus>();
	readonly onDidChangeStatus = this._onDidChangeStatus.event;
	private readonly _onDidOutput = new Emitter<ITunnelProcessOutput>();
	readonly onDidOutput = this._onDidOutput.event;
	private readonly _onDidMachineStatus = new Emitter<ITunnelProcessMachineStatus>();
	readonly onDidMachineStatus = this._onDidMachineStatus.event;
	private _status: ITunnelProcessStatus = { mode: 'remoteAccess', tunnelName: 'test_host', connectionState: 'connecting', serviceInstallFailed: false };

	constructor(private readonly _intendedTunnelName: () => string = () => 'test_host') { }

	/** Models the coordinator having no tunnel running, where `getStatus().tunnelName` is undefined. */
	setIdle(): void {
		this._status = { mode: 'none', tunnelName: undefined, connectionState: 'disconnected', serviceInstallFailed: false };
	}

	getStatus(): ITunnelProcessStatus {
		return this._status;
	}

	getIntendedTunnelName(): string {
		return this._intendedTunnelName();
	}

	setRemoteAccess(_mode: TunnelMode, _logLevel: LogLevel): Promise<void> {
		return Promise.resolve();
	}

	restart(): Promise<void> {
		return Promise.resolve();
	}

	setRemoteAccessStatus(status: TunnelStatus): void {
		const connectionState: TunnelProcessConnectionState = status.type === 'connected' ? 'connected' : status.type === 'connecting' ? 'connecting' : 'disconnected';
		if (this._status.connectionState === connectionState) {
			return;
		}
		this._status = { ...this._status, connectionState };
		this._onDidChangeStatus.fire(this._status);
	}

	fireMachineStatus(mode: TunnelProcessMode, status: TunnelMachineStatus, cancel = () => { }, correlation?: ITunnelServiceCorrelation): void {
		this._onDidMachineStatus.fire({ mode, status, cancel, correlation });
	}

	dispose(): void {
		this._onDidChangeStatus.dispose();
		this._onDidOutput.dispose();
		this._onDidMachineStatus.dispose();
	}
}

/** Models a settings file that other processes write before this process reloads it. */
class FileBackedConfigurationService extends TestConfigurationService {
	readonly fileContents: Record<string, unknown> = {};

	override async reloadConfiguration<T>(): Promise<T> {
		for (const [key, value] of Object.entries(this.fileContents)) {
			await this.setUserConfiguration(key, value);
		}
		return this.getValue() as T;
	}
}

suite('Remote tunnel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('handles machine-status events through coordinator fan-out', async () => {
		const coordinator = new TestTunnelProcessCoordinator();
		const loggerService = new NullLoggerService();
		const storageService = new InMemoryStorageService();
		const telemetryService: ITelemetryService = NullTelemetryService;
		const publicLog2 = sinon.spy(telemetryService, 'publicLog2');
		const service = new RemoteTunnelService(
			NullTelemetryService,
			{ tunnelApplicationName: 'code-tunnel' } as IProductService,
			{ appRoot: 'installation', isBuilt: true, logsHome: URI.file('logs'), userDataPath: 'custom-user-data' } as INativeEnvironmentService,
			loggerService,
			{ _serviceBrand: undefined, onWillShutdown: Event.None } as ISharedProcessLifecycleService,
			new TestConfigurationService(),
			storageService,
			coordinator,
		);
		const mode: ActiveTunnelMode = {
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'account' },
		};
		const tokenFailures: (typeof mode.session | undefined)[] = [];
		const tokenFailureListener = service.onDidTokenFailed(session => tokenFailures.push(session));
		const statusChanges: TunnelStatus[] = [];
		let statusChangeListener: IDisposable | undefined;
		try {
			await service.initialize(mode);
			statusChangeListener = service.onDidChangeTunnelStatus(status => statusChanges.push(status));
			let didCancel = false;
			coordinator.fireMachineStatus('remoteAccess', { type: 'connected', tunnelName: 'test_host', tunnelId: 'tunnel-id', isAttached: true, link: 'https://vscode.dev/tunnel/test_host', domain: 'vscode.dev' });
			const linkedStatus = await service.getTunnelStatus();
			coordinator.fireMachineStatus('remoteAccess', { type: 'connected', tunnelName: 'test_host', isAttached: false }, undefined, { sessionId: 'telemetry-session', operationId: 'operation-id' });
			const noLinkStatus = await service.getTunnelStatus();
			coordinator.fireMachineStatus('remoteAccess', { type: 'tokenError', message: 'token expired' }, () => didCancel = true);
			const disconnectedStatus = await service.getTunnelStatus();

			assert.deepStrictEqual({
				linkedStatus,
				noLinkStatus,
				disconnectedStatus,
				statusChanges,
				tokenFailures,
				didCancel,
				telemetryCallCount: publicLog2.callCount,
				connectedTelemetry: publicLog2.getCalls().filter(call => call.args[0] === 'remoteTunnel.connected').map(call => call.args[1]),
			}, {
				connectedTelemetry: [
					{ tunnelName: 'test_host', isAttached: true },
					{ tunnelName: 'test_host', isAttached: false, tunnelSessionId: 'telemetry-session', operationId: 'operation-id' },
				],
				linkedStatus: {
					type: 'connected',
					info: {
						link: 'https://vscode.dev/tunnel/test_host',
						domain: 'vscode.dev',
						tunnelName: 'test_host',
						tunnelId: 'tunnel-id',
						isAttached: true,
					},
					serviceInstallFailed: false,
				},
				noLinkStatus: {
					type: 'connected',
					info: {
						tunnelName: 'test_host',
						isAttached: false,
					},
					serviceInstallFailed: false,
				},
				disconnectedStatus: {
					type: 'disconnected',
					onTokenFailed: mode.session,
				},
				statusChanges: [
					{
						type: 'connected',
						info: {
							link: 'https://vscode.dev/tunnel/test_host',
							domain: 'vscode.dev',
							tunnelName: 'test_host',
							tunnelId: 'tunnel-id',
							isAttached: true,
						},
						serviceInstallFailed: false,
					},
					{
						type: 'connected',
						info: {
							tunnelName: 'test_host',
							isAttached: false,
						},
						serviceInstallFailed: false,
					},
					{
						type: 'disconnected',
						onTokenFailed: mode.session,
					},
				],
				tokenFailures: [mode.session],
				didCancel: true,
				telemetryCallCount: 3,
			});
		} finally {
			statusChangeListener?.dispose();
			tokenFailureListener.dispose();
			publicLog2.restore();
			service.dispose();
			coordinator.dispose();
			loggerService.dispose();
			storageService.dispose();
		}
	});

	test('reaches connected from service-mode machine status', async () => {
		const coordinator = new TestTunnelProcessCoordinator();
		const loggerService = new NullLoggerService();
		const storageService = new InMemoryStorageService();
		const service = new RemoteTunnelService(
			NullTelemetryService,
			{ tunnelApplicationName: 'code-tunnel' } as IProductService,
			{ appRoot: 'installation', isBuilt: true, logsHome: URI.file('logs'), userDataPath: 'custom-user-data' } as INativeEnvironmentService,
			loggerService,
			{ _serviceBrand: undefined, onWillShutdown: Event.None } as ISharedProcessLifecycleService,
			new TestConfigurationService(),
			storageService,
			coordinator,
		);
		store.add(toDisposable(() => {
			service.dispose();
			coordinator.dispose();
			loggerService.dispose();
			storageService.dispose();
		}));
		await service.initialize({
			active: true,
			asService: true,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'account' },
		});

		// The session process that attaches to the installed service reports
		// under `service`; dropping those events left the UI on "connecting".
		coordinator.fireMachineStatus('service', { type: 'connected', tunnelName: 'test_host', isAttached: true });

		assert.deepStrictEqual(await service.getTunnelStatus(), {
			type: 'connected',
			info: { tunnelName: 'test_host', isAttached: true },
			serviceInstallFailed: false,
		});
	});

	test('reports the intended tunnel name while access is inactive', async () => {
		const coordinator = new TestTunnelProcessCoordinator();
		const loggerService = new NullLoggerService();
		const storageService = new InMemoryStorageService();
		const service = new RemoteTunnelService(
			NullTelemetryService,
			{ tunnelApplicationName: 'code-tunnel' } as IProductService,
			{ appRoot: 'installation', isBuilt: true, logsHome: URI.file('logs'), userDataPath: 'custom-user-data' } as INativeEnvironmentService,
			loggerService,
			{ _serviceBrand: undefined, onWillShutdown: Event.None } as ISharedProcessLifecycleService,
			new TestConfigurationService(),
			storageService,
			coordinator,
		);
		store.add(toDisposable(() => {
			service.dispose();
			coordinator.dispose();
			loggerService.dispose();
			storageService.dispose();
		}));
		coordinator.setIdle();
		// The remote-extension recommendation compares the name this machine
		// would use against a previously used one, and asks while no tunnel
		// is running.
		assert.strictEqual(await service.getTunnelName(), 'test_host');
	});

	test('reports a host name that a window just wrote', async () => {
		const configurationService = new FileBackedConfigurationService();
		await configurationService.setUserConfiguration(CONFIGURATION_KEY_HOST_NAME, 'old-name');
		const coordinator = new TestTunnelProcessCoordinator(() => configurationService.getValue<string>(CONFIGURATION_KEY_HOST_NAME) ?? 'test_host');
		const loggerService = new NullLoggerService();
		const storageService = new InMemoryStorageService();
		const service = new RemoteTunnelService(
			NullTelemetryService,
			{ tunnelApplicationName: 'code-tunnel' } as IProductService,
			{ appRoot: 'installation', isBuilt: true, logsHome: URI.file('logs'), userDataPath: 'custom-user-data' } as INativeEnvironmentService,
			loggerService,
			{ _serviceBrand: undefined, onWillShutdown: Event.None } as ISharedProcessLifecycleService,
			configurationService,
			storageService,
			coordinator,
		);
		store.add(toDisposable(() => {
			service.dispose();
			coordinator.dispose();
			loggerService.dispose();
			storageService.dispose();
		}));
		coordinator.setIdle();

		// A window renames the tunnel and immediately asks for the name, before
		// this process's file watcher has reloaded the settings.
		configurationService.fileContents[CONFIGURATION_KEY_HOST_NAME] = 'new-name';

		assert.strictEqual(await service.getTunnelName(), 'new-name');
	});

	test('restores whether the tunnel is shared next to the GitHub environment, promotes or stops it only while it still is, and demotes a tunnel to share it next to the GitHub environment', async () => {
		const loggerService = new NullLoggerService();
		const storageService = new InMemoryStorageService();
		const coordinators: TestTunnelProcessCoordinator[] = [];
		const createService = () => {
			const coordinator = new TestTunnelProcessCoordinator();
			coordinators.push(coordinator);
			return new RemoteTunnelService(
				NullTelemetryService,
				{ tunnelApplicationName: 'code-tunnel' } as IProductService,
				{ appRoot: 'installation', isBuilt: true, logsHome: URI.file('logs'), userDataPath: 'custom-user-data' } as INativeEnvironmentService,
				loggerService,
				{ _serviceBrand: undefined, onWillShutdown: Event.None } as ISharedProcessLifecycleService,
				new TestConfigurationService(),
				storageService,
				coordinator,
			);
		};
		const services: RemoteTunnelService[] = [];
		store.add(toDisposable(() => {
			services.forEach(service => service.dispose());
			coordinators.forEach(coordinator => coordinator.dispose());
			loggerService.dispose();
			storageService.dispose();
		}));
		const session = { providerId: 'github', sessionId: 'session', accountLabel: 'Account' };
		const first = createService();
		services.push(first);
		await first.startTunnel({ active: true, asService: false, secondary: true, session: { ...session, token: 'token' } });
		const restored = createService();
		services.push(restored);
		const restoredMode = await restored.getMode();
		await restored.promoteSecondaryTunnel();
		const promoted = createService();
		services.push(promoted);
		const promotedMode = await promoted.getMode();
		// A promotion that arrives after the tunnel stopped, e.g. from another window, leaves it stopped.
		await promoted.startTunnel({ active: true, asService: false, secondary: true, session: { ...session, token: 'token' } });
		await promoted.stopTunnel();
		const promotedAfterStop = await promoted.promoteSecondaryTunnel();
		const reloadedAfterStop = createService();
		services.push(reloadedAfterStop);
		const reloadedAfterStopMode = await reloadedAfterStop.getMode();
		// A promotion that arrives before a request to stop the tunnel shared next to the GitHub environment keeps it running.
		await promoted.startTunnel({ active: true, asService: false, secondary: true, session: { ...session, token: 'token' } });
		await promoted.promoteSecondaryTunnel();
		await promoted.stopSecondaryTunnel();
		const keptAfterPromotion = await promoted.getMode();
		await promoted.stopTunnel();
		await promoted.startTunnel({ active: true, asService: false, secondary: true, session: { ...session, token: 'token' } });
		await promoted.stopSecondaryTunnel();
		const stoppedSecondary = await promoted.getMode();
		// Sharing this computer as a GitHub environment can keep its tunnel running next to it.
		await promoted.startTunnel({ active: true, asService: false, session: { ...session, token: 'token' } });
		const demoted = await promoted.demoteTunnel();
		const reloadedAfterDemotion = createService();
		services.push(reloadedAfterDemotion);
		const reloadedAfterDemotionMode = await reloadedAfterDemotion.getMode();
		await promoted.stopSecondaryTunnel();
		const demotedAfterStop = await promoted.demoteTunnel();

		assert.deepStrictEqual({ restored: restoredMode, promoted: promotedMode, promotedAfterStop, reloadedAfterStop: reloadedAfterStopMode, keptAfterPromotion, stoppedSecondary, demoted, reloadedAfterDemotion: reloadedAfterDemotionMode, demotedAfterStop }, {
			restored: { active: true, asService: false, secondary: true, session },
			promoted: { active: true, asService: false, session },
			promotedAfterStop: { active: false },
			reloadedAfterStop: { active: false },
			keptAfterPromotion: { active: true, asService: false, secondary: false, session: { ...session, token: 'token' } },
			stoppedSecondary: { active: false },
			demoted: { active: true, asService: false, secondary: true, session: { ...session, token: 'token' } },
			reloadedAfterDemotion: { active: true, asService: false, secondary: true, session },
			demotedAfterStop: { active: false },
		});
	});

	test('starts the tunnel for a client of the GitHub environment as the computer is shared by then, and stops it unless it connected or started again when asked to', async () => {
		const loggerService = new NullLoggerService();
		const storageService = new InMemoryStorageService();
		const coordinator = new TestTunnelProcessCoordinator();
		const service = new RemoteTunnelService(
			NullTelemetryService,
			{ tunnelApplicationName: 'code-tunnel' } as IProductService,
			{ appRoot: 'installation', isBuilt: true, logsHome: URI.file('logs'), userDataPath: 'custom-user-data' } as INativeEnvironmentService,
			loggerService,
			{ _serviceBrand: undefined, onWillShutdown: Event.None } as ISharedProcessLifecycleService,
			new TestConfigurationService(),
			storageService,
			coordinator,
		);
		store.add(toDisposable(() => {
			service.dispose();
			coordinator.dispose();
			loggerService.dispose();
			storageService.dispose();
		}));
		const session = (token: string) => ({ providerId: 'github', sessionId: 'session', accountLabel: 'Account', token });
		await service.startSecondaryTunnel(session('first'));
		const started = await service.getMode();
		// The user promotes the disconnected tunnel while the client's sign-in is pending.
		coordinator.setRemoteAccessStatus(TunnelStates.disconnected());
		await service.promoteSecondaryTunnel();
		await service.startSecondaryTunnel(session('second'));
		const restartedAfterPromotion = await service.getMode();
		coordinator.setRemoteAccessStatus(TunnelStates.connecting());
		const keptRunning = { status: await service.startSecondaryTunnel(session('third')), mode: await service.getMode() };
		// A request that gave up on the tunnel keeps it running when it connected in the meantime, e.g. for a retry,
		// but the client can still stop it.
		await service.stopTunnel();
		await service.startSecondaryTunnel(session('fourth'));
		coordinator.fireMachineStatus('remoteAccess', { type: 'connected', tunnelName: 'test_host', tunnelId: 'tunnel-id', isAttached: true });
		await service.stopSecondaryTunnel({ unlessConnected: true });
		const keptConnected = await service.getMode();
		await service.stopSecondaryTunnel();
		const stoppedConnected = await service.getMode();
		// A request whose tunnel disconnected keeps one that another request started again in the meantime.
		await service.startSecondaryTunnel(session('fifth'));
		coordinator.setRemoteAccessStatus(TunnelStates.connecting());
		await service.stopSecondaryTunnel({ onlyIfDisconnected: true });
		const keptStarting = await service.getMode();
		coordinator.setRemoteAccessStatus(TunnelStates.disconnected());
		await service.stopSecondaryTunnel({ onlyIfDisconnected: true });
		const stoppedDisconnected = await service.getMode();
		// Also while the replacement waits to start, when the status is still the failed tunnel's.
		const replacement = service.startSecondaryTunnel(session('sixth'));
		await service.stopSecondaryTunnel({ onlyIfDisconnected: true });
		const keptPending = await service.getMode();
		await replacement;

		assert.deepStrictEqual({ started, restartedAfterPromotion, keptRunning, keptConnected, stoppedConnected, keptStarting, stoppedDisconnected, keptPending }, {
			started: { active: true, asService: false, secondary: true, session: session('first') },
			restartedAfterPromotion: { active: true, asService: false, secondary: false, session: session('second') },
			keptRunning: { status: TunnelStates.connecting(), mode: { active: true, asService: false, secondary: false, session: session('second') } },
			keptConnected: { active: true, asService: false, secondary: true, session: session('fourth') },
			stoppedConnected: { active: false },
			keptStarting: { active: true, asService: false, secondary: true, session: session('fifth') },
			stoppedDisconnected: { active: false },
			keptPending: { active: true, asService: false, secondary: true, session: session('sixth') },
		});
	});
});
