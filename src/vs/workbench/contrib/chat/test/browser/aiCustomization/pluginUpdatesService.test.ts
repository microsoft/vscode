/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { getPluginUpdatesSectionBadge, IPluginUpdatesService, PluginUpdatesService } from '../../../browser/aiCustomization/pluginUpdatesService.js';
import { ICustomizationHarnessService, ICustomizationPluginUpdateCheck, ICustomizationPluginUpdateProvider, IHarnessDescriptor } from '../../../common/customizationHarnessService.js';

suite('PluginUpdatesService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(checkResult: () => Promise<readonly ICustomizationPluginUpdateCheck[]>) {
		const updates: (readonly string[] | undefined)[] = [];
		const provider: ICustomizationPluginUpdateProvider = {
			onDidChangeUpdates: Event.None,
			checkForUpdates: checkResult,
			refreshAndCheckForUpdates: checkResult,
			update: async plugins => {
				updates.push(plugins);
				return [];
			},
		};
		const sessionResource = URI.parse('agent-host-copilotcli:/session');
		const harnessService = new class extends mock<ICustomizationHarnessService>() {
			override readonly availableHarnesses = observableValue<readonly IHarnessDescriptor[]>('harnesses', []);
			override readonly activeSessionResource = observableValue('session', sessionResource);
			override getDescriptorForSession() { return { pluginUpdateProvider: provider } as IHarnessDescriptor; }
		}();
		const service = store.add(new PluginUpdatesService(harnessService));
		const instantiationService = store.add(new TestInstantiationService(new ServiceCollection([IPluginUpdatesService, service])));
		const badge = instantiationService.invokeFunction(getPluginUpdatesSectionBadge);
		return { service, badge, updates };
	}

	test('badges only plugins with a known update and updates them by spec', async () => {
		const { service, badge, updates } = createService(async () => [
			{ name: 'stale', marketplace: 'mp', updateAvailable: true, installedVersion: '1.0.0', latestVersion: '2.0.0' },
			{ name: 'other', marketplace: 'mp', updateAvailable: true, installedVersion: '1.0.0', latestVersion: '1.1.0' },
			{ name: 'current', marketplace: 'mp', updateAvailable: false },
			{ name: 'unknown', marketplace: 'mp', updateAvailable: false, error: 'The marketplace catalog has not been fetched yet.' },
		]);
		await service.check();
		const badgeBefore = badge.get();
		await service.update(service.updatesAvailable.get().slice(0, 1));
		await service.update();

		assert.deepStrictEqual({ badgeBefore, available: service.updatesAvailable.get().map(check => check.name), updates }, {
			badgeBefore: '2 plugin updates available',
			available: ['stale', 'other'],
			updates: [['stale@mp'], undefined],
		});
	});

	test('reports a failed check as an error instead of up to date', async () => {
		const { service, badge } = createService(async () => { throw new Error('This chat is not active.'); });
		await service.check();
		const { checks, loading, error } = service.state.get();

		assert.deepStrictEqual({ checks, loading, error, badge: badge.get() }, {
			checks: [],
			loading: false,
			error: 'This chat is not active.',
			badge: undefined,
		});
	});
});
