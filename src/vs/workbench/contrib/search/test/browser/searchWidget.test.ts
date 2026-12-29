/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { defaultInputBoxStyles, defaultToggleStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IView } from '../../../../common/views.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { TestViewsService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import '../../browser/searchActionsNav.js';
import { SearchView } from '../../browser/searchView.js';
import { SearchWidget } from '../../browser/searchWidget.js';
import { SearchCommandIds } from '../../common/constants.js';

suite('SearchWidget', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let fixture: HTMLElement;

	setup(() => {
		fixture = document.createElement('div');
		document.body.appendChild(fixture);
	});

	teardown(() => fixture.remove());

	test('disposes the context lines toggle', () => {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				search: { searchEditor: { defaultNumberOfContextLines: 1 } }
			})
		}, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		const widget = disposables.add(instantiationService.createInstance(SearchWidget, fixture, {
			showContextToggle: true,
			inputBoxStyles: defaultInputBoxStyles,
			toggleStyles: defaultToggleStyles
		}));
		const toggle = fixture.querySelector<HTMLElement>('.codicon-search-show-context');
		assert.ok(toggle);

		widget.dispose();
		toggle.click();

		assert.strictEqual(toggle.getAttribute('aria-checked'), 'false');
	});

	test('Replace in Files switches between the search and replace inputs', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		const widget = disposables.add(instantiationService.createInstance(SearchWidget, fixture, {
			inputBoxStyles: defaultInputBoxStyles,
			toggleStyles: defaultToggleStyles
		}));

		let seedsSearchText = false;
		const searchView: Partial<SearchView> = {
			searchAndReplaceWidget: widget,
			updateTextFromFindWidgetOrSelection: () => seedsSearchText
		};
		instantiationService.stub(IViewsService, new class extends TestViewsService {
			override async openView<T extends IView>(): Promise<T | null> {
				return searchView as Partial<IView> as T;
			}
		});
		const replaceInFiles = async () => {
			await instantiationService.invokeFunction(CommandsRegistry.getCommand(SearchCommandIds.ReplaceInFilesActionId)!.handler);
			await timeout(0); // focus trackers report the blur of an input asynchronously
			return widget.searchInputHasFocus() ? 'search' : widget.replaceInputHasFocus() ? 'replace' : undefined;
		};

		const focused = [await replaceInFiles(), await replaceInFiles(), await replaceInFiles()];
		widget.searchInput?.inputBox.inputElement.blur();
		await timeout(0);
		seedsSearchText = true;
		focused.push(await replaceInFiles());

		assert.deepStrictEqual(focused, ['search', 'replace', 'search', 'replace']);
	});
});
