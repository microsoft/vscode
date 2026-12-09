/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { WrappedUsageTracker, wrappedUsageStorageKey } from '../../browser/wrappedUsage.js';
import { parseWrappedUsage } from '../../common/wrapped.js';
import { wrappedEnabledSetting } from '../../common/wrappedConfiguration.js';

suite('VS Code Wrapped usage tracking', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('does not track while disabled and resumes when re-enabled', async () => {
		const clock = sinon.useFakeTimers({ now: new Date(2026, 5, 1), toFake: ['Date', 'setInterval', 'clearInterval'] });
		const disposables = store.add(new DisposableStore());
		try {
			const configuration = new TestConfigurationService({ [wrappedEnabledSetting]: false });
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const storage = disposables.add(new InMemoryStorageService());
			disposables.add(new WrappedUsageTracker(
				storage,
				new class extends mock<IEditorService>() { override activeTextEditorLanguageId = 'typescript'; },
				new class extends mock<ILanguageService>() { override getLanguageName() { return 'TypeScript'; } },
				new class extends mock<IExtensionService>() {
					override extensions = [];
					override getExtensionsStatus() { return {}; }
				},
				new class extends mock<IHostService>() { override hasFocus = true; },
				configuration,
			));
			const minutes = () => parseWrappedUsage(storage.get(wrappedUsageStorageKey(2026), StorageScope.APPLICATION))?.languages.typescript?.minutes;
			const recorded = [];
			clock.tick(120_000);
			recorded.push(minutes());
			for (const enabled of [true, false, true]) {
				await configuration.setUserConfiguration(wrappedEnabledSetting, enabled);
				configuration.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectedKeys: new Set([wrappedEnabledSetting]),
					change: { keys: [wrappedEnabledSetting], overrides: [] },
					affectsConfiguration: key => key === wrappedEnabledSetting,
				});
				clock.tick(120_000);
				recorded.push(minutes());
			}
			assert.deepStrictEqual(recorded, [undefined, 2, 2, 4]);
		} finally {
			disposables.dispose();
			clock.restore();
		}
	});
});
