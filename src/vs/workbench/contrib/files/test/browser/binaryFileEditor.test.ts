/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { singlePagePager } from '../../../../../base/common/paging.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IGalleryExtension, SortBy, SortOrder } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionRecommendationNotificationService } from '../../../../../platform/extensionRecommendations/common/extensionRecommendations.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { BinaryEditorModel } from '../../../../common/editor/binaryEditorModel.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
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

	function ratedViewer(id: string, installCount: number, rating: number, verified: boolean): IExtension {
		return { ...viewer(id, installCount), publisherDomain: { verified, link: 'https://example.com' }, rating, ratingCount: 10 };
	}

	function setupEditor(extensions: IExtension[], recommendations?: IProductService['binaryFileViewerRecommendations'], ignore = false) {
		const services = workbenchInstantiationService(undefined, store);
		const telemetry = new TestExperimentTriggerTelemetryService();
		const getTreatment = sinon.stub().resolves(undefined);
		const refetch = store.add(new Emitter<void>());
		const queryGallery = sinon.stub().resolves(singlePagePager(extensions));
		const getExtensions = sinon.stub().resolves([]);
		const install = sinon.stub().callsFake(async (extension: IExtension) => extension);
		const onChange = store.add(new Emitter<IExtension | undefined>());
		const promptInstallFailure = sinon.stub().resolves();
		const local: IExtension[] = [];
		const openSearch = sinon.stub().resolves();
		const replaceEditors = sinon.stub().resolves();
		services.stub(IProductService, { binaryFileViewerRecommendations: recommendations });
		services.stub(IWorkbenchAssignmentService, { getTreatment, onDidRefetchAssignments: refetch.event });
		services.stub(ITelemetryService, telemetry);
		services.stub(IExtensionsWorkbenchService, { queryGallery, getExtensions, install, promptInstallFailure, local, openSearch, onChange: onChange.event, canInstall: async extension => extension.identifier.id === 'blocked' ? { value: 'Blocked' } : true });
		services.stub(IExtensionRecommendationNotificationService, { hasToIgnoreRecommendationNotifications: () => ignore, ignoredRecommendations: ['publisher.dismissed'] });
		services.stub(IExtensionIgnoredRecommendationsService, { ignoredRecommendations: ['ignored'] });
		services.stub(IOpenerService, {});
		services.stub(IEditorService, { replaceEditors });
		services.stub(IEditorResolverService, { getEditors: () => [upcastPartial<RegisteredEditorInfo>({ id: 'viewer.editor' })] });

		function createEditor(groupId: number) {
			const group = new TestEditorGroupView(groupId);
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

			return { editor, container, open, group };
		}

		return { ...createEditor(1), createEditor, queryGallery, getExtensions, getTreatment, refetch, telemetry, install, openSearch, replaceEditors, onChange, promptInstallFailure, local };
	}

	test('looks up a product viewer by ID outside the ranked results, but Find More still searches by format', async () => {
		const { open, container, getExtensions, queryGallery, openSearch, telemetry } = setupEditor([viewer('popular', 100_000)], { xlsx: 'Publisher.Viewer' });
		getExtensions.resolves([viewer('publisher.viewer', 10)]);
		await open('Budget.XLSX');
		const card = container.querySelector('.binary-editor-recommendation')!;
		card.querySelector<HTMLElement>(':scope > .monaco-link')!.click();
		await open('Other.xlsx');
		await open('Other.zip');

		assert.deepStrictEqual({
			requests: getExtensions.getCalls().map(call => [call.args[0], call.args[1].compatible]),
			name: card.querySelector('.viewer-details .monaco-link')?.textContent,
			more: openSearch.firstCall.args,
			ranked: queryGallery.getCalls().map(call => call.args[0].text),
			triggers: telemetry.triggers
		}, {
			requests: [[[{ id: 'Publisher.Viewer' }], true]],
			name: 'publisher.viewer',
			more: ['ext:xlsx'],
			ranked: ['ext:zip'],
			triggers: ['binaryFileViewerRecommendations.xlsx', 'binaryFileViewerRecommendations.zip']
		});
	});

	test('only looks up viewers when the warning becomes visible and skips cleared inputs', async () => {
		const { editor, open, getTreatment, telemetry, queryGallery } = setupEditor([]);
		editor.setVisible(false);
		await open('Cleared.zip');
		editor.clearInput();
		editor.setVisible(true);
		editor.setVisible(false);
		await open('Budget.xlsx');
		const hidden = [getTreatment.callCount, queryGallery.callCount, telemetry.triggers.length];
		editor.setVisible(true);
		editor.setVisible(false);
		editor.setVisible(true);
		await timeout(0);
		assert.deepStrictEqual([hidden, getTreatment.callCount, queryGallery.callCount, telemetry.triggers], [
			[0, 0, 0], 1, 1, ['binaryFileViewerRecommendations.xlsx']
		]);
	});

	test('respects dismissed extension notifications for ranked and pinned viewers', async () => {
		const dismissed = viewer('Publisher.Dismissed', 150_000);
		const ranked = setupEditor([dismissed, viewer('other', 80_000)]);
		const pinned = setupEditor([], { xlsx: dismissed.identifier.id });
		pinned.getExtensions.resolves([dismissed]);
		await ranked.open('Budget.xlsx');
		await pinned.open('Budget.xlsx');
		assert.deepStrictEqual([ranked, pinned].map(({ container }) => container.querySelector('.viewer-details .monaco-link')?.textContent), ['other', undefined]);
	});

	test('a per-format treatment overrides product suppression and can be removed or disabled on refetch', async () => {
		const { open, container, getExtensions, getTreatment, queryGallery, refetch, telemetry } = setupEditor([], { xlsx: 'none', docx: 'publisher.word' });
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const name = () => container.querySelector('.viewer-details .monaco-link')?.textContent;
		await open('Budget.xlsx');
		const suppressed = [name(), getExtensions.callCount, queryGallery.callCount];
		getExtensions.resolves([viewer('publisher.viewer', 10, '*')]);
		getTreatment.withArgs('binaryFileViewerRecommendations.xlsx').resolves('publisher.viewer');
		refetch.fire();
		await timeout(0);
		const enabled = name();
		container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!.focus();
		getTreatment.withArgs('binaryFileViewerRecommendations.xlsx').resolves(undefined);
		refetch.fire();
		await timeout(0);
		const restored = [name(), document.activeElement === container.querySelector('.monaco-button:not(.secondary)')];
		getTreatment.withArgs('binaryFileViewerRecommendations.docx').resolves('none');
		await open('Report.docx');

		assert.deepStrictEqual({
			suppressed, enabled, restored, disabled: name(), requests: getExtensions.getCalls().map(call => call.args[0]),
			ranked: queryGallery.callCount, triggers: telemetry.triggers
		}, {
			suppressed: [undefined, 0, 0], enabled: 'publisher.viewer', restored: [undefined, true], disabled: undefined,
			requests: [[{ id: 'publisher.viewer' }]], ranked: 0, triggers: ['binaryFileViewerRecommendations.xlsx', 'binaryFileViewerRecommendations.docx']
		});
	});

	test('a changed treatment cancels the previous lookup and cannot reuse a different viewer from the cache', async () => {
		const { open, container, getExtensions, getTreatment, refetch } = setupEditor([], { xlsx: 'publisher.first' });
		const pending = new DeferredPromise<IExtension[]>();
		getExtensions.onFirstCall().returns(pending.p);
		getExtensions.onSecondCall().resolves([viewer('publisher.second', 20)]);
		await open('Budget.xlsx');
		const token: CancellationToken = getExtensions.firstCall.args[2];
		getTreatment.resolves('publisher.second');
		refetch.fire();
		await timeout(0);
		await pending.complete([viewer('publisher.first', 10)]);
		await timeout(0);
		assert.deepStrictEqual([
			token.isCancellationRequested, getExtensions.secondCall.args[0], container.querySelector('.viewer-details .monaco-link')?.textContent
		], [true, [{ id: 'publisher.second' }], 'publisher.second']);
	});

	test('does not substitute another viewer for deprecated, unavailable or incompatible pins', async () => {
		const pinned = viewer('publisher.viewer', 100_000);
		for (const result of [
			[], [{ ...pinned, deprecationInfo: {} }], [{ ...pinned, gallery: upcastPartial<IGalleryExtension>({ deprecationInfo: { source: 'marketplace' } }) }],
			[viewer('publisher.other', 100_000)], [viewer('publisher.viewer', 100_000, '*.docx')], [{ ...pinned, state: ExtensionState.Installed }]
		]) {
			const { open, container, getExtensions, queryGallery } = setupEditor([viewer('popular', 200_000)], { xlsx: 'publisher.viewer' });
			getExtensions.resolves(result);
			await open('Budget.xlsx');
			assert.deepStrictEqual([container.querySelector('.binary-editor-recommendation'), queryGallery.callCount], [null, 0]);
		}
	});

	test('offers the most installed matching, installable viewer and reopens the original file', async () => {
		const best = viewer('viewer', 90_000, '**/*.{xls,xlsx}');
		const { container, open, group, queryGallery, install, openSearch, replaceEditors } = setupEditor([
			viewer('other-format', 200_000, '*.xls'), viewer('generic', 180_000, '*'), viewer('any-file', 170_000, '*.*'),
			viewer('ignored', 150_000), viewer('blocked', 100_000), viewer('below-threshold', 50_000), viewer('runner-up', 50_001), best
		]);
		const input = await open('Budget.XLSX');
		const query = queryGallery.firstCall.args[0];
		const card = container.querySelector('.binary-editor-recommendation')!;
		card.querySelector<HTMLElement>(':scope > .monaco-link')!.click();
		card.querySelector<HTMLElement>('.monaco-button')!.click();
		await timeout(0);

		assert.deepStrictEqual({
			query: [query.text, query.sortBy, query.sortOrder, query.compatible],
			name: card.querySelector('.viewer-details .monaco-link')?.textContent,
			search: openSearch.firstCall.args,
			install: install.firstCall.args,
			replace: replaceEditors.firstCall.args
		}, {
			query: ['ext:xlsx', SortBy.InstallCount, SortOrder.Descending, true],
			name: 'viewer',
			search: ['ext:xlsx'],
			install: [best, { enable: true }],
			replace: [[{ editor: input, replacement: { resource: input.resource, options: { override: 'viewer.editor', pinned: false } } }], group]
		});
	});

	test('excludes deprecated viewers from both the recommendation and the install cutoff', async () => {
		const { container, open } = setupEditor([
			{ ...ratedViewer('deprecated', 400_000, 5, true), deprecationInfo: {} },
			{ ...ratedViewer('marketplace-deprecated', 300_000, 5, true), gallery: upcastPartial<IGalleryExtension>({ deprecationInfo: { source: 'marketplace' } }) },
			viewer('popular', 100_000), ratedViewer('verified', 80_000, 4, true)
		]);
		await open('Budget.xlsx');
		assert.strictEqual(container.querySelector('.viewer-details .monaco-link')?.textContent, 'verified');
	});

	test('prefers verified publishers then rating within strictly 30% of the most installed eligible viewer', async () => {
		const preferred = ratedViewer('viewer', 70_001, 4.2, true);
		const { container, open, install } = setupEditor([
			viewer('other-format', 250_000, '*.xls'), ratedViewer('blocked', 200_000, 5, true),
			ratedViewer('popular', 100_000, 5, false), ratedViewer('verified', 90_000, 4.1, true),
			preferred, ratedViewer('exactly-30-percent-less', 70_000, 5, true)
		]);
		await open('Budget.xlsx');
		container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!.click();
		assert.strictEqual(install.firstCall.args[0], preferred);
	});

	test('uses rating among unverified viewers and keeps the more installed viewer on a tie', async () => {
		const { container, open } = setupEditor([
			viewer('unrated', 70_000), ratedViewer('runner-up', 65_000, 4, false),
			ratedViewer('best', 60_000, 4.5, false), ratedViewer('tied', 55_000, 4.5, false),
			ratedViewer('below-minimum', 50_000, 5, true)
		]);
		await open('Budget.xlsx');
		assert.strictEqual(container.querySelector('.viewer-details .monaco-link')?.textContent, 'best');
	});

	test('reuses gallery results but checks selectors and install state for each file', async () => {
		let state = ExtensionState.Uninstalled;
		const candidate = { ...viewer('viewer', 90_000), get state() { return state; } };
		const { open, queryGallery, container, onChange, install, replaceEditors } = setupEditor([viewer('budget', 100_000, 'Budget.xlsx'), candidate]);
		await open('Budget.xlsx');
		const name = () => container.querySelector('.viewer-details .monaco-link')?.textContent;
		const budget = name();
		await open('Other.xlsx');
		const other = name();
		state = ExtensionState.Installed;
		onChange.fire(candidate);
		const button = container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!;
		button.click();
		await open('Third.xlsx');
		assert.deepStrictEqual([queryGallery.callCount, budget, other, button.textContent, install.callCount, replaceEditors.callCount, name()], [1, 'budget', 'viewer', 'Open', 0, 1, undefined]);
	});

	test('bounds automatic manifest requests even if a gallery returns too many results', async () => {
		const getManifest = sinon.stub().resolves(null);
		const { open, queryGallery } = setupEditor(Array.from({ length: 100 }, (_, i) => ({ ...viewer(`extension${i}`, 80_000), getManifest })));
		await open('Budget.xlsx');
		assert.deepStrictEqual([queryGallery.firstCall.args[0].pageSize, getManifest.callCount], [25, 25]);
	});

	test('shares an in-flight search across groups without cancelling it when one closes', async () => {
		const first = setupEditor([]);
		const second = first.createEditor(2);
		const pending = new DeferredPromise<IExtension[]>();
		first.queryGallery.returns(pending.p.then(singlePagePager));
		await Promise.all([first.open('Budget.xlsx'), second.open('Other.xlsx')]);
		first.editor.clearInput();
		const token: CancellationToken = first.queryGallery.firstCall.args[1];
		await pending.complete([viewer('budget', 100_000, 'Budget.xlsx'), viewer('viewer', 80_000)]);
		await timeout(0);
		assert.deepStrictEqual([
			first.queryGallery.callCount, token.isCancellationRequested, first.container.querySelector('.binary-editor-recommendation'),
			second.container.querySelector('.viewer-details .monaco-link')?.textContent
		], [1, false, null, 'viewer']);
	});

	test('retries a cancelled or failed search without evicting its replacement', async () => {
		const { open, container, queryGallery } = setupEditor([viewer('viewer', 80_000)]);
		const pending = new DeferredPromise<IExtension[]>();
		queryGallery.onFirstCall().returns(pending.p.then(singlePagePager));
		queryGallery.onSecondCall().rejects(new Error('Gallery unavailable'));
		await open('First.xlsx');
		await open('Second.xlsx');
		await open('Third.xlsx');
		await pending.error(new CancellationError());
		await open('Fourth.xlsx');
		assert.deepStrictEqual([queryGallery.callCount, container.querySelector('.viewer-details .monaco-link')?.textContent], [3, 'viewer']);
	});

	test('recovers when a previous input cancels a shared manifest request', async () => {
		const extension = viewer('viewer', 80_000);
		const pending = new DeferredPromise<null>();
		const getManifest = sinon.stub().callsFake(extension.getManifest);
		getManifest.onFirstCall().returns(pending.p);
		getManifest.onSecondCall().returns(pending.p);
		const { open, container, queryGallery } = setupEditor([{ ...extension, getManifest }]);
		await open('Budget.xlsx');
		await open('Other.xlsx');
		await pending.error(new CancellationError());
		await timeout(0);
		assert.deepStrictEqual([queryGallery.callCount, getManifest.callCount, container.querySelector('.viewer-details .monaco-link')?.textContent], [1, 3, 'viewer']);
	});

	test('offers standard recovery on failure, stays quiet on cancellation and opens after a successful retry', async () => {
		const extension = viewer('viewer', 80_000);
		const { open, container, install, promptInstallFailure, local, replaceEditors } = setupEditor([extension]);
		const error = new Error('Install failed');
		install.rejects(error);
		install.onSecondCall().rejects(new CancellationError());
		promptInstallFailure.onSecondCall().callsFake(async () => {
			local.push({ ...extension, state: ExtensionState.Installed });
		});
		await open('Budget.xlsx');
		const button = container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!;
		const click = async () => {
			button.click();
			await timeout(0);
			return [button.getAttribute('aria-disabled'), promptInstallFailure.callCount, replaceEditors.callCount];
		};
		assert.deepStrictEqual([await click(), await click(), await click(), promptInstallFailure.firstCall.args], [
			['false', 1, 0], ['false', 1, 0], ['false', 2, 1], [extension, { enable: true }, error]
		]);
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

	test('tries the alternate Marketplace URL before dropping a viewer logo that failed to load', async () => {
		const iconUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
		const iconUrlFallback = `${iconUrl}#fallback`;
		const { container, open } = setupEditor([{ ...viewer('viewer', 80_000), iconUrl, iconUrlFallback }]);
		await open('Budget.xlsx');
		const image = container.querySelector<HTMLImageElement>('.viewer-extension img')!;
		const primary = image.src;
		image.dispatchEvent(new Event('error'));
		const fallback = image.src;
		image.dispatchEvent(new Event('error'));
		assert.deepStrictEqual([primary, fallback, container.contains(image)], [iconUrl, iconUrlFallback, false]);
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

	test('checks later pages within the search limit even when compatibility filters out a page', async () => {
		const { container, open, queryGallery } = setupEditor([]);
		const getPage = sinon.stub().resolves([]);
		getPage.withArgs(2).resolves([viewer('viewer', 50_001)]);
		queryGallery.resolves({
			firstPage: [viewer('other-format', 100_000, '*.xls')], total: 100, pageSize: 10, getPage
		});
		await open('Budget.xlsx');
		assert.deepStrictEqual([getPage.callCount, container.querySelector('.viewer-details .monaco-link')?.textContent], [2, 'viewer']);
	});

	test('does not query for private suffixes, missing extensions, text formats or opted-out recommendations', async () => {
		const normal = setupEditor([]);
		await normal.open('pass.mynameismarry');
		await normal.open('no-extension');
		await normal.open('script.js');
		const ignored = setupEditor([], { xlsx: 'publisher.viewer' }, true);
		await ignored.open('Budget.xlsx');
		for (const editor of [normal, ignored]) {
			assert.deepStrictEqual([editor.getTreatment.callCount, editor.telemetry.triggers, editor.queryGallery.callCount, editor.getExtensions.callCount], [0, [], 0, 0]);
		}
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
