/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { singlePagePager } from '../../../../../base/common/paging.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SortBy, SortOrder } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionRecommendationNotificationService } from '../../../../../platform/extensionRecommendations/common/extensionRecommendations.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { BinaryEditorModel } from '../../../../common/editor/binaryEditorModel.js';
import { IEditorResolverService, RegisteredEditorInfo } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IExtensionIgnoredRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { TestEditorGroupView, TestEditorInput, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { BinaryFileEditor } from '../../browser/editors/binaryFileEditor.js';

suite('BinaryFileEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	function viewer(id: string, installCount: number, filenamePattern = '*.xlsx'): IExtension {
		return upcastPartial<IExtension>({
			identifier: { id }, displayName: id, publisherDisplayName: 'Publisher', installCount, state: ExtensionState.Uninstalled,
			getManifest: async () => ({
				name: id, publisher: 'publisher', version: '1.0.0', engines: { vscode: '*' },
				contributes: { customEditors: [{ viewType: `${id}.editor`, priority: 'option', selector: [{ filenamePattern }] }] }
			})
		});
	}

	function setupEditor(extensions: IExtension[], ignore = false) {
		const services = workbenchInstantiationService(undefined, store);
		const queryGallery = sinon.stub().resolves(singlePagePager(extensions));
		const install = sinon.stub().resolves();
		const openSearch = sinon.stub().resolves();
		const replaceEditors = sinon.stub().resolves();
		services.stub(IExtensionsWorkbenchService, { queryGallery, install, openSearch, canInstall: async extension => extension.identifier.id === 'blocked' ? { value: 'Blocked' } : true });
		services.stub(IExtensionRecommendationNotificationService, { hasToIgnoreRecommendationNotifications: () => ignore });
		services.stub(IExtensionIgnoredRecommendationsService, { ignoredRecommendations: ['ignored'] });
		services.stub(IOpenerService, {});
		services.stub(IEditorService, { replaceEditors });
		services.stub(IEditorResolverService, { getEditors: () => [upcastPartial<RegisteredEditorInfo>({ id: 'viewer.editor' })] });
		const group = new TestEditorGroupView(1);
		const editor = store.add(services.createInstance(BinaryFileEditor, group));
		const container = $('div');
		editor.create(container);
		editor.setVisible(true);

		async function open(name: string) {
			const resource = URI.file(`/private/${name}`).with({ query: 'secret.zip', fragment: 'private.pdf' });
			const input = group.activeEditor = store.add(new TestEditorInput(resource, 'test.file'));
			input.resolve = async () => store.add(new BinaryEditorModel(resource, input.getName(), store.add(new TestFileService())));
			await editor.setInput(input, {}, {}, CancellationToken.None);
			await timeout(0);
			return input;
		}

		return { editor, container, open, group, queryGallery, install, openSearch, replaceEditors };
	}

	test('offers the most installed matching, installable viewer and reopens the original file', async () => {
		const best = viewer('viewer', 90_000, '**/*.{xls,xlsx}');
		const { container, open, group, queryGallery, install, openSearch, replaceEditors } = setupEditor([
			viewer('other-format', 200_000, '*.xls'), viewer('generic', 180_000, '*'),
			viewer('ignored', 150_000), viewer('blocked', 100_000), best, viewer('runner-up', 50_001)
		]);
		const input = await open('Budget.XLSX');
		const query = queryGallery.firstCall.args[0];
		const card = container.querySelector('.binary-editor-recommendation')!;
		card.querySelector<HTMLElement>(':scope > .monaco-link')!.click();
		card.querySelector<HTMLElement>('.monaco-button')!.click();
		await timeout(0);

		assert.deepStrictEqual({
			query: [query.text, query.sortBy, query.sortOrder],
			name: card.querySelector('.viewer-details .monaco-link')?.textContent,
			search: openSearch.firstCall.args,
			install: install.firstCall.args,
			replace: replaceEditors.firstCall.args
		}, {
			query: ['ext:xlsx', SortBy.InstallCount, SortOrder.Descending],
			name: 'viewer',
			search: ['ext:xlsx'],
			install: [best, { enable: true }],
			replace: [[{ editor: input, replacement: { resource: input.resource, options: { override: 'viewer.editor' } } }], group]
		});
	});

	test('only demotes Open Anyway when a viewer appears and shows its verified publisher and rating', async () => {
		const { container, open, queryGallery } = setupEditor([]);
		const pending = new DeferredPromise<IExtension[]>();
		queryGallery.returns(pending.p.then(singlePagePager));
		await open('Budget.xlsx');
		const primary = () => container.querySelector('.monaco-button:not(.secondary)')?.textContent;
		const before = primary();
		await pending.complete([{
			...viewer('viewer', 80_000), publisherDomain: { verified: true, link: 'https://example.com' }, rating: 3.4, ratingCount: 12
		}]);
		await timeout(0);
		const after = primary();
		const verified = container.querySelector('.codicon-extensions-verified-publisher')?.getAttribute('aria-label');
		const stars = Array.from(container.querySelectorAll('.extension-ratings .codicon'), star => star.classList[1]);
		await open('other.private');
		assert.deepStrictEqual({ before, after, verified, stars, reset: primary() }, {
			before: 'Open Anyway', after: 'Install and Open', verified: 'Verified Publisher',
			stars: ['codicon-extensions-star-full', 'codicon-extensions-star-full', 'codicon-extensions-star-full', 'codicon-extensions-star-half', 'codicon-extensions-star-empty'],
			reset: 'Open Anyway'
		});
	});

	test('omits verification and stars for an unverified publisher with no reviews', async () => {
		const { container, open } = setupEditor([{
			...viewer('viewer', 80_000), publisherDomain: { verified: false, link: 'https://example.com' }, rating: 0, ratingCount: 0
		}]);
		await open('Budget.xlsx');
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.viewer-details [role=img], .monaco-button.secondary'), element => element.textContent), ['Open Anyway']);
	});

	test('requires more than 50,000 installs and preserves Open Anyway without a match', async () => {
		const { container, open } = setupEditor([viewer('viewer', 50_000)]);
		await open('Budget.xlsx');
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-button'), button => button.textContent), ['Open Anyway']);
	});

	test('checks later pages when the most popular results do not provide an editor', async () => {
		const { container, open, queryGallery } = setupEditor([]);
		queryGallery.resolves({
			firstPage: [viewer('other-format', 100_000, '*.xls')], total: 2, pageSize: 1,
			getPage: async () => [viewer('viewer', 50_001)]
		});
		await open('Budget.xlsx');
		assert.strictEqual(container.querySelector('.viewer-details .monaco-link')?.textContent, 'viewer');
	});

	test('does not query for private suffixes, missing extensions, text formats or opted-out recommendations', async () => {
		const normal = setupEditor([]);
		await normal.open('pass.mynameismarry');
		await normal.open('no-extension');
		await normal.open('script.js');
		const ignored = setupEditor([], true);
		await ignored.open('Budget.xlsx');
		assert.deepStrictEqual([normal.queryGallery.callCount, ignored.queryGallery.callCount], [0, 0]);
	});

	test('shows the warning without waiting for the gallery and cancels lookup when the input changes', async () => {
		const { container, open, queryGallery } = setupEditor([]);
		const pending = new DeferredPromise<IExtension[]>();
		queryGallery.returns(pending.p.then(singlePagePager));
		await open('Budget.xlsx');
		const token: CancellationToken = queryGallery.firstCall.args[1];
		const warning = container.querySelector('.monaco-button')?.textContent;
		await open('other.private');
		await pending.complete([viewer('viewer', 50_001)]);
		await timeout(0);
		assert.deepStrictEqual([warning, token.isCancellationRequested, container.querySelector('.binary-editor-recommendation')], ['Open Anyway', true, null]);
	});

	test('does not reopen a cleared input after a slow install', async () => {
		const { editor, container, open, install, replaceEditors } = setupEditor([viewer('viewer', 50_001)]);
		const pending = new DeferredPromise<void>();
		install.returns(pending.p);
		await open('Budget.xlsx');
		container.querySelector<HTMLElement>('.binary-editor-recommendation .monaco-button')!.click();
		editor.clearInput();
		await pending.complete();
		assert.deepStrictEqual([install.callCount, replaceEditors.callCount], [1, 0]);
	});
});
