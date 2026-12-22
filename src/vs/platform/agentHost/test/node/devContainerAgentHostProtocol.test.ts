/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { hasKey } from '../../../../base/common/types.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { OperatingSystem, OS } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { DevContainerCloseConnectionNotification, DevContainerConnectEnvironmentExtensionMethod, DevContainerConnectExtensionMethod, DevContainerConnectFailureNotification, DevContainerDisconnectExtensionMethod, DevContainerGetEnginesExtensionMethod, DevContainerIsDockerAvailableExtensionMethod, DevContainerListFolderContainersExtensionMethod, DevContainerOutputNotification, DevContainerSandboxSupportNotification, DevContainerRelayCloseNotification, DevContainerRelayMessageNotification, DevContainerRelaySendExtensionMethod, DevContainerRemoveEnvironmentExtensionMethod, DevContainerRemoveExtensionMethod, DevContainerStopExtensionMethod, DevContainerUserStateNotification, type IAgentHostExtensionCommandMap } from '../../common/agentHostExtensionProtocol.js';
import { devContainerEnvironmentImage } from '../../common/devContainerEnvironments.js';
import { DevContainerFolderContainersError, getDevContainerFolderContainersFailureCause, type IDevContainerAgentHostConnectResult } from '../../common/devContainerAgentHost.js';
import { AhpErrorCodes, ClientProtocolError, JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { DevContainerAgentHostProtocol, normalizeDevContainerWorkspaceFolder } from '../../node/devContainerAgentHostProtocol.js';
import { MockDevContainerService } from '../common/mockDevContainerService.js';
import { DevContainerAgentHostProtocolClient } from '../../common/devContainerAgentHostProtocolClient.js';

suite('DevContainerAgentHostProtocol', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const config = { connectionId: 'client-connection', workspaceFolder: '/repo', name: 'Project' };

	function setup(requestTrust: (workspace: string) => Promise<boolean> = async () => true) {
		const service = store.add(new MockDevContainerService());
		const notifications: { method: string; params: object }[] = [];
		const protocol = store.add(new DevContainerAgentHostProtocol(requestTrust, (method, params) => notifications.push({ method, params }), service, new NullLogService()));
		return { service, notifications, protocol };
	}

	test('normalizes URI paths using the remote OS rather than the renderer OS', () => {
		const paths = ['/home/user/repo', '/c:/repo', '/C:/repo with spaces', '//server/share/repo', 'C:\\repo', '/repo\\literal-backslash'];
		assert.deepStrictEqual({
			linux: paths.map(path => normalizeDevContainerWorkspaceFolder(path, OperatingSystem.Linux)),
			mac: paths.map(path => normalizeDevContainerWorkspaceFolder(path, OperatingSystem.Macintosh)),
			windows: paths.map(path => normalizeDevContainerWorkspaceFolder(path, OperatingSystem.Windows)),
		}, {
			linux: paths,
			mac: paths,
			windows: ['\\home\\user\\repo', 'c:\\repo', 'C:\\repo with spaces', '\\\\server\\share\\repo', 'C:\\repo', '\\repo\\literal-backslash'],
		});
	});

	test('checks trust and launches with the same normalized host path', async () => {
		const workspaces: string[] = [];
		const { service, protocol } = setup(async workspace => { workspaces.push(workspace); return true; });
		const workspaceFolder = '/C:/repo with spaces';
		await protocol.handleRequest(DevContainerConnectExtensionMethod, { ...config, workspaceFolder });
		const expected = OS === OperatingSystem.Windows ? 'C:\\repo with spaces' : workspaceFolder;
		assert.deepStrictEqual({ trusted: workspaces, launched: hasKey(service.connects[0], { workspaceFolder: true }) ? service.connects[0].workspaceFolder : undefined }, { trusted: [expected], launched: expected });
	});

	test('does not forward local-only sample sources through the remote protocol', async () => {
		const { service, protocol } = setup();
		await protocol.handleRequest(DevContainerConnectExtensionMethod, { ...config, sampleId: 'node' });
		assert.deepStrictEqual(service.connects.map(config => hasKey(config, { sampleId: true })), [false]);
	});

	test('forwards sandbox startup choices through the remote protocol', async () => {
		const { service, protocol } = setup();
		await protocol.handleRequest(DevContainerConnectExtensionMethod, { ...config, sandboxEnabled: true });
		assert.strictEqual(service.connects[0].sandboxEnabled, true);
	});

	test('reports container engines by normalized source and forwards the engine of new containers', async () => {
		const { service, protocol } = setup();
		service.engines = { available: ['docker', 'wslc'], existing: 'wslc' };
		const workspaceFolder = '/C:/repo';
		const engines = await protocol.handleRequest(DevContainerGetEnginesExtensionMethod, { workspaceFolder });
		await protocol.handleRequest(DevContainerGetEnginesExtensionMethod, { environmentId: 'environment-1' });
		await protocol.handleRequest(DevContainerGetEnginesExtensionMethod, undefined);
		await protocol.handleRequest(DevContainerConnectExtensionMethod, { ...config, engine: 'wslc' });
		await protocol.handleRequest(DevContainerConnectEnvironmentExtensionMethod, { connectionId: 'environment-connection', environmentId: 'environment-1', image: devContainerEnvironmentImage, name: 'Dev Container on Build', engine: 'wslc' });
		for (const [method, params] of [
			[DevContainerGetEnginesExtensionMethod, { environmentId: '../escape' }],
			[DevContainerGetEnginesExtensionMethod, { workspaceFolder: 'relative' }],
			[DevContainerGetEnginesExtensionMethod, { workspaceFolder, environmentId: 'environment-1' }],
			[DevContainerConnectExtensionMethod, { ...config, connectionId: 'unknown-engine', engine: 'podman' }],
		] as const) {
			await assert.rejects(protocol.handleRequest(method, params)!, error => error instanceof ProtocolError && error.code === JsonRpcErrorCodes.InvalidParams);
		}
		assert.deepStrictEqual({ engines, sources: service.engineSources, connectEngines: service.connects.map(config => config.engine) }, {
			engines: { available: ['docker', 'wslc'], existing: 'wslc' },
			sources: [normalizeDevContainerWorkspaceFolder(workspaceFolder, OS), { environmentId: 'environment-1' }, undefined],
			connectEngines: ['wslc', 'wslc'],
		});
	});

	test('the remote client asks hosts with the engines capability for their engines, and older hosts only for Docker', async () => {
		let supported = false;
		const requests: string[] = [];
		const responses: Partial<Record<keyof IAgentHostExtensionCommandMap, unknown>> = {
			[DevContainerIsDockerAvailableExtensionMethod]: true,
			// A newer host's engines that this client does not know are ignored.
			[DevContainerGetEnginesExtensionMethod]: { available: ['docker', 'wslc', 'other'], existing: 'wslc' },
		};
		const client = store.add(new DevContainerAgentHostProtocolClient(async <M extends keyof IAgentHostExtensionCommandMap>(method: M, params: IAgentHostExtensionCommandMap[M]['params']) => {
			requests.push(`${method} ${JSON.stringify(params)}`);
			return responses[method] as IAgentHostExtensionCommandMap[M]['result'];
		}, () => supported));
		const older = await client.getEngines('/repo');
		await assert.rejects(client.connect({ ...config, engine: 'wslc' }), /only supports Docker/);
		supported = true;
		const newer = await client.getEngines({ environmentId: 'environment-1' });
		assert.deepStrictEqual({ older, newer, requests }, {
			older: { available: ['docker'] },
			newer: { available: ['docker', 'wslc'], existing: 'wslc' },
			requests: [`${DevContainerIsDockerAvailableExtensionMethod} undefined`, `${DevContainerGetEnginesExtensionMethod} {"environmentId":"environment-1"}`],
		});
	});

	test('starts and removes environments without workspace trust, rejecting unsupported images and identifiers', async () => {
		const trustRequests: string[] = [];
		const { service, protocol } = setup(async workspace => { trustRequests.push(workspace); return false; });
		const environment = { connectionId: 'environment-connection', environmentId: 'environment-1', image: devContainerEnvironmentImage, name: 'Dev Container on Build', persistUserState: true };
		await protocol.handleRequest(DevContainerConnectEnvironmentExtensionMethod, environment);
		await protocol.handleRequest(DevContainerRemoveEnvironmentExtensionMethod, { environmentId: 'environment-1' });
		await assert.rejects(protocol.handleRequest(DevContainerConnectEnvironmentExtensionMethod, { ...environment, connectionId: 'untrusted-image', image: 'example.com/untrusted' })!, /image must be supported/);
		await assert.rejects(protocol.handleRequest(DevContainerRemoveEnvironmentExtensionMethod, { environmentId: '../escape' })!, /environmentId must be a valid identifier/);
		assert.deepStrictEqual({
			trustRequests,
			connects: service.connects.map(({ environmentId, image, name, persistUserState }: { environmentId?: string; image?: string; name: string; persistUserState?: boolean }) => ({ environmentId, image, name, persistUserState })),
			removes: service.removes,
		}, {
			trustRequests: [],
			connects: [{ environmentId: 'environment-1', image: devContainerEnvironmentImage, name: 'Dev Container on Build', persistUserState: true }],
			removes: [{ environmentId: 'environment-1' }],
		});
	});

	test('forwards observed support with the client ID before a failed startup releases ownership', async () => {
		const { service, protocol, notifications } = setup();
		const result = new DeferredPromise<IDevContainerAgentHostConnectResult>();
		service.connectResult = result.p;
		const request = protocol.handleRequest(DevContainerConnectExtensionMethod, config)!;
		const rejected = assert.rejects(request, /Unsupported sandbox startup/);
		await Promise.resolve();
		service.sandboxSupport.fire({ connectionId: service.connects[0].connectionId, supported: false });
		service.userState.fire({ connectionId: service.connects[0].connectionId, stage: 'link', outcome: 'failed', reason: 'script', exitCode: 1 });
		service.connectFailure.fire({ connectionId: service.connects[0].connectionId, stage: 'link', cause: 'containerCommand' });
		await result.error(new Error('Unsupported sandbox startup'));
		await rejected;
		service.userState.fire({ connectionId: service.connects[0].connectionId, stage: 'userCommands', outcome: 'succeeded' });
		service.connectFailure.fire({ connectionId: service.connects[0].connectionId, stage: 'connect' });
		assert.deepStrictEqual(notifications, [{
			method: DevContainerSandboxSupportNotification,
			params: { connectionId: config.connectionId, supported: false },
		}, {
			method: DevContainerUserStateNotification,
			params: { connectionId: config.connectionId, stage: 'link', outcome: 'failed', reason: 'script', exitCode: 1 },
		}, {
			method: DevContainerConnectFailureNotification,
			params: { connectionId: config.connectionId, stage: 'link', cause: 'containerCommand' },
		}]);
	});

	test('the remote client publishes support before a rejected connection and ignores late observations', async () => {
		const pending = new DeferredPromise<void>();
		const client = store.add(new DevContainerAgentHostProtocolClient(async () => {
			await pending.p;
			throw new Error('Unsupported sandbox startup');
		}));
		const observed: unknown[] = [];
		store.add(client.onDidChangeSandboxSupport(event => observed.push(event.supported)));
		store.add(client.onDidReportUserState(event => observed.push(event)));
		store.add(client.onDidFailConnect(event => observed.push(event)));
		const request = client.connect(config);
		const rejected = assert.rejects(request, /Unsupported sandbox startup/);
		client.handleNotification(DevContainerSandboxSupportNotification, { connectionId: config.connectionId, supported: false });
		client.handleNotification(DevContainerUserStateNotification, { connectionId: config.connectionId, stage: 'mount', outcome: 'failed', reason: 'volume', target: 'workspaces' });
		client.handleNotification(DevContainerUserStateNotification, { connectionId: config.connectionId, stage: 'link', outcome: 'failed', reason: 'script', scriptUser: 'root', capChown: false, capDacReadSearch: true, stateOwner: 'user', privileged: false, runtime: 'gvisor' });
		client.handleNotification(DevContainerUserStateNotification, { connectionId: config.connectionId, stage: 'unknown', outcome: 'failed' });
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'agentHostStart', cause: 'agentHostExit' });
		// Engine error codes are fixed identifiers, so others are unknown.
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'up', cause: 'daemon', engineErrorCode: 'WSLC_E_SESSION_NOT_FOUND' });
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'up', cause: 'daemon', engineErrorCode: 'Users/Alice/PRIVATE_PROJECT' });
		// Configuration causes are fixed identifiers, so others are dropped.
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'up', cause: 'config', configCause: 'serviceNotFound' });
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'up', cause: 'config', configCause: 'Users/Alice/PRIVATE_PROJECT' });
		// CLI install steps are fixed identifiers, so others are dropped.
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'agentHostStart', cause: 'cliInstall', cliInstallStep: 'localDownload' });
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'agentHostStart', cause: 'cliInstall', cliInstallStep: 'Users/Alice/PRIVATE_PROJECT' });
		// Causes of newer hosts are other, while their unknown stages are dropped.
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'up', cause: 'unknown' });
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'unknown' });
		await pending.complete();
		await rejected;
		client.handleNotification(DevContainerSandboxSupportNotification, { connectionId: config.connectionId, supported: true });
		client.handleNotification(DevContainerUserStateNotification, { connectionId: config.connectionId, stage: 'userCommands', outcome: 'succeeded' });
		client.handleNotification(DevContainerConnectFailureNotification, { connectionId: config.connectionId, stage: 'connect' });
		assert.deepStrictEqual(observed, [false, { connectionId: config.connectionId, stage: 'mount', outcome: 'failed', reason: 'volume', target: 'workspaces' }, { connectionId: config.connectionId, stage: 'link', outcome: 'failed', reason: 'script', scriptUser: 'root', capChown: false, capDacReadSearch: true, stateOwner: 'user', privileged: false, runtime: 'gvisor' }, { connectionId: config.connectionId, stage: 'agentHostStart', cause: 'agentHostExit' }, { connectionId: config.connectionId, stage: 'up', cause: 'daemon', engineErrorCode: 'WSLC_E_SESSION_NOT_FOUND' }, { connectionId: config.connectionId, stage: 'up', cause: 'daemon', engineErrorCode: 'unknown' }, { connectionId: config.connectionId, stage: 'up', cause: 'config', configCause: 'serviceNotFound' }, { connectionId: config.connectionId, stage: 'up', cause: 'config' }, { connectionId: config.connectionId, stage: 'agentHostStart', cause: 'cliInstall', cliInstallStep: 'localDownload' }, { connectionId: config.connectionId, stage: 'agentHostStart', cause: 'cliInstall' }, { connectionId: config.connectionId, stage: 'up', cause: 'other' }]);
	});

	test('isolates IDs and notifications between transports', async () => {
		const { service, notifications, protocol } = setup();
		const otherNotifications: object[] = [];
		const other = store.add(new DevContainerAgentHostProtocol(async () => true, (method, params) => otherNotifications.push({ method, params }), service, new NullLogService()));
		await protocol.handleRequest(DevContainerConnectExtensionMethod, config);
		await other.handleRequest(DevContainerConnectExtensionMethod, config);
		const first = service.connects[0].connectionId;
		const second = service.connects[1].connectionId;
		assert.ok(first !== second && first !== config.connectionId);
		await assert.rejects(other.handleRequest(DevContainerRelaySendExtensionMethod, { connectionId: first, data: 'attack' })!, { code: AhpErrorCodes.NotFound });
		service.relayMessage.fire({ connectionId: first, data: 'frame' });
		service.output.fire({ connectionId: first, data: 'output' });
		service.relayClose.fire(first);
		service.closeConnection.fire(first);
		assert.deepStrictEqual({ notifications, otherNotifications }, {
			notifications: [
				{ method: DevContainerRelayMessageNotification, params: { connectionId: config.connectionId, data: 'frame' } },
				{ method: DevContainerOutputNotification, params: { connectionId: config.connectionId, data: 'output' } },
				{ method: DevContainerRelayCloseNotification, params: { connectionId: config.connectionId } },
				{ method: DevContainerCloseConnectionNotification, params: { connectionId: config.connectionId } },
			],
			otherNotifications: [],
		});
	});

	test('requires trust before starting lifecycle commands', async () => {
		const trusted = new DeferredPromise<boolean>();
		const workspaces: string[] = [];
		const { service, protocol } = setup(workspace => { workspaces.push(workspace); return trusted.p; });
		const connect = protocol.handleRequest(DevContainerConnectExtensionMethod, config)!;
		assert.deepStrictEqual({ workspaces, connects: service.connects }, { workspaces: [normalizeDevContainerWorkspaceFolder(config.workspaceFolder, OS)], connects: [] });
		await trusted.complete(false);
		await assert.rejects(connect, { code: AhpErrorCodes.PermissionDenied });
		assert.deepStrictEqual(service.connects, []);
	});

	test('disconnect while trust is pending never launches a container', async () => {
		const trusted = new DeferredPromise<boolean>();
		const { service, protocol } = setup(() => trusted.p);
		const connect = protocol.handleRequest(DevContainerConnectExtensionMethod, config)!;
		protocol.dispose();
		await trusted.complete(true);
		await assert.rejects(connect, CancellationError);
		assert.deepStrictEqual(service.connects, []);
	});

	test('disconnect cancels pending launches and disposes late relays', async () => {
		const { service, protocol, notifications } = setup();
		const result = new DeferredPromise<IDevContainerAgentHostConnectResult>();
		service.connectResult = result.p;
		const connect = protocol.handleRequest(DevContainerConnectExtensionMethod, config)!;
		await Promise.resolve();
		const connectionId = service.connects[0].connectionId;
		protocol.dispose();
		service.output.fire({ connectionId, data: 'late output' });
		await result.complete({ ...config, connectionId, address: 'devcontainer:test', remoteWorkspaceFolder: '/workspaces/project' });
		await assert.rejects(connect, CancellationError);
		assert.deepStrictEqual({ disconnects: service.disconnects, notifications }, { disconnects: [connectionId, connectionId], notifications: [] });
	});

	test('relays and disconnects only owned connections', async () => {
		const { service, protocol } = setup();
		assert.strictEqual(await protocol.handleRequest(DevContainerIsDockerAvailableExtensionMethod, undefined), true);
		await protocol.handleRequest(DevContainerConnectExtensionMethod, config);
		const connectionId = service.connects[0].connectionId;
		await protocol.handleRequest(DevContainerRelaySendExtensionMethod, { connectionId: config.connectionId, data: 'frame' });
		await protocol.handleRequest(DevContainerDisconnectExtensionMethod, { connectionId: config.connectionId });
		await assert.rejects(protocol.handleRequest(DevContainerRelaySendExtensionMethod, { connectionId: config.connectionId, data: 'late' })!, { code: AhpErrorCodes.NotFound });
		assert.deepStrictEqual({ sent: service.sent, disconnects: service.disconnects }, { sent: [{ connectionId, data: 'frame' }], disconnects: [connectionId] });
	});

	test('requires workspace trust and routes lifecycle operations by normalized host path', async () => {
		let trusted = false;
		const workspaces: string[] = [];
		const { service, protocol } = setup(async workspace => { workspaces.push(workspace); return trusted; });
		const workspaceFolder = '/C:/repo with spaces';
		const params = { workspaceFolder };
		await assert.rejects(protocol.handleRequest(DevContainerStopExtensionMethod, params)!, { code: AhpErrorCodes.PermissionDenied });
		trusted = true;
		assert.deepStrictEqual({
			stopped: await protocol.handleRequest(DevContainerStopExtensionMethod, params),
			removed: await protocol.handleRequest(DevContainerRemoveExtensionMethod, params),
			workspaces,
			stops: service.stops,
			removes: service.removes,
		}, {
			stopped: true,
			removed: true,
			workspaces: Array(3).fill(normalizeDevContainerWorkspaceFolder(workspaceFolder, OS)),
			stops: [normalizeDevContainerWorkspaceFolder(workspaceFolder, OS)],
			removes: [normalizeDevContainerWorkspaceFolder(workspaceFolder, OS)],
		});
	});

	test('forwards explicit resume to the remote container launcher', async () => {
		const { service, protocol } = setup();
		await protocol.handleRequest(DevContainerConnectExtensionMethod, { ...config, resume: true });
		assert.strictEqual(service.connects[0].resume, true);
	});

	test('lists folder containers without workspace trust and forwards connecting only to a running one', async () => {
		const trustRequests: string[] = [];
		const { service, protocol } = setup(async workspace => { trustRequests.push(workspace); return true; });
		service.folderContainers = [{ folder: 'file:///repo', running: true, engine: 'wslc' }];
		const listed = await protocol.handleRequest(DevContainerListFolderContainersExtensionMethod, undefined);
		await protocol.handleRequest(DevContainerConnectExtensionMethod, { ...config, requireRunning: true });
		const responses: unknown[] = [
			// Older hosts list Docker's containers without an engine, and newer hosts may list engines this client doesn't know.
			[{ folder: 'file:///repo', running: false, engine: 'wslc' }, { folder: 'file:///docker', running: true }, { folder: 'file:///future', running: true, engine: 'future' }],
			[{ folder: 'file:///repo' }],
		];
		const client = store.add(new DevContainerAgentHostProtocolClient(async <M extends keyof IAgentHostExtensionCommandMap>() => responses.shift() as IAgentHostExtensionCommandMap[M]['result']));
		assert.deepStrictEqual({
			listed,
			trustRequests: trustRequests.length,
			requireRunning: hasKey(service.connects[0], { workspaceFolder: true }) ? service.connects[0].requireRunning : undefined,
			clientListed: await client.listFolderContainers(),
			invalid: await client.listFolderContainers().then(() => 'valid', (error: Error) => error.message),
		}, {
			listed: [{ folder: 'file:///repo', running: true, engine: 'wslc' }],
			// Only the connection requests trust.
			trustRequests: 1,
			requireRunning: true,
			clientListed: [{ folder: 'file:///repo', running: false, engine: 'wslc' }, { folder: 'file:///docker', running: true }],
			invalid: 'Invalid Dev Container folder containers response',
		});
	});

	test('sends why listing the folder containers failed, which the remote client validates', async () => {
		const { service, protocol } = setup();
		const send = (error: Error) => {
			service.listFolderContainers = () => Promise.reject(error);
			return protocol.handleRequest(DevContainerListFolderContainersExtensionMethod, undefined)!.then(() => { throw new Error('Listed'); }, (error: ProtocolError) => error);
		};
		const sent = [
			await send(new DevContainerFolderContainersError('daemon', 'Cannot list Docker containers (exit 1): Cannot connect to the Docker daemon')),
			// Every engine stalled.
			await send(new CancellationError()),
			await send(new Error('unexpected')),
		];
		const received: Error[] = [
			...sent.map(error => new ProtocolError(error.code, error.message, error.data)),
			// A newer host's cause that this client doesn't know, and an older host's error without a cause.
			new ProtocolError(JsonRpcErrorCodes.InternalError, 'Error: future', { failureCause: 'future' }),
			new ProtocolError(JsonRpcErrorCodes.InternalError, 'Error: Cannot list Docker containers'),
			// The request failed on the client.
			new ClientProtocolError(JsonRpcErrorCodes.InternalError, `${DevContainerListFolderContainersExtensionMethod} response timed out`),
		];
		const client = store.add(new DevContainerAgentHostProtocolClient(() => Promise.reject(received.shift())));
		const causes: (string | undefined)[] = [];
		while (received.length) {
			causes.push(await client.listFolderContainers().then(() => undefined, error => getDevContainerFolderContainersFailureCause(error)));
		}
		assert.deepStrictEqual({ sent: sent.map(error => ({ code: error.code, data: error.data })), causes }, {
			sent: [
				{ code: JsonRpcErrorCodes.InternalError, data: { failureCause: 'daemon' } },
				{ code: JsonRpcErrorCodes.InternalError, data: { failureCause: 'timeout' } },
				{ code: JsonRpcErrorCodes.InternalError, data: { failureCause: 'other' } },
			],
			causes: ['daemon', 'timeout', 'other', 'other', 'hostOutdated', 'hostConnection'],
		});
	});

	test('validates all extension request parameters', async () => {
		const { service, protocol } = setup();
		const inputs: readonly [string, unknown][] = [
			[DevContainerIsDockerAvailableExtensionMethod, {}],
			[DevContainerConnectExtensionMethod, null],
			[DevContainerConnectExtensionMethod, { ...config, connectionId: '' }],
			[DevContainerConnectExtensionMethod, { ...config, workspaceFolder: 'relative' }],
			[DevContainerConnectExtensionMethod, { ...config, workspaceFolder: '/repo\0' }],
			[DevContainerConnectExtensionMethod, { ...config, name: 1 }],
			[DevContainerConnectExtensionMethod, { ...config, resume: 'yes' }],
			[DevContainerDisconnectExtensionMethod, { connectionId: 1 }],
			[DevContainerStopExtensionMethod, { workspaceFolder: 'relative' }],
			[DevContainerRemoveExtensionMethod, { workspaceFolder: '/repo\0' }],
			[DevContainerRelaySendExtensionMethod, { connectionId: config.connectionId, data: {} }],
		];
		for (const [method, params] of inputs) {
			await assert.rejects(protocol.handleRequest(method, params)!, error => error instanceof ProtocolError && error.code === JsonRpcErrorCodes.InvalidParams);
		}
		assert.deepStrictEqual(service.connects, []);
	});

	test('rejects duplicate pending IDs and releases failed launches', async () => {
		const trust = new DeferredPromise<boolean>();
		const { protocol } = setup(() => trust.p);
		const connect = protocol.handleRequest(DevContainerConnectExtensionMethod, config)!;
		await assert.rejects(protocol.handleRequest(DevContainerConnectExtensionMethod, config)!, { code: JsonRpcErrorCodes.InvalidParams });
		await trust.complete(false);
		await assert.rejects(connect, { code: AhpErrorCodes.PermissionDenied });
		await assert.rejects(protocol.handleRequest(DevContainerConnectExtensionMethod, config)!, { code: AhpErrorCodes.PermissionDenied });
	});
});
