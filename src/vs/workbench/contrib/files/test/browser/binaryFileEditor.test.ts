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
import { TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { BinaryEditorModel } from '../../../../common/editor/binaryEditorModel.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { IEditorResolverService, RegisteredEditorInfo } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IExtensionManagementServer, IExtensionManagementServerService, IProfileAwareExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionIgnoredRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { TestEditorGroupView, TestEditorInput, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { BinaryFileEditor } from '../../browser/editors/binaryFileEditor.js';

suite('BinaryFileEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	function viewer(id: string, installCount: number, filenamePattern = '*.xlsx', when?: string): IExtension {
		return upcastPartial<IExtension>({
			identifier: { id }, displayName: id, publisherDisplayName: 'Publisher', installCount, state: ExtensionState.Uninstalled,
			getManifest: async () => ({
				name: id, publisher: 'publisher', version: '1.0.0', engines: { vscode: '*' },
				contributes: { customEditors: [{ viewType: `${id}.editor`, priority: 'option', selector: [{ filenamePattern }], when }] }
			})
		});
	}

	function setupEditor(extensions: IExtension[], recommendations?: IProductService['binaryFileViewerRecommendations'], ignore = false, remotePlatform?: TargetPlatform) {
		const services = workbenchInstantiationService(undefined, store);
		const telemetry = new TestExperimentTriggerTelemetryService();
		const getTreatment = sinon.stub().resolves(undefined);
		const refetch = store.add(new Emitter<void>());
		const queryGallery = sinon.stub().resolves(singlePagePager(extensions));
		const getExtensions = sinon.stub().resolves([]);
		const install = sinon.stub().callsFake(async (extension: IExtension) => extension);
		const onChange = store.add(new Emitter<IExtension | undefined>());
		const ignored = ['ignored'];
		const onIgnored = store.add(new Emitter<void>());
		const promptInstallFailure = sinon.stub().resolves();
		const local: IExtension[] = [];
		const openSearch = sinon.stub().resolves();
		const replaceEditors = sinon.stub().resolves();
		services.stub(IProductService, { binaryFileViewerRecommendations: recommendations });
		services.stub(IWorkbenchAssignmentService, { getTreatment, onDidRefetchAssignments: refetch.event });
		services.stub(ITelemetryService, telemetry);
		services.stub(IExtensionManagementServerService, {
			localExtensionManagementServer: null,
			remoteExtensionManagementServer: remotePlatform ? upcastPartial<IExtensionManagementServer>({
				extensionManagementService: upcastPartial<IProfileAwareExtensionManagementService>({ getTargetPlatform: async () => remotePlatform })
			}) : null
		});
		services.stub(IExtensionsWorkbenchService, { queryGallery, getExtensions, install, promptInstallFailure, local, openSearch, onChange: onChange.event, canInstall: async extension => extension.identifier.id === 'blocked' ? { value: 'Blocked' } : true });
		services.stub(IExtensionRecommendationNotificationService, { hasToIgnoreRecommendationNotifications: () => ignore, ignoredRecommendations: ['publisher.dismissed'] });
		services.stub(IExtensionIgnoredRecommendationsService, { ignoredRecommendations: ignored, onDidChangeIgnoredRecommendations: onIgnored.event });
		services.stub(IOpenerService, {});
		services.stub(IEditorService, { replaceEditors });
		services.stub(IEditorResolverService, { getEditors: () => [upcastPartial<RegisteredEditorInfo>({ id: 'publisher.viewer.editor' })] });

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

		return { ...createEditor(1), createEditor, queryGallery, getExtensions, getTreatment, refetch, telemetry, install, openSearch, replaceEditors, onChange, promptInstallFailure, local, ignored, onIgnored };
	}

	function setupPinnedEditor(extension = viewer('publisher.viewer', 10)) {
		const editor = setupEditor([], { xlsx: extension.identifier.id });
		editor.getExtensions.resolves([extension]);
		return editor;
	}

	test('looks up a product viewer by ID, but Find More still searches by format', async () => {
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
			searches: queryGallery.getCalls().map(call => call.args[0].text),
			triggers: telemetry.triggers
		}, {
			requests: [[[{ id: 'Publisher.Viewer' }], true]],
			name: 'publisher.viewer',
			more: ['ext:xlsx'],
			searches: ['ext:zip'],
			triggers: ['binaryFileViewerRecommendations.xlsx', 'binaryFileViewerRecommendations.zip']
		});
	});

	test('search and pinned lookups fall back to compatible versions on a remote host', async () => {
		const remote = TargetPlatform.LINUX_X64;
		const candidate = viewer('publisher.viewer', 1);
		const search = setupEditor([], undefined, false, remote);
		const pinned = setupEditor([], { xlsx: candidate.identifier.id }, false, remote);
		search.queryGallery.withArgs(sinon.match({ compatible: true, targetPlatform: remote })).resolves(singlePagePager([candidate]));
		pinned.getExtensions.withArgs(sinon.match.array, sinon.match({ compatible: true, targetPlatform: remote })).resolves([candidate]);
		for (const editor of [search, pinned]) {
			await editor.open('Budget.xlsx');
			await editor.open('Other.xlsx');
		}
		assert.deepStrictEqual({
			actions: [search, pinned].map(({ container }) => container.querySelector('.viewer-extension .monaco-button')?.textContent),
			queries: search.queryGallery.callCount, lookups: pinned.getExtensions.callCount
		}, { actions: ['Search Extensions', 'Install and Open'], queries: 2, lookups: 2 });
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

	test('respects dismissed extension notifications for search and pinned viewers', async () => {
		const dismissed = viewer('Publisher.Dismissed', 150_000);
		const search = setupEditor([dismissed]);
		const pinned = setupPinnedEditor(dismissed);
		await search.open('Budget.xlsx');
		await pinned.open('Budget.xlsx');
		assert.deepStrictEqual([search, pinned].map(({ container }) => container.querySelector('.binary-editor-recommendation')), [null, null]);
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
			searches: queryGallery.callCount, triggers: telemetry.triggers
		}, {
			suppressed: [undefined, 0, 0], enabled: 'publisher.viewer', restored: [undefined, true], disabled: undefined,
			requests: [[{ id: 'publisher.viewer' }]], searches: 0, triggers: ['binaryFileViewerRecommendations.xlsx', 'binaryFileViewerRecommendations.docx']
		});
	});

	test('a treatment can replace search with a pinned viewer or suppress it, then restore search', async () => {
		const { open, container, getExtensions, getTreatment, refetch, queryGallery } = setupEditor([viewer('other', 1)]);
		getExtensions.resolves([viewer('publisher.viewer', 10)]);
		await open('Budget.xlsx');
		const primary = () => container.querySelector('.monaco-button:not(.secondary)')?.textContent;
		const actions = [primary()];
		for (const value of ['publisher.viewer', 'none', undefined]) {
			getTreatment.resolves(value);
			refetch.fire();
			await timeout(0);
			actions.push(primary());
		}
		assert.deepStrictEqual([actions, queryGallery.callCount], [['Search Extensions', 'Install and Open', 'Open Anyway', 'Search Extensions'], 1]);
	});

	test('an invalid treatment cannot trigger a fallback search or product recommendation', async () => {
		const { open, container, getExtensions, getTreatment, refetch, queryGallery } = setupPinnedEditor();
		getTreatment.resolves('not an extension');
		await open('Other.zip');
		await open('Budget.xlsx');
		const requests = [getExtensions.callCount, queryGallery.callCount];
		getTreatment.resolves(undefined);
		refetch.fire();
		await timeout(0);
		assert.deepStrictEqual([requests, getTreatment.lastCall.args, container.querySelector('.viewer-details .monaco-link')?.textContent], [
			[0, 0], ['binaryFileViewerRecommendations.xlsx', { userLocalOverrideOnly: true }], 'publisher.viewer'
		]);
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

	test('installs the configured viewer and reopens the original file', async () => {
		const extension = viewer('publisher.viewer', 10, '**/*.{xls,xlsx}');
		const { container, open, group, install, replaceEditors } = setupPinnedEditor(extension);
		const input = await open('Budget.XLSX');
		container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!.click();
		await timeout(0);

		assert.deepStrictEqual({
			install: install.firstCall.args, replace: replaceEditors.firstCall.args
		}, {
			install: [extension, { enable: true }],
			replace: [[{ editor: input, replacement: { resource: input.resource, options: { override: 'publisher.viewer.editor', pinned: false } } }], group]
		});
	});

	test('without a pin, offers only a format search and stops at the first eligible viewer regardless of installs', async () => {
		const getManifest = sinon.stub().resolves(null);
		const { container, open, queryGallery, openSearch, install } = setupEditor([
			viewer('other-format', 200_000, '*.xls'), viewer('publisher.viewer', 0, '**/*.{xls,xlsx}'), { ...viewer('later', 0), getManifest }
		]);
		await open('Budget.XLSX');
		const query = queryGallery.firstCall.args[0];
		container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!.click();

		assert.deepStrictEqual({
			query: [query.text, query.sortBy, query.sortOrder, query.compatible],
			buttons: Array.from(container.querySelectorAll('.monaco-button'), button => [button.textContent, button.classList.contains('secondary')]),
			description: container.querySelector('.viewer-details')?.textContent,
			link: container.querySelector('.monaco-link'),
			search: openSearch.firstCall.args, installs: install.callCount, laterChecks: getManifest.callCount
		}, {
			query: ['ext:xlsx', SortBy.InstallCount, SortOrder.Descending, true],
			buttons: [['Open Anyway', true], ['Search Extensions', false]],
			description: 'Find a viewer for .xlsx files.', link: null,
			search: ['ext:xlsx'], installs: 0, laterChecks: 0
		});
	});

	test('preserves Open Anyway alone when search results have no eligible format-specific viewer', async () => {
		const { container, open } = setupEditor([
			viewer('other-format', 200_000, '*.xls'), viewer('generic', 180_000, '*'), viewer('any-file', 170_000, '*.*'),
			viewer('any-format', 165_000, 'Budget.*'), viewer('disabled', 160_000, '*.xlsx', 'false'),
			viewer('ignored', 150_000), viewer('blocked', 100_000), { ...viewer('installed', 90_000), state: ExtensionState.Installed },
			{ ...viewer('deprecated', 400_000), deprecationInfo: {} },
			{ ...viewer('marketplace-deprecated', 300_000), gallery: upcastPartial<IGalleryExtension>({ deprecationInfo: { source: 'marketplace' } }) }
		]);
		await open('Budget.xlsx');
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.monaco-button'), button => button.textContent), ['Open Anyway']);
	});

	test('rechecks search availability when viewers are ignored or installed elsewhere', async () => {
		let state = ExtensionState.Uninstalled;
		const candidate = { ...viewer('viewer', 1), get state() { return state; } };
		const { open, container, ignored, onIgnored, onChange, queryGallery } = setupEditor([candidate, viewer('alternative', 2)]);
		await open('Budget.xlsx');
		const actions = [];
		for (const id of ['viewer', 'alternative']) {
			ignored.push(id);
			onIgnored.fire();
			await timeout(0);
			actions.push(container.querySelector('.monaco-button:not(.secondary)')?.textContent);
		}
		ignored.splice(ignored.indexOf('viewer'), 1);
		onIgnored.fire();
		await timeout(0);
		actions.push(container.querySelector('.monaco-button:not(.secondary)')?.textContent);
		state = ExtensionState.Installed;
		onChange.fire(candidate);
		await timeout(0);
		actions.push(container.querySelector('.monaco-button:not(.secondary)')?.textContent);
		assert.deepStrictEqual([actions, queryGallery.callCount], [['Search Extensions', 'Open Anyway', 'Search Extensions', 'Open Anyway'], 1]);
	});

	test('reuses search results but checks selectors for each file', async () => {
		const { open, queryGallery, container } = setupEditor([viewer('budget', 100_000, 'Budget.xlsx')]);
		const primary = () => container.querySelector('.monaco-button:not(.secondary)')?.textContent;
		await open('Budget.xlsx');
		const budget = primary();
		await open('Other.xlsx');
		assert.deepStrictEqual([queryGallery.callCount, budget, primary()], [1, 'Search Extensions', 'Open Anyway']);
	});

	test('updates the pinned action after an external install and checks install state on reopen', async () => {
		let state = ExtensionState.Uninstalled;
		const candidate = { ...viewer('publisher.viewer', 90_000), get state() { return state; } };
		const { open, getExtensions, container, onChange, install, replaceEditors } = setupPinnedEditor(candidate);
		await open('Budget.xlsx');
		state = ExtensionState.Installed;
		onChange.fire(candidate);
		const button = container.querySelector<HTMLElement>('.viewer-extension .monaco-button')!;
		button.click();
		await open('Third.xlsx');
		assert.deepStrictEqual([getExtensions.callCount, button.textContent, install.callCount, replaceEditors.callCount, container.querySelector('.viewer-extension')], [1, 'Open', 0, 1, null]);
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
			second.container.querySelector('.viewer-extension .monaco-button')?.textContent
		], [1, false, null, 'Search Extensions']);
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
		assert.deepStrictEqual([queryGallery.callCount, container.querySelector('.viewer-extension .monaco-button')?.textContent], [3, 'Search Extensions']);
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
		assert.deepStrictEqual([queryGallery.callCount, getManifest.callCount, container.querySelector('.viewer-extension .monaco-button')?.textContent], [1, 3, 'Search Extensions']);
	});

	test('offers standard recovery on failure, stays quiet on cancellation and opens after a successful retry', async () => {
		const extension = viewer('publisher.viewer', 80_000);
		const { open, container, install, promptInstallFailure, local, replaceEditors } = setupPinnedEditor(extension);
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
		const { container, open, getExtensions } = setupPinnedEditor();
		const pending = new DeferredPromise<IExtension[]>();
		getExtensions.returns(pending.p);
		await open('Budget.xlsx');
		const primary = () => container.querySelector('.monaco-button:not(.secondary)')?.textContent;
		const before = primary();
		await pending.complete([{
			...viewer('publisher.viewer', 80_000), publisherDomain: { verified: true, link: 'https://example.com' }, rating: 3.4, ratingCount: 12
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
		const { container, open } = setupPinnedEditor({ ...viewer('publisher.viewer', 80_000), iconUrl, iconUrlFallback });
		await open('Budget.xlsx');
		const image = container.querySelector<HTMLImageElement>('.viewer-extension img')!;
		const primary = image.src;
		image.dispatchEvent(new Event('error'));
		const fallback = image.src;
		image.dispatchEvent(new Event('error'));
		assert.deepStrictEqual([primary, fallback, container.contains(image)], [iconUrl, iconUrlFallback, false]);
	});

	test('omits verification and stars for an unverified publisher with no reviews', async () => {
		const { container, open } = setupPinnedEditor({
			...viewer('publisher.viewer', 80_000), publisherDomain: { verified: false, link: 'https://example.com' }, rating: 0, ratingCount: 0
		});
		await open('Budget.xlsx');
		assert.deepStrictEqual(Array.from(container.querySelectorAll('.viewer-details [role=img], .monaco-button.secondary'), element => element.textContent), ['Open Anyway']);
	});

	test('checks later pages within the search limit even when compatibility filters out a page', async () => {
		const { container, open, queryGallery } = setupEditor([]);
		const getPage = sinon.stub().resolves([]);
		getPage.withArgs(2).resolves([viewer('viewer', 50_001)]);
		queryGallery.resolves({
			firstPage: [viewer('other-format', 100_000, '*.xls')], total: 100, pageSize: 10, getPage
		});
		await open('Budget.xlsx');
		assert.deepStrictEqual([getPage.callCount, container.querySelector('.viewer-extension .monaco-button')?.textContent], [2, 'Search Extensions']);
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
		const { editor, container, open, install, replaceEditors } = setupPinnedEditor();
		const pending = new DeferredPromise<void>();
		install.returns(pending.p);
		await open('Budget.xlsx');
		container.querySelector<HTMLElement>('.binary-editor-recommendation .monaco-button')!.click();
		editor.clearInput();
		await pending.complete();
		assert.deepStrictEqual([install.callCount, replaceEditors.callCount], [1, 0]);
	});
});
