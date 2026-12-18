/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { SCMWorkingSetController } from '../../browser/workingSet.js';
import { ISCMHistoryProvider } from '../../common/history.js';
import { ISCMProvider, ISCMRepository, ISCMService } from '../../common/scm.js';

suite('SCMWorkingSetController', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const [focusedPart, preserveFocus] of [
		[Parts.PANEL_PART, true],
		[Parts.SIDEBAR_PART, true],
		[Parts.AUXILIARYBAR_PART, true],
		[Parts.EDITOR_PART, false]
	] as const) {
		test(`restores empty and saved working sets with focus in ${focusedPart}`, () => {
			const main = { id: 'main', name: 'main' };
			const historyItemRef = observableValue('historyItemRef', main);
			const provider = upcastPartial<ISCMProvider>({
				providerId: 'git',
				label: 'Git',
				historyProvider: constObservable(upcastPartial<ISCMHistoryProvider>({ historyItemRef }))
			});
			const scmService = upcastPartial<ISCMService>({
				repositories: [upcastPartial<ISCMRepository>({ provider })],
				onDidAddRepository: Event.None,
				onDidRemoveRepository: Event.None
			});
			const applied: Parameters<IEditorGroupsService['applyWorkingSet']>[] = [];
			const editorGroupsService = upcastPartial<IEditorGroupsService>({
				saveWorkingSet: name => ({ id: name, name }),
				applyWorkingSet: async (...args) => {
					applied.push(args);
					return true;
				}
			});
			const configurationService = new TestConfigurationService({ 'scm.workingSets.enabled': true, 'scm.workingSets.default': 'empty' });
			const layoutService = upcastPartial<IWorkbenchLayoutService>({ hasFocus: part => part === focusedPart });
			disposables.add(new SCMWorkingSetController(configurationService, editorGroupsService, scmService, disposables.add(new TestStorageService()), layoutService));

			historyItemRef.set({ id: 'topic', name: 'topic' }, undefined);
			historyItemRef.set(main, undefined);

			assert.deepStrictEqual(applied, [
				['empty', { preserveFocus }],
				[{ id: 'main', name: 'main' }, { preserveFocus }]
			]);
		});
	}
});
