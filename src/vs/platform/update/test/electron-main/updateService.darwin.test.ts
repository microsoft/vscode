/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'fs/promises';
import { tmpdir } from 'os';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { dirname, join } from '../../../../base/common/path.js';
import { IRequestContext } from '../../../../base/parts/request/common/request.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { NullLogService } from '../../../log/common/log.js';
import { IMeteredConnectionService } from '../../../meteredConnection/common/meteredConnection.js';
import { IProductService } from '../../../product/common/productService.js';
import { IRequestService } from '../../../request/common/request.js';
import { IApplicationStorageMainService } from '../../../storage/electron-main/storageMainService.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { DisablementReason, IUpdate, State, StateType, UpdateType } from '../../common/update.js';
import { DarwinUpdateService, IDarwinUpdateHost } from '../../electron-main/updateService.darwin.js';

suite('DarwinUpdateService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const update = { version: 'next', productVersion: '1.1.0', url: 'https://update.example/download' };
	const feed = 'https://update.example/api/update/darwin-universal/stable/current';
	let root: string;
	let bundle: string;

	setup(async () => {
		root = await mkdtemp(join(tmpdir(), 'vscode-darwin-update-'));
		const target = join(root, 'Applications', 'Code.app');
		await mkdir(target, { recursive: true });
		await symlink(target, join(root, 'Link.app'), 'junction');
		bundle = await realpath(target);
	});

	teardown(async () => {
		sinon.restore();
		await rm(root, { recursive: true, force: true });
	});

	async function createService(options?: { directContentsWrite?: boolean; updateChecksDisabled?: boolean }) {
		const configuration = new TestConfigurationService({ 'update.mode': 'default' });
		const error = store.add(new Emitter<{ message: string }>());
		const available = store.add(new Emitter<void>());
		const notAvailable = store.add(new Emitter<void>());
		const downloaded = store.add(new Emitter<IUpdate>());
		const checks: string[] = [];
		const writeErrors = new Map<string, string>();
		let feedURL: string;
		const host: IDarwinUpdateHost = {
			onError: error.event,
			onCheckingForUpdate: Event.None,
			onUpdateNotAvailable: notAvailable.event,
			onUpdateAvailable: available.event,
			onUpdateDownloaded: downloaded.event,
			updateChecksDisabled: options?.updateChecksDisabled ?? false,
			checkWriteAccess: async target => {
				const code = writeErrors.get(target);
				if (code) {
					throw Object.assign(new Error(code), { code });
				}
			},
			isDirectContentsWriteEnabled: () => options?.directContentsWrite ?? false,
			registerEarlyStaging: () => { },
			setFeedURL: url => { feedURL = url; },
			checkForUpdates: () => checks.push(feedURL),
			quitAndInstall: () => { },
		};
		const request = sinon.stub<Parameters<IRequestService['request']>, Promise<IRequestContext>>().resolves({
			res: { statusCode: 200, headers: {} },
			stream: bufferToStream(VSBuffer.fromString(JSON.stringify(update))),
		});
		const initialized = new DeferredPromise<void>();
		const service = store.add(new class extends DarwinUpdateService {
			protected override get host() { return host; }
			protected override async initialize(): Promise<void> {
				await super.initialize();
				initialized.complete();
			}
		}(
			upcastPartial<ILifecycleMainService>({ when: async () => { }, setRelaunchHandler: () => { }, quit: async () => false, onWillShutdown: Event.None }),
			configuration,
			NullTelemetryService,
			upcastPartial<IEnvironmentMainService>({ isBuilt: true, appRoot: join(root, 'Link.app', 'Contents', 'Resources', 'app') }),
			upcastPartial<IRequestService>({ request }),
			store.add(new NullLogService()),
			upcastPartial<IProductService>({ updateUrl: 'https://update.example', darwinUniversalAssetId: 'darwin-universal', commit: 'current', quality: 'stable', version: '1.0.0' }),
			upcastPartial<IApplicationStorageMainService>({ whenReady: Promise.resolve(), get: () => JSON.stringify({ commit: 'current' }) }),
			upcastPartial<IMeteredConnectionService>({ isConnectionMetered: false, onDidChangeIsConnectionMetered: Event.None }),
		));
		await initialized.p;

		async function disableAndReenable() {
			for (const [mode, expected] of [['none', StateType.Disabled], ['manual', StateType.Idle]] as const) {
				await configuration.setUserConfiguration('update.mode', mode);
				const changed = Event.toPromise(Event.filter(service.onStateChange, state => state.type === expected));
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'update.mode' }));
				await changed;
			}
		}

		return { service, host, checks, request, error, available, notAvailable, downloaded, writeErrors, disableAndReenable };
	}

	test('automatic checks offer a download without prompting and never replace the approved update', async () => {
		const clock = sinon.useFakeTimers();
		const { service, checks, request, available, downloaded, writeErrors } = await createService();
		writeErrors.set(bundle, 'EACCES');
		const offered = Event.toPromise(Event.filter(service.onStateChange, state => state.type === StateType.AvailableForDownload));
		await clock.tickAsync(30_000);
		await offered;
		await service.downloadUpdate(false);
		assert.deepStrictEqual({ state: service.state, checks, url: request.firstCall.args[0].url }, {
			state: State.AvailableForDownload(update, true), checks: [], url: `${feed}?bg=true&u=none`,
		});

		await service.downloadUpdate(true);
		available.fire();
		downloaded.fire(update);
		writeErrors.clear();
		await clock.tickAsync(5 * 60_000);
		await service.quitAndInstall();
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.Restarting(update), checks: [`${feed}?u=none`], requests: 1,
		});
	});

	test('direct contents writes only bypass the parent permission check on the resolved bundle', async () => {
		const results = [];
		for (const [deniedPath, directContentsWrite] of [[undefined, false], [dirname(bundle), false], [dirname(bundle), true], [bundle, true]] as const) {
			const { service, request, checks, writeErrors } = await createService({ directContentsWrite });
			if (deniedPath) {
				writeErrors.set(deniedPath, 'EACCES');
			}
			await service.checkForUpdates(false);
			results.push({ feedChecks: request.callCount, downloads: checks.length });
		}
		assert.deepStrictEqual(results, [
			{ feedChecks: 0, downloads: 1 },
			{ feedChecks: 1, downloads: 0 },
			{ feedChecks: 0, downloads: 1 },
			{ feedChecks: 1, downloads: 0 },
		]);
	});

	test('read-only volumes never offer a helper download but explicit checks still report the native error', async () => {
		const { service, checks, request, writeErrors, error } = await createService();
		writeErrors.set(bundle, 'EROFS');
		await service.checkForUpdates(false);
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.Idle(UpdateType.Archive), checks: [], requests: 0,
		});

		await service.checkForUpdates(true);
		const reported = Event.toPromise(service.onStateChange);
		error.fire({ message: 'Read-only volume' });
		assert.deepStrictEqual({ state: await reported, checks }, {
			state: State.Idle(UpdateType.Archive, 'Read-only volume'), checks: [`${feed}?u=none`],
		});
	});

	test('Squirrel DISABLE_UPDATE_CHECK also disables direct feed requests', async () => {
		const { service, checks, request, writeErrors } = await createService({ updateChecksDisabled: true });
		writeErrors.set(bundle, 'EACCES');
		await service.checkForUpdates(false);
		await service.checkForUpdates(true);
		await service.isLatestVersion();
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.Disabled(DisablementReason.DisabledByEnvironment), checks: [], requests: 0,
		});
	});

	test('automatic checks follow permission changes, including while a download is offered', async () => {
		const { service, checks, request, notAvailable, writeErrors } = await createService();
		await service.checkForUpdates(false);
		notAvailable.fire();

		writeErrors.set(dirname(bundle), 'EPERM');
		const offered = Event.toPromise(Event.filter(service.onStateChange, state => state.type === StateType.AvailableForDownload));
		await service.checkForUpdates(false);
		assert.deepStrictEqual(await offered, State.AvailableForDownload(update, true));
		await service.checkForUpdates(false);
		writeErrors.clear();
		await service.checkForUpdates(false);
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.CheckingForUpdates(false), checks: [`${feed}?bg=true&u=none`, `${feed}?bg=true&u=none`], requests: 1,
		});
	});

	test('losing write access after download preserves the pending update on restart', async () => {
		const { service, checks, request, available, downloaded, writeErrors } = await createService();
		await service.checkForUpdates(false);
		available.fire();
		downloaded.fire(update);
		writeErrors.set(bundle, 'EACCES');
		await service.quitAndInstall({ unattended: true });
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.Restarting(update), checks: [`${feed}?bg=true&u=none`], requests: 1,
		});
	});

	test('a late permission check cannot start a download after disabling and re-enabling updates', async () => {
		const { service, host, checks, request, disableAndReenable } = await createService();
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<void>();
		sinon.stub(host, 'checkWriteAccess').callsFake(async () => {
			started.complete();
			await pending.p;
		});
		const check = service.checkForUpdates(false);
		await started.p;
		await disableAndReenable();
		pending.complete();
		await check;
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.Idle(UpdateType.Archive), checks: [], requests: 0,
		});
	});

	for (const statusCode of [200, 500]) {
		test(`late HTTP ${statusCode} after disabling and re-enabling updates cannot replace an explicit check`, async () => {
			const { service, checks, request, writeErrors, disableAndReenable } = await createService();
			writeErrors.set(bundle, 'EACCES');
			const pending = new DeferredPromise<IRequestContext>();
			request.returns(pending.p);
			await service.checkForUpdates(false);
			await disableAndReenable();
			await service.checkForUpdates(true);
			pending.complete({ res: { statusCode, headers: {} }, stream: bufferToStream(VSBuffer.fromString(JSON.stringify(update))) });
			await timeout(0);
			assert.deepStrictEqual({ state: service.state, checks }, { state: State.CheckingForUpdates(true), checks: [`${feed}?u=none`] });
		});
	}
});
