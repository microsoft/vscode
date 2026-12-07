/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { SCMHistoryViewModel } from '../../browser/scmHistoryViewPane.js';
import { ISCMHistoryItem, ISCMHistoryItemRef, ISCMHistoryProvider } from '../../common/history.js';
import { ISCMProvider, ISCMRepository, ISCMService, ISCMViewService } from '../../common/scm.js';

suite('SCMHistoryViewModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const currentRef: ISCMHistoryItemRef = { id: 'refs/heads/main', name: 'main', revision: 'a' };
	const remoteRef: ISCMHistoryItemRef = { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'a' };
	const baseRef: ISCMHistoryItemRef = { id: 'refs/remotes/upstream/main', name: 'upstream/main', revision: 'a' };
	const featureRef: ISCMHistoryItemRef = { id: 'refs/heads/feature', name: 'feature', revision: 'b' };
	const allRefs = [currentRef, remoteRef, baseRef, featureRef];

	function createViewModel() {
		const defaultFilter = observableValue<'auto' | 'all'>('defaultFilter', 'auto');
		const provideHistoryItemRefsCalls: (readonly string[] | undefined)[] = [];
		const historyProvider = new class extends mock<ISCMHistoryProvider>() {
			override readonly historyItemRef = constObservable(currentRef);
			override readonly historyItemRemoteRef = constObservable(remoteRef);
			override readonly historyItemBaseRef = constObservable(baseRef);

			override async provideHistoryItemRefs(refs?: string[]): Promise<ISCMHistoryItemRef[]> {
				provideHistoryItemRefsCalls.push(refs);
				return refs ? allRefs.filter(ref => refs.includes(ref.id)) : allRefs;
			}

			override async provideHistoryItems(): Promise<ISCMHistoryItem[]> {
				return [];
			}

			override async resolveHistoryItemRefsCommonAncestor(): Promise<string | undefined> {
				return undefined;
			}
		}();

		const repository = new class extends mock<ISCMRepository>() {
			override readonly provider = new class extends mock<ISCMProvider>() {
				override readonly providerId = 'git';
				override readonly label = 'Git';
				override readonly rootUri = URI.file('/repo');
				override readonly historyProvider = constObservable(historyProvider);
			}();
		}();

		const scmService = new class extends mock<ISCMService>() {
			override readonly repositoryCount = 1;
			override readonly repositories = [repository];
			override readonly onDidAddRepository = Event.None;
			override readonly onDidRemoveRepository = Event.None;
		}();

		const scmViewService = new class extends mock<ISCMViewService>() {
			override readonly activeRepository = constObservable({ repository, pinned: false });
			override readonly graphShowIncomingChangesConfig = constObservable(true);
			override readonly graphShowOutgoingChangesConfig = constObservable(true);
			override readonly graphDefaultHistoryFilterConfig = defaultFilter;
		}();

		const configurationService = new TestConfigurationService();
		const contextKeyService = store.add(new MockContextKeyService());
		const storageService = store.add(new TestStorageService());
		const extensionService = new class extends mock<IExtensionService>() {
			override readonly onWillStop = Event.None;
		}();

		const viewModel = store.add(new SCMHistoryViewModel(
			configurationService,
			contextKeyService,
			extensionService,
			scmService,
			scmViewService,
			storageService
		));

		return { viewModel, defaultFilter, storageService, provideHistoryItemRefsCalls };
	}

	function getStoredFilter(storageService: TestStorageService) {
		const value = storageService.get('scm.graphView.referencesFilter', StorageScope.WORKSPACE);
		return value ? JSON.parse(value) : [];
	}

	test('uses the configured default when the repository has no explicit filter', () => {
		const { viewModel, defaultFilter } = createViewModel();

		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'auto');

		defaultFilter.set('all', undefined);

		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'all');
	});

	test('persists explicit filters even when they match the configured default', () => {
		const { viewModel, defaultFilter, storageService } = createViewModel();
		defaultFilter.set('all', undefined);

		viewModel.setHistoryItemsFilter('auto');

		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'auto');
		assert.deepStrictEqual(getStoredFilter(storageService), [['git:Git:file:///repo', 'auto']]);

		viewModel.setHistoryItemsFilter('all');

		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'all');
		assert.deepStrictEqual(getStoredFilter(storageService), [['git:Git:file:///repo', 'all']]);

		defaultFilter.set('auto', undefined);

		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'all');
	});

	test('keeps an explicit Auto selection when the configured default changes', () => {
		const { viewModel, defaultFilter, storageService } = createViewModel();

		viewModel.setHistoryItemsFilter('auto');
		assert.deepStrictEqual(getStoredFilter(storageService), [['git:Git:file:///repo', 'auto']]);

		defaultFilter.set('all', undefined);

		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'auto');
	});

	test('resets a stale explicit filter to the configured default', async () => {
		const { viewModel, defaultFilter, provideHistoryItemRefsCalls } = createViewModel();
		defaultFilter.set('all', undefined);
		viewModel.setHistoryItemsFilter(['missing']);

		await viewModel.getHistoryItems();

		assert.deepStrictEqual(provideHistoryItemRefsCalls, [['missing'], undefined]);
		assert.strictEqual(viewModel.getHistoryItemsFilter(), 'all');
	});
});
