/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { PluginUpdatesService } from '../../../browser/aiCustomization/pluginUpdatesService.js';
import { ICustomizationHarnessService, ICustomizationMarketplaceInfo, ICustomizationMarketplaceManagementProvider, ICustomizationPluginUpdateCheck, ICustomizationPluginUpdateProvider, IHarnessDescriptor } from '../../../common/customizationHarnessService.js';

suite('PluginUpdatesService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(checkResult: () => Promise<readonly ICustomizationPluginUpdateCheck[]>, refreshAndCheckForUpdates: ICustomizationPluginUpdateProvider['refreshAndCheckForUpdates'] = checkResult, marketplaces: readonly ICustomizationMarketplaceInfo[] = []) {
		const updates: (readonly string[] | undefined)[] = [];
		const provider: ICustomizationPluginUpdateProvider = {
			onDidChangeUpdates: Event.None,
			checkForUpdates: checkResult,
			refreshAndCheckForUpdates,
			update: async plugins => {
				updates.push(plugins);
				return (plugins ?? []).map(plugin => {
					const [name, marketplace] = plugin.split('@');
					return { name, marketplace, success: true, changed: true };
				});
			},
		};
		const descriptor = new class extends mock<IHarnessDescriptor>() {
			override readonly pluginUpdateProvider = provider;
			override readonly marketplaceManagementProvider = new class extends mock<ICustomizationMarketplaceManagementProvider>() {
				override async list() { return marketplaces; }
			}();
		}();
		const sessionResource = URI.parse('agent-host-copilotcli:/session');
		const harnessService = new class extends mock<ICustomizationHarnessService>() {
			override readonly availableHarnesses = observableValue<readonly IHarnessDescriptor[]>('harnesses', []);
			override readonly activeSessionResource = observableValue('session', sessionResource);
			override getDescriptorForSession() { return descriptor; }
		}();
		const service = store.add(new PluginUpdatesService(harnessService));
		return { service, updates, harnessService };
	}

	test('tracks only plugins with a known update and updates them by spec', async () => {
		const { service, updates } = createService(async () => [
			{ name: 'stale', marketplace: 'mp', updateAvailable: true, installedVersion: '1.0.0', latestVersion: '2.0.0' },
			{ name: 'other', marketplace: 'mp', updateAvailable: true, installedVersion: '1.0.0', latestVersion: '1.1.0' },
			{ name: 'current', marketplace: 'mp', updateAvailable: false },
			{ name: 'unknown', marketplace: 'mp', updateAvailable: false, error: 'The marketplace catalog has not been fetched yet.' },
		]);
		await service.check();
		await service.update(service.updatesAvailable.get().slice(0, 1));
		await service.update();

		assert.deepStrictEqual({ available: service.updatesAvailable.get().map(check => check.name), updates }, {
			available: ['stale', 'other'],
			updates: [['stale@mp'], undefined],
		});
	});

	test('reports a failed check as an error instead of up to date', async () => {
		const { service } = createService(async () => { throw new Error('This chat is not active.'); });
		await service.check();
		const { checks, loading, error } = service.state.get();

		assert.deepStrictEqual({ checks, loading, error }, {
			checks: [],
			loading: false,
			error: 'This chat is not active.',
		});
	});

	test('a marketplace refresh can reveal an update without a cached result', async () => {
		const refreshed = new DeferredPromise<readonly ICustomizationPluginUpdateCheck[]>();
		const marketplaces: (string | undefined)[] = [];
		const { service } = createService(async () => [], (_session, marketplace) => {
			marketplaces.push(marketplace);
			return refreshed.p;
		});
		await service.check();
		const pending = service.check(true, 'org');
		await service.check();
		await refreshed.complete([{ name: 'plugin', marketplace: 'org', updateAvailable: true }]);
		const result = await pending;
		assert.deepStrictEqual({ marketplaces, available: result?.checks.map(check => check.name) }, {
			marketplaces: ['org'],
			available: ['plugin'],
		});
	});

	const manualMarketplace: ICustomizationMarketplaceInfo = { name: 'manual', source: 'org/plugins', available: true, isDefault: false, managed: false, autoUpdate: false };

	test('checks and applies only the selected manual plugin when an update is available', async () => {
		const refreshed: (string | undefined)[] = [];
		let available = false;
		const { service, updates } = createService(async () => [], async (_session, marketplace) => {
			refreshed.push(marketplace);
			return [
				{ name: 'selected', marketplace: 'manual', updateAvailable: available },
				{ name: 'other', marketplace: 'manual', updateAvailable: true },
				{ name: 'selected', marketplace: 'another', updateAvailable: true },
			];
		}, [manualMarketplace]);
		await service.check();
		const plugin = { name: 'selected', marketplace: 'manual' };
		const current = await service.checkAndApply(plugin);
		available = true;
		const updated = await service.checkAndApply(plugin);
		assert.deepStrictEqual({ current, updated, updates, refreshed }, {
			current: [{ ...plugin, success: true, changed: false, error: undefined }],
			updated: [{ ...plugin, success: true, changed: true }],
			updates: [['selected@manual']], refreshed: ['manual', 'manual'],
		});
	});

	test('bulk check-and-apply includes Team marketplaces, reports unavailable Team marketplaces, and excludes automatic and unknown ones', async () => {
		const marketplaces = [
			manualMarketplace,
			{ ...manualMarketplace, name: 'automatic', autoUpdate: true },
			{ ...manualMarketplace, name: 'managed', managed: true, autoUpdateManaged: true },
			{ ...manualMarketplace, name: 'team', team: true },
			{ ...manualMarketplace, name: 'team-automatic', team: true, autoUpdate: true },
			{ ...manualMarketplace, name: 'team-offline', team: true, available: false },
			{ ...manualMarketplace, name: 'builtin', isDefault: true, autoUpdate: undefined },
			{ ...manualMarketplace, name: 'offline', available: false },
			{ ...manualMarketplace, name: 'unknown', autoUpdate: undefined },
		];
		const { service, updates } = createService(async () => [], async () => [
			...marketplaces.filter(marketplace => marketplace.name !== 'team-offline').map(marketplace => ({ name: 'stale', marketplace: marketplace.name, updateAvailable: true })),
			{ name: 'current', marketplace: 'manual', updateAvailable: false },
			{ name: 'unknown', marketplace: 'manual', updateAvailable: false, error: 'Catalog unavailable' },
			{ name: 'offline', marketplace: 'team-offline', updateAvailable: false, error: 'Marketplace unavailable' },
			{ name: 'missing', marketplace: 'missing', updateAvailable: true },
		], marketplaces);
		await service.check();
		const result = await service.checkAndApply();
		assert.deepStrictEqual({ result, updates, updating: service.updating.get() }, {
			result: [
				{ name: 'current', marketplace: 'manual', success: true, changed: false, error: undefined },
				{ name: 'unknown', marketplace: 'manual', success: false, changed: false, error: 'Catalog unavailable' },
				{ name: 'offline', marketplace: 'team-offline', success: false, changed: false, error: 'Marketplace unavailable' },
				{ name: 'stale', marketplace: 'manual', success: true, changed: true },
				{ name: 'stale', marketplace: 'managed', success: true, changed: true },
				{ name: 'stale', marketplace: 'team', success: true, changed: true },
			],
			updates: [['stale@manual', 'stale@managed', 'stale@team']], updating: false,
		});
		assert.deepStrictEqual(await service.checkAndApply({ name: 'offline', marketplace: 'team-offline' }), [
			{ name: 'offline', marketplace: 'team-offline', success: false, changed: false, error: 'Marketplace unavailable' },
		]);
		await assert.rejects(service.checkAndApply({ name: 'stale', marketplace: 'automatic' }), /updated automatically/);
	});

	test('prevents overlapping check-and-apply operations and rejects stale session results', async () => {
		const refreshed = new DeferredPromise<readonly ICustomizationPluginUpdateCheck[]>();
		const { service, updates, harnessService } = createService(async () => [], () => refreshed.p, [manualMarketplace]);
		await service.check();
		const pending = service.checkAndApply();
		await assert.rejects(service.checkAndApply(), /already in progress/);
		harnessService.activeSessionResource.set(URI.parse('agent-host-copilotcli:/other'), undefined);
		await refreshed.complete([{ name: 'stale', marketplace: 'manual', updateAvailable: true }]);
		await assert.rejects(pending, /selected agent changed/);
		assert.deepStrictEqual({ updates, updating: service.updating.get() }, { updates: [], updating: false });
	});

	test('never applies an update after a failed check', async () => {
		const { service, updates } = createService(async () => [], async () => { throw new Error('Chat is not active'); }, [manualMarketplace]);
		await service.check();
		await assert.rejects(service.checkAndApply(), /Chat is not active/);
		assert.deepStrictEqual({ updates, updating: service.updating.get() }, { updates: [], updating: false });
	});
});
