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
import { IUpdate, State, StateType } from '../../common/update.js';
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

	async function createService(readOnlyPath?: string, directContentsWrite = false) {
		const configuration = new TestConfigurationService({ 'update.mode': 'default' });
		const available = store.add(new Emitter<void>());
		const downloaded = store.add(new Emitter<IUpdate>());
		const checks: string[] = [];
		let feedURL: string;
		const host: IDarwinUpdateHost = {
			onError: Event.None,
			onCheckingForUpdate: Event.None,
			onUpdateNotAvailable: Event.None,
			onUpdateAvailable: available.event,
			onUpdateDownloaded: downloaded.event,
			isPathWritable: async target => target !== readOnlyPath,
			isDirectContentsWriteEnabled: () => directContentsWrite,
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
		return { service, configuration, checks, request, available, downloaded };
	}

	test('automatic checks offer a download without prompting and never replace the approved update', async () => {
		const clock = sinon.useFakeTimers();
		const { service, checks, request, available, downloaded } = await createService(bundle);
		await clock.tickAsync(30_000);
		await service.downloadUpdate(false);
		assert.deepStrictEqual({ state: service.state, checks, url: request.firstCall.args[0].url }, {
			state: State.AvailableForDownload(update, true), checks: [], url: `${feed}?bg=true&u=none`,
		});

		await service.downloadUpdate(true);
		available.fire();
		downloaded.fire(update);
		await clock.tickAsync(5 * 60_000);
		await service.quitAndInstall();
		assert.deepStrictEqual({ state: service.state, checks, requests: request.callCount }, {
			state: State.Restarting(update), checks: [`${feed}?u=none`], requests: 1,
		});
	});

	test('direct contents writes only bypass the parent permission check on the resolved bundle', async () => {
		const results = [];
		for (const [readOnlyPath, direct] of [[undefined, false], [dirname(bundle), false], [dirname(bundle), true], [bundle, true]] as const) {
			const { service, request, checks } = await createService(readOnlyPath, direct);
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

	for (const statusCode of [200, 500]) {
		test(`late HTTP ${statusCode} after disabling and re-enabling updates cannot replace an explicit check`, async () => {
			const { service, configuration, request, checks } = await createService(bundle);
			const pending = new DeferredPromise<IRequestContext>();
			request.returns(pending.p);
			await service.checkForUpdates(false);
			for (const [mode, expected] of [['none', StateType.Disabled], ['manual', StateType.Idle]] as const) {
				await configuration.setUserConfiguration('update.mode', mode);
				const changed = Event.toPromise(Event.filter(service.onStateChange, state => state.type === expected));
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'update.mode' }));
				await changed;
			}
			await service.checkForUpdates(true);
			pending.complete({ res: { statusCode, headers: {} }, stream: bufferToStream(VSBuffer.fromString(JSON.stringify(update))) });
			await timeout(0);
			assert.deepStrictEqual({ state: service.state, checks }, { state: State.CheckingForUpdates(true), checks: [`${feed}?u=none`] });
		});
	}
});
