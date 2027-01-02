/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionLockQueue } from '../../../../platform/extensions/common/extensionLock.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../platform/extensions/common/extensions.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { extensionHostTerminationBudgetMs } from '../../../services/extensions/common/extensionHostProtocol.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { MainThreadExtensionServiceShape, MainThreadSecretStateShape } from '../../common/extHost.protocol.js';
import { IExtHostConfiguration } from '../../common/extHostConfiguration.js';
import { IExtensionModule } from '../../common/extHostExtensionActivator.js';
import { ExtHostExtensionLocks } from '../../common/extHostExtensionLockService.js';
import { AbstractExtHostExtensionService, IHostUtils } from '../../common/extHostExtensionService.js';
import { IExtHostInitDataService } from '../../common/extHostInitDataService.js';
import { IExtHostLanguageModels } from '../../common/extHostLanguageModels.js';
import { IExtHostLocalizationService } from '../../common/extHostLocalizationService.js';
import { IExtHostManagedSockets } from '../../common/extHostManagedSockets.js';
import { IExtHostTerminalService } from '../../common/extHostTerminalService.js';
import { IExtHostTunnelService } from '../../common/extHostTunnelService.js';
import { ExtensionRuntime } from '../../common/extHostTypes.js';
import { IExtHostWorkspace } from '../../common/extHostWorkspace.js';
import { AnyCallRPCProtocol } from '../common/testRPCProtocol.js';

class TestExtHostExtensionService extends AbstractExtHostExtensionService {

	readonly extensionRuntime = ExtensionRuntime.Node;

	/** What the entry point of every extension resolves to. */
	extensionModule: IExtensionModule = {};

	protected async _beforeAlmostReadyToRunExtensions(): Promise<void> { }

	protected _getEntryPoint(): string {
		return 'main';
	}

	protected async _loadCommonJSModule<T extends object | undefined>(): Promise<T> {
		return this.extensionModule as T;
	}

	protected _loadESMModule<T>(): Promise<T> {
		throw new Error('not supported');
	}

	async $setRemoteEnvironment(): Promise<void> { }

	override dispose(): void {
		super.dispose();
		// The extension host never disposes its registries, it exits instead
		this._myRegistry.dispose();
		this._globalRegistry.dispose();
	}
}

suite('ExtHostExtensionService - extension path index', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const unexpectedErrorHandler = errorHandler.getUnexpectedErrorHandler();
	teardown(() => setUnexpectedErrorHandler(unexpectedErrorHandler)); // `terminate` replaces it
	const healthy = extension('healthy');
	const missing = extension('missing');
	const delta = (toAdd: IExtensionDescription[] = [], toRemove: ExtensionIdentifier[] = []) => ({
		versionId: 2, toAdd, toRemove, myToAdd: toAdd.map(ext => ext.identifier), myToRemove: toRemove, addActivationEvents: {}
	});

	function extension(name: string, extensionLocation = URI.file(`/extensions/${name}`)): IExtensionDescription {
		return { ...nullExtensionDescription, identifier: new ExtensionIdentifier(`publisher.${name}`), extensionLocation, main: 'main.js' };
	}

	function createService(extensions: IExtensionDescription[], fsRealpath?: IHostUtils['fsRealpath']) {
		const exited = new DeferredPromise<void>();
		const rpcProtocol = { ...AnyCallRPCProtocol(), dispose: () => { } };
		const hostUtils: IHostUtils = { _serviceBrand: undefined, pid: undefined, exit: () => { void exited.complete(); }, fsRealpath };
		const warnings: string[] = [];
		const service = store.add(new class extends TestExtHostExtensionService {
			protected override async _beforeAlmostReadyToRunExtensions(): Promise<void> {
				// Node's startup installs the require interceptor, which first builds this index.
				await this.getExtensionPathIndex();
			}
		}(
			store.add(new TestInstantiationService()), hostUtils, rpcProtocol,
			new class extends mock<IExtHostWorkspace>() {
				override readonly onDidChangeWorkspace = Event.None;
				override get workspace() { return undefined; }
				override waitForInitializeCall() { return Promise.resolve(true); }
			},
			new class extends mock<IExtHostConfiguration>() {
				override getConfigProvider() { return new Promise<never>(() => { }); }
			},
			new class extends NullLogService {
				override warn(message: string) { warnings.push(message); }
			},
			new class extends mock<IExtHostInitDataService>() {
				override readonly extensions = { versionId: 1, allExtensions: extensions, myExtensions: extensions.map(ext => ext.identifier), activationEvents: {} };
				override readonly remote = { isRemote: false, authority: undefined, connectionData: null };
				override readonly autoStart = false;
			},
			{
				_serviceBrand: undefined, whenReady: Promise.resolve(), workspaceValue: () => undefined,
				globalValue: () => URI.file('/globalStorage'), onWillDeactivateAll: () => { },
			},
			new class extends mock<IExtHostTunnelService>() { },
			new class extends mock<IExtHostTerminalService>() {
				override dispose() { }
			},
			new class extends mock<IExtHostLocalizationService>() { },
			new class extends mock<IExtHostManagedSockets>() { },
			new class extends mock<IExtHostLanguageModels>() {
				override createLanguageModelAccessInformation() {
					return { onDidChange: Event.None, canSendRequest: () => undefined };
				}
			},
			new ExtHostExtensionLocks(rpcProtocol, hostUtils),
		));
		return { service, warnings, exited: exited.p };
	}

	test('missing directory does not block startup or healthy extension activation', () => runWithFakedTimers({}, async () => {
		const { service, warnings, exited } = createService([missing, healthy], async path => {
			if (path === missing.extensionLocation.fsPath) {
				throw Object.assign(new Error('missing directory'), { code: 'ENOENT' });
			}
			return path;
		});
		const index = await service.getExtensionPathIndex();
		await service.initialize();
		await service.$startExtensionHost(delta());
		let activated = false;
		service.extensionModule = { activate: async () => { activated = true; return {}; } };
		await service.$activate(healthy.identifier, { startup: false, extensionId: healthy.identifier, activationEvent: 'test' });
		assert.deepStrictEqual({
			healthy: index.findSubstr(URI.joinPath(healthy.extensionLocation, 'main.js'))?.identifier.value,
			missing: index.findSubstr(missing.extensionLocation),
			activated: activated && service.isActivated(healthy.identifier),
			warned: warnings.some(message => message.includes(missing.identifier.value)),
		}, { healthy: healthy.identifier.value, missing: undefined, activated: true, warned: true });
		service.terminate('test');
		await exited;
	}));

	test('delta skips missing directories and retries rejected realpaths', async () => {
		let exists = false;
		let attempts = 0;
		const { service } = createService([healthy], async path => {
			if (path === missing.extensionLocation.fsPath) {
				attempts++;
				if (!exists) {
					throw Object.assign(new Error('missing directory'), { code: 'ENOENT' });
				}
			}
			return path;
		});
		const index = await service.getExtensionPathIndex();
		await service.$deltaExtensions(delta([missing]));
		assert.deepStrictEqual([
			index.findSubstr(healthy.extensionLocation)?.identifier.value,
			index.findSubstr(missing.extensionLocation),
		], [healthy.identifier.value, undefined]);
		exists = true;
		await service.$deltaExtensions(delta([], [healthy.identifier]));
		assert.deepStrictEqual({
			sameIndex: index === await service.getExtensionPathIndex(),
			healthy: index.findSubstr(healthy.extensionLocation),
			missing: index.findSubstr(missing.extensionLocation)?.identifier.value,
			attempts,
		}, { sameIndex: true, healthy: undefined, missing: missing.identifier.value, attempts: 2 });
	});

	test('preserves resolved symlinks, successful caching and non-file URIs', async () => {
		const remote = extension('remote', URI.parse('vscode-remote://host/extensions/remote'));
		const resolved = URI.file('/resolved/healthy');
		const calls: string[] = [];
		const { service } = createService([healthy, remote], async path => { calls.push(path); return resolved.fsPath; });
		const index = await service.getExtensionPathIndex();
		await service.$deltaExtensions(delta());
		assert.deepStrictEqual({
			resolved: index.findSubstr(URI.joinPath(resolved, 'main.js'))?.identifier.value,
			original: index.findSubstr(healthy.extensionLocation),
			remote: index.findSubstr(URI.joinPath(remote.extensionLocation, 'main.js'))?.identifier.value,
			calls,
		}, { resolved: healthy.identifier.value, original: undefined, remote: remote.identifier.value, calls: [healthy.extensionLocation.fsPath] });
	});

	test('unexpected realpath errors reject the index', async () => {
		const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
		const { service, warnings } = createService([healthy], async () => { throw error; });
		await assert.rejects(service.getExtensionPathIndex(), err => err === error);
		assert.deepStrictEqual(warnings, []);
	});

	test('unexpected realpath errors leave the existing index intact on delta', async () => {
		const error = Object.assign(new Error('I/O error'), { code: 'EIO' });
		const { service } = createService([healthy], async path => {
			if (path === missing.extensionLocation.fsPath) {
				throw error;
			}
			return path;
		});
		const index = await service.getExtensionPathIndex();
		await assert.rejects(service.$deltaExtensions(delta([missing], [healthy.identifier])), err => err === error);
		assert.strictEqual(index.findSubstr(healthy.extensionLocation)?.identifier.value, healthy.identifier.value);
	});
});

suite('ExtHostExtensionService - extension locks on termination', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const unexpectedErrorHandler = errorHandler.getUnexpectedErrorHandler();
	teardown(() => setUnexpectedErrorHandler(unexpectedErrorHandler)); // `terminate` replaces it

	const extension: IExtensionDescription = {
		...nullExtensionDescription,
		identifier: new ExtensionIdentifier('publisher.extension'),
		enabledApiProposals: ['extensionLock'],
	};

	const closed = `The lock of extension 'publisher.extension' is no longer available because the extension is being deactivated.`;

	/**
	 * Starts an extension host with one activated extension, and logs what the extension host
	 * does to it and to the main thread.
	 */
	async function startExtensionHost(deactivate: () => Promise<void> | void = () => { }) {
		const log: string[] = [];
		const start = Date.now();
		const exited = new DeferredPromise<void>();
		const deactivated = new DeferredPromise<void>();

		// The main thread: it owns the lock and stores secrets, for as long as the proxies work
		const lockQueue = store.add(new ExtensionLockQueue());
		let areProxiesValid = true;
		const rpcProtocol = {
			...AnyCallRPCProtocol<Pick<MainThreadExtensionServiceShape, '$acquireExtensionLock' | '$releaseExtensionLock'> & Pick<MainThreadSecretStateShape, '$setPassword'>>({
				$acquireExtensionLock: (callId, extensionId) => lockQueue.acquire(callId, extensionId),
				$releaseExtensionLock: async callId => lockQueue.release(callId),
				$setPassword: async (_extensionId, key) => { log.push(areProxiesValid ? `secret '${key}' is stored` : `secret '${key}' is lost`); },
			}),
			dispose: () => {
				areProxiesValid = false;
				log.push('proxies are invalidated');
			},
		};

		const hostUtils: IHostUtils = {
			_serviceBrand: undefined,
			pid: undefined,
			exit: code => {
				log.push(`exit with code ${code} after ${Date.now() - start}ms`);
				void exited.complete();
			},
		};

		const service = store.add(new TestExtHostExtensionService(
			store.add(new TestInstantiationService()),
			hostUtils,
			rpcProtocol,
			new class extends mock<IExtHostWorkspace>() {
				override readonly onDidChangeWorkspace = Event.None;
				override get workspace() { return undefined; }
				override waitForInitializeCall() { return Promise.resolve(true); }
			},
			new class extends mock<IExtHostConfiguration>() {
				override getConfigProvider() { return new Promise<never>(() => { }); }
			},
			new NullLogService(),
			new class extends mock<IExtHostInitDataService>() {
				override readonly extensions = { versionId: 1, allExtensions: [extension], myExtensions: [extension.identifier], activationEvents: { [extension.identifier.value]: ['*'] } };
				override readonly remote = { isRemote: false, authority: undefined, connectionData: null };
				override readonly autoStart = true;
			},
			{
				_serviceBrand: undefined,
				whenReady: Promise.resolve(),
				workspaceValue: () => undefined,
				globalValue: () => URI.file('/globalStorage'),
				onWillDeactivateAll: () => { },
			},
			new class extends mock<IExtHostTunnelService>() { },
			new class extends mock<IExtHostTerminalService>() {
				override dispose() { }
			},
			new class extends mock<IExtHostLocalizationService>() { },
			new class extends mock<IExtHostManagedSockets>() { },
			new class extends mock<IExtHostLanguageModels>() {
				override createLanguageModelAccessInformation() {
					return { onDidChange: Event.None, canSendRequest: () => undefined };
				}
			},
			new ExtHostExtensionLocks(rpcProtocol, hostUtils),
		));

		const activated = new DeferredPromise<vscode.ExtensionContext>();
		service.extensionModule = {
			activate: async context => {
				void activated.complete(context);
				return {};
			},
			deactivate: () => {
				log.push('deactivate is called');
				void deactivated.complete();
				return deactivate();
			},
		};
		await service.initialize();

		return { service, log, start, exited, deactivated, context: await activated.p };
	}

	/**
	 * A task that stores a secret as its last step, once the test lets it.
	 */
	function createTask(log: string[], context: vscode.ExtensionContext) {
		const started = new DeferredPromise<void>();
		const proceed = new DeferredPromise<void>();
		return {
			started: started.p,
			proceed: () => proceed.complete(),
			run: async (token: vscode.CancellationToken) => {
				log.push('task starts');
				void started.complete();
				const listener = token.onCancellationRequested(() => log.push('task is told to wrap up'));
				try {
					await proceed.p;
					await context.secrets.store('token', 'refreshed');
				} finally {
					listener.dispose();
					log.push('task ends');
				}
			}
		};
	}

	test('the task that holds the lock finishes before the proxies are invalidated and before deactivate is called', () => runWithFakedTimers({}, async () => {
		const { service, log, exited, context } = await startExtensionHost();
		const task = createTask(log, context);

		const held = context.withLock(task.run);
		await task.started;
		log.push('--- terminate');
		service.terminate('test');
		await context.withLock(async () => log.push('late task starts')).then(undefined, error => log.push(`late call rejects: ${error.message}`));
		log.push('--- the task proceeds');
		task.proceed();
		await held;
		await exited.p;

		assert.deepStrictEqual(log, [
			'task starts',
			'--- terminate',
			'task is told to wrap up',
			`late call rejects: ${closed}`,
			'--- the task proceeds',
			`secret 'token' is stored`,
			'task ends',
			'proxies are invalidated',
			'deactivate is called',
			'exit with code 0 after 0ms',
		]);
	}));

	test('a task that does not finish in time is not waited for any longer, and deactivate is not called while it runs', () => runWithFakedTimers({}, async () => {
		const { service, log, exited, deactivated, context } = await startExtensionHost();
		const task = createTask(log, context);

		const held = context.withLock(task.run);
		await task.started;
		log.push('--- terminate');
		service.terminate('test');
		await exited.p;
		task.proceed();
		await held;
		await deactivated.p;

		assert.deepStrictEqual(log, [
			'task starts',
			'--- terminate',
			'task is told to wrap up',
			'proxies are invalidated',
			`exit with code 0 after ${extensionHostTerminationBudgetMs}ms`,
			`secret 'token' is lost`,
			'task ends',
			'deactivate is called',
		]);
	}));

	test('draining the locks ahead of the termination does not extend the time extensions get', () => runWithFakedTimers({}, async () => {
		const { service, log, start, exited, context } = await startExtensionHost(() => new Promise<void>(() => { }));
		const task = createTask(log, context);

		const held = context.withLock(task.run);
		await task.started;
		log.push('--- the main thread asks to drain the locks');
		const drained = service.$drainExtensionLocks().then(() => log.push(`locks are drained after ${Date.now() - start}ms`));
		await timeout(3000);
		task.proceed();
		await held;
		await drained;
		log.push('--- terminate');
		service.terminate('test');
		await exited.p;

		assert.deepStrictEqual(log, [
			'task starts',
			'--- the main thread asks to drain the locks',
			'task is told to wrap up',
			`secret 'token' is stored`,
			'task ends',
			'locks are drained after 3000ms',
			'--- terminate',
			'proxies are invalidated',
			'deactivate is called',
			`exit with code 0 after ${extensionHostTerminationBudgetMs}ms`,
		]);
	}));
});
