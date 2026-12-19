/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy, stub } from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event, Relay } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { IMarkerData, IMarkerService, MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { ResourceLabels } from '../../../../browser/labels.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { Marker } from '../../browser/markersModel.js';
import { ResourceMarkersRenderer } from '../../browser/markersTreeViewer.js';
import { MarkersView } from '../../browser/markersView.js';
import { Markers, MarkersViewMode } from '../../common/markers.js';

suite('MarkersView', () => {
	/* eslint-disable local/code-no-bracket-notation-for-identifiers -- Inspect lifecycle state without exposing test-only APIs. */
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const resources = [URI.file('/workspace/first.ts'), URI.file('/workspace/second.ts')];

	function marker(message: string): IMarkerData {
		return { message, severity: MarkerSeverity.Error, startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 };
	}

	function createView(viewMode: MarkersViewMode, useRealHoverService = false) {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ 'workbench.hover.delay': 300, problems: { defaultViewMode: viewMode, autoReveal: false } })
		}, disposables);
		if (useRealHoverService) {
			instantiationService.stub(IHoverService, disposables.add(instantiationService.createInstance(HoverService)));
		}
		const container = upcastPartial<ViewContainer>({ id: Markers.MARKERS_VIEW_ID });
		const containerModel = upcastPartial<IViewContainerModel>({ onDidChangeContainerInfo: Event.None });
		instantiationService.stub(IViewDescriptorService, {
			onDidChangeLocation: Event.None,
			getViewLocationById: () => ViewContainerLocation.Panel,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => container,
			getDefaultContainerById: () => container,
			getViewContainerModel: () => containerModel
		});
		const markerService = disposables.add(new MarkerService());
		instantiationService.stub(IMarkerService, markerService);
		const open = stub().resolves(true);
		instantiationService.stub(IOpenerService, { open });
		const view = disposables.add(instantiationService.createInstance(MarkersView, { id: Markers.MARKERS_VIEW_ID, title: 'Problems' }));
		const createInstance = spy(view['instantiationService'], 'createInstance');
		disposables.add(toDisposable(() => createInstance.restore()));
		disposables.add(toDisposable(() => view.element.remove()));
		document.body.appendChild(view.element);
		view.render();
		view.setVisible(true);
		view.orthogonalSize = 400;
		view.layout(800);
		return { view, markerService, open, createInstance, hoverService: instantiationService.get(IHoverService), languageService: instantiationService.get(ILanguageService) as LanguageService };
	}

	async function update(view: MarkersView, markerService: MarkerService, resource: URI, message: string, data?: Partial<IMarkerData>): Promise<void> {
		const changed = Event.toPromise(view['markersModel'].onDidChange);
		markerService.changeOne('test', resource, [{ ...marker(message), ...data }]);
		await changed;
	}

	function currentMarkers(view: MarkersView): Marker[] {
		return resources.flatMap(resource => view['markersModel'].getResourceMarkers(resource)?.markers ?? []);
	}

	test('releases tree labels, renderers and relay subscriptions on repeated switches and disposal', async () => {
		const relayInput = spy(Relay.prototype, 'input', ['set']);
		disposables.add(toDisposable(() => relayInput.set.restore()));
		const { view, markerService, createInstance, languageService } = createView(MarkersViewMode.Table);
		await update(view, markerService, resources[0], 'first');
		const listeners = () => languageService['_onDidChange']['_size'];
		const initialListeners = listeners();
		const labels: ResourceLabels[] = [];
		const renderers: ResourceMarkersRenderer[] = [];

		for (let iteration = 0; iteration < 3; iteration++) {
			view.setViewMode(MarkersViewMode.Tree);
			const treeLabels = createInstance.returnValues.findLast((instance): instance is ResourceLabels => instance instanceof ResourceLabels)!;
			labels.push(treeLabels);
			const renderer = createInstance.returnValues.findLast((instance): instance is ResourceMarkersRenderer => instance instanceof ResourceMarkersRenderer)!;
			renderers.push(renderer);
			const relay: Relay<never> = relayInput.set.lastCall.thisValue;
			assert.deepStrictEqual({
				freshLabels: new Set(labels).size,
				freshRenderers: new Set(renderers).size,
				disposed: treeLabels['_store'].isDisposed,
				rendererDisposed: renderer['disposables'].isDisposed,
				relayListening: relay['listening'],
				relayListeners: relay['emitter'].hasListeners(),
				listeners: listeners()
			}, { freshLabels: iteration + 1, freshRenderers: iteration + 1, disposed: false, rendererDisposed: false, relayListening: true, relayListeners: true, listeners: initialListeners + 1 });

			if (iteration < 2) {
				view.setViewMode(MarkersViewMode.Table);
			} else {
				view.dispose();
			}

			assert.deepStrictEqual({
				disposed: labels.map(labels => labels['_store'].isDisposed),
				renderersDisposed: renderers.map(renderer => renderer['disposables'].isDisposed),
				relayListening: relay['listening'],
				relayListeners: relay['emitter'].hasListeners(),
				listeners: listeners()
			}, { disposed: labels.map(() => true), renderersDisposed: renderers.map(() => true), relayListening: false, relayListeners: false, listeners: initialListeners });
		}
	});

	test('requests distinct hovers in one group for identical plain diagnostic codes', async () => {
		const { view, markerService, hoverService } = createView(MarkersViewMode.Table, true);
		const changed = Event.toPromise(view['markersModel'].onDidChange);
		markerService.changeOne('test', resources[0], ['first', 'second'].map(message => ({ ...marker(message), code: 'IDE0270' })));
		await changed;

		const show = stub(hoverService, 'showDelayedHover');
		disposables.add(toDisposable(() => show.restore()));
		const cells = Array.from(view.element.querySelectorAll<HTMLElement>('.code'));
		const requestCounts = cells.map(cell => {
			cell.dispatchEvent(new MouseEvent('mouseenter'));
			return show.callCount;
		});
		const calls = show.getCalls().map(call => call.args);
		const requests = calls.map(([{ content, target }]) => ({
			content,
			targetCell: target instanceof HTMLElement ? 'direct element' : cells.indexOf(target.targetElements[0])
		}));
		assert.deepStrictEqual({ requestCounts, requests }, {
			requestCounts: [1, 2],
			requests: [
				{ content: 'IDE0270', targetCell: 0 },
				{ content: 'IDE0270', targetCell: 1 }
			]
		});

		const [[first, firstGroup], [second, secondGroup]] = calls;
		assert.ok(firstGroup.groupId);
		assert.strictEqual(secondGroup.groupId, firstGroup.groupId);
		assert.notStrictEqual(second.id, first.id);
	});

	test('keeps a locked code hover when the pointer returns with Alt held', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { view, markerService } = createView(MarkersViewMode.Table, true);
		await update(view, markerService, resources[0], 'first', { code: 'IDE0270' });
		// Keep the target in the viewport so the hover survives intersection checks.
		view.element.style.cssText = 'position: fixed; top: 0; left: 0;';
		view.element.querySelector<HTMLElement>('.monaco-list')!.focus();
		const cell = view.element.querySelector<HTMLElement>('.code')!;
		cell.dispatchEvent(new MouseEvent('mouseenter'));
		await timeout(300);

		let hover: Element | null;
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
		try {
			cell.dispatchEvent(new MouseEvent('mouseleave', { altKey: true }));
			await timeout(300);
			hover = document.querySelector('.workbench-hover-container.locked');
			assert.ok(hover);

			cell.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, altKey: true }));
			cell.dispatchEvent(new MouseEvent('mouseenter', { altKey: true }));
			assert.ok(hover.isConnected);
		} finally {
			document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
		}
		cell.dispatchEvent(new MouseEvent('mouseleave'));
		await timeout(300);
		assert.ok(!hover.isConnected);
	}));

	test('updates the code hover target and clears stale hovers when diagnostics change', async () => {
		const { view, markerService, hoverService } = createView(MarkersViewMode.Table, true);
		const show = stub(hoverService, 'showDelayedHover').callsFake(() => new DisposableStore());
		disposables.add(toDisposable(() => show.restore()));
		const linked = { value: 'CS1234', target: URI.parse('https://example.com/CS1234') };

		for (const { source, code, target, content } of [
			{ source: 'C#', code: 'IDE0270', target: '.code', content: 'C# (IDE0270)' },
			{ source: 'C#', code: linked, target: '.source-label', content: 'C# (CS1234)' },
			{ source: undefined, code: linked, target: undefined, content: undefined },
			{ source: 'C#', code: undefined, target: undefined, content: undefined },
			{ source: undefined, code: 'IDE0270', target: '.code', content: 'IDE0270' }
		]) {
			const scenario = content ?? (code ? 'linked code without a source' : 'no code');
			const previous = show.lastCall?.returnValue;
			show.resetHistory();
			await update(view, markerService, resources[0], 'first', { source, code });
			assert.ok(!previous || previous.isDisposed, `Previous hover should be disposed when switching to ${scenario}`);
			assert.strictEqual(show.callCount, 0, `Updating to ${scenario} should not request a hover`);

			const cell = view.element.querySelector<HTMLElement>('.code')!;
			cell.dispatchEvent(new MouseEvent('mouseenter'));
			cell.querySelector('.source-label')!.dispatchEvent(new MouseEvent('mouseenter'));
			assert.strictEqual(show.callCount, target ? 1 : 0, `Expected ${target ?? 'no delayed hover'} for ${scenario}`);
			if (target) {
				const [options] = show.firstCall.args;
				assert.strictEqual(options.content, content);
				assert.ok(!(options.target instanceof HTMLElement), `Expected a mouse hover target for ${scenario}`);
				assert.ok(options.target.targetElements[0] === view.element.querySelector(target), `Expected hover on ${target} for ${scenario}`);
			}
		}
	});

	test('shows the next diagnostic link after releasing Alt during the hover delay', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { view, markerService } = createView(MarkersViewMode.Table, true);
		const changed = Event.toPromise(view['markersModel'].onDidChange);
		markerService.changeOne('test', resources[0], ['A', 'B'].map(value => ({
			...marker(value), code: { value, target: URI.parse(`https://example.com/${value}`) }
		})));
		await changed;
		view.element.style.cssText = 'position: fixed; top: 0; left: 0;';
		view.element.querySelector<HTMLElement>('.monaco-list')!.focus();
		const [first, second] = view.element.querySelectorAll<HTMLElement>('.code a');
		await timeout(300);
		first.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		await timeout(300);

		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
		try {
			first.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: second, altKey: true }));
			second.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: first, altKey: true }));
			await timeout(75);
			assert.strictEqual(document.querySelector<HTMLElement>('.workbench-hover-container.locked .monaco-hover')?.innerText, `${first.textContent}\n${first.getAttribute('href')}`);
		} finally {
			document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
		}
		await timeout(300);
		assert.strictEqual(document.querySelector<HTMLElement>('.monaco-hover')?.innerText, `${second.textContent}\n${second.getAttribute('href')}`);
	}));

	test('requests distinct hovers when moving between identical diagnostic links', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { view, markerService, hoverService } = createView(MarkersViewMode.Table, true);
		const code = { value: 'IDE0270', target: URI.parse('https://example.com/IDE0270') };
		const changed = Event.toPromise(view['markersModel'].onDidChange);
		markerService.changeOne('test', resources[0], ['first', 'second'].map(message => ({ ...marker(message), code })));
		await changed;

		const links = view.element.querySelectorAll<HTMLElement>('.code a');
		assert.strictEqual(links.length, 2);
		const show = stub(hoverService, 'showInstantHover');
		disposables.add(toDisposable(() => show.restore()));
		// Start outside the instant hover grace period on the virtual clock.
		await timeout(300);
		links[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		await timeout(299);
		const beforeDelay = show.callCount;
		await timeout(1);
		const afterDelay = show.callCount;

		links[0].dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: links[1] }));
		links[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: links[0] }));
		await timeout(0);
		const afterHandoff = show.callCount;
		assert.deepStrictEqual(
			{ beforeDelay, afterDelay, afterHandoff },
			{ beforeDelay: 0, afterDelay: 1, afterHandoff: 2 }
		);
		const [first, second] = show.getCalls().map(call => call.args[0]);
		assert.strictEqual(first.content, 'IDE0270\nhttps://example.com/IDE0270');
		assert.strictEqual(second.content, first.content);
		assert.notStrictEqual(second.id, first.id);
		assert.ok(!(second.target instanceof HTMLElement), 'Expected a hover target with target elements');
		assert.ok(second.target.targetElements[0] === links[1], 'The second hover should be anchored to the second link');
	}));

	for (const source of [undefined, 'C#']) {
		test(`keeps the hover pointer over a truncated diagnostic link ${source ? 'with' : 'without'} a source`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { view, markerService } = createView(MarkersViewMode.Table, true);
			view.element.style.cssText = 'position: fixed; top: 0; left: 0;';
			const code = { value: 'very-long-diagnostic-code-that-extends-into-the-next-column', target: URI.parse('https://example.com/doc') };
			await update(view, markerService, resources[0], 'first', { source, code });

			const cell = view.element.querySelector<HTMLElement>('.code')!;
			const link = cell.querySelector('a')!;
			const cellBounds = cell.getBoundingClientRect();
			const linkBounds = link.getBoundingClientRect();
			assert.ok(linkBounds.left + linkBounds.width / 2 > cellBounds.right);

			link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			await timeout(300);
			const pointer = document.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);
			const caret = mainWindow.getComputedStyle(pointer, '::after');
			const x = pointer.getBoundingClientRect().left + Number.parseFloat(caret.width) / 2;
			assert.ok(x >= linkBounds.left && x <= cellBounds.right, `Expected hover pointer at ${x} to be over the visible link (${linkBounds.left}–${cellBounds.right})`);
		}));
	}

	test('reveals a truncated diagnostic code without a source on focus and opens it once on Enter', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { view, markerService, open } = createView(MarkersViewMode.Table, true);
		const code = { value: 'very-long-diagnostic-code-without-a-source', target: URI.parse('https://example.com/doc') };
		await update(view, markerService, resources[0], 'first', { code });

		const cell = view.element.querySelector<HTMLElement>('.code')!;
		const link = cell.querySelector('a')!;
		assert.ok(cell.clientWidth > 0 && cell.scrollWidth > cell.clientWidth);
		const list = view.element.querySelector<HTMLElement>('.monaco-list')!;
		list.focus();
		link.focus();
		// In the hidden Electron runner, focus() updates activeElement without firing focus events.
		if (!document.hasFocus()) {
			link.dispatchEvent(new FocusEvent('focus', { relatedTarget: list }));
		}
		await timeout(300);
		assert.ok(document.activeElement === link);
		assert.strictEqual(document.querySelector<HTMLElement>('.monaco-hover')?.innerText, `${code.value}\n${code.target}`);
		assert.strictEqual(open.callCount, 0);

		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		assert.strictEqual(open.callCount, 1);
		assert.strictEqual(open.firstCall.args[0], code.target.toString());
	}));

	test('keeps a sourced diagnostic link focusable and opens it once when its code value is empty', async () => {
		const { view, markerService, open } = createView(MarkersViewMode.Table);
		const code = { value: '', target: URI.parse('https://example.com/doc') };
		await update(view, markerService, resources[0], 'first', { source: 'C#', code });

		const cell = view.element.querySelector<HTMLElement>('.code')!;
		const link = cell.querySelector('a')!;
		link.focus();
		assert.deepStrictEqual({
			source: cell.querySelector<HTMLElement>('.source-label')?.innerText,
			focused: document.activeElement === link,
			opens: open.callCount
		}, { source: 'C#', focused: true, opens: 0 });

		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		assert.deepStrictEqual(open.getCalls().map(call => call.args[0]), [code.target.toString()]);
	});

	test('shows plain and linked diagnostic codes in the table with or without a source', async () => {
		const { view, markerService } = createView(MarkersViewMode.Table);
		const target = URI.parse('https://example.com/IDE0270');
		const otherTarget = URI.parse('https://example.com/CS1234');
		const linked = { value: 'IDE0270', target };

		for (const { source, code, text, href } of [
			{ source: undefined, code: 'IDE0270', text: 'IDE0270', href: undefined },
			{ source: 'C#', code: { value: 'CS1234', target: otherTarget }, text: 'C#CS1234', href: otherTarget.toString() },
			{ source: 'C#', code: undefined, text: '-', href: undefined },
			{ source: undefined, code: linked, text: 'IDE0270', href: target.toString() },
			{ source: 'C#', code: 'IDE0270', text: 'C#IDE0270', href: undefined },
			{ source: undefined, code: undefined, text: '-', href: undefined }
		]) {
			await update(view, markerService, resources[0], 'first', { source, code });

			const cell = view.element.querySelector<HTMLElement>('.code')!;
			const link = cell.querySelector('a');
			assert.deepStrictEqual({ text: cell.innerText, href: link?.getClientRects().length ? link.href : undefined }, { text, href });
		}
	});

	for (const viewMode of [MarkersViewMode.Tree, MarkersViewMode.Table]) {
		suite(viewMode, () => {
			test('includes the diagnostic code in the accessible problem label', async () => {
				const { view, markerService } = createView(viewMode);
				const code = { value: 'IDE0270', target: URI.parse('https://example.com/IDE0270') };
				await update(view, markerService, resources[0], 'first', { code });

				const row = view.element.querySelector('a.monaco-link')?.closest('.monaco-list-row');
				assert.strictEqual(row?.getAttribute('aria-label'), 'Error: first at line 1 and character 1. Diagnostic code IDE0270.');
			});

			test('keeps the source and related information in the accessible label for a plain code', async () => {
				const { view, markerService } = createView(viewMode);
				const relatedInformation = resources.map(resource => ({ resource, ...marker('reference') }));
				await update(view, markerService, resources[0], 'first', { source: 'C#', code: 'CS1234', relatedInformation });

				const row = view.element.querySelector('.marker-code, .code.code-label')?.closest('.monaco-list-row');
				assert.strictEqual(row?.getAttribute('aria-label'), 'Error: first at line 1 and character 1, generated by C#. Diagnostic code CS1234. This problem has references to 2 locations.');
			});

			for (const populateCache of [false, true]) {
				test(`releases view models on hide with ${populateCache ? 'populated' : 'invalidated'} resource cache`, async () => {
					const { view, markerService } = createView(viewMode);
					await update(view, markerService, resources[0], 'first');
					await update(view, markerService, resources[1], 'second');
					await update(view, markerService, resources[0], 'updated');
					const markers = currentMarkers(view);
					const viewModels = markers.map(marker => view['markersViewModel'].getViewModel(marker));
					if (populateCache) {
						view.getAllResourceMarkers();
					}

					view.setVisible(false);

					assert.deepStrictEqual({
						markers: view['markersModel'].total,
						resources: view.getAllResourceMarkers(),
						retained: markers.map(marker => view['markersViewModel'].getViewModel(marker) !== null),
						disposed: viewModels.map(viewModel => viewModel?.['_store'].isDisposed)
					}, { markers: 0, resources: [], retained: [false, false], disposed: [true, true] });
				});
			}

			test('keeps only current diagnostics across repeated hidden updates', async () => {
				const { view, markerService } = createView(viewMode);
				await update(view, markerService, resources[0], 'first');
				await update(view, markerService, resources[1], 'second');
				view.setMultiline(false);
				const filterChanged = Event.toPromise(view.filterWidget.onDidChangeFilterText);
				view.filterWidget.setFilterText('second');
				await filterChanged;

				for (let revision = 0; revision < 3; revision++) {
					await update(view, markerService, resources[0], `first ${revision}`);
					const obsolete = currentMarkers(view);
					view.setVisible(false);
					const changed = Event.toPromise(markerService.onMarkerChanged);
					markerService.changeAll('test', resources.map((resource, index) => ({ resource, marker: marker(`${index ? 'second' : 'first'} hidden ${revision}`) })));
					await changed;
					view.setVisible(true);
					const current = currentMarkers(view);

					assert.deepStrictEqual({
						obsolete: obsolete.map(marker => view['markersViewModel'].getViewModel(marker) !== null),
						messages: current.map(marker => marker.marker.message),
						rendered: current.map(marker => view.element.textContent?.includes(marker.marker.message)),
						multiline: current.map(marker => view['markersViewModel'].getViewModel(marker)?.multiline),
						viewMode: view['markersViewModel'].viewMode,
						filter: view.filterWidget.getFilterText(),
						stats: view.getFilterStats()
					}, {
						obsolete: [false, false],
						messages: [`first hidden ${revision}`, `second hidden ${revision}`],
						rendered: [false, true],
						multiline: [false, false],
						viewMode,
						filter: 'second',
						stats: { total: 2, filtered: 1 }
					});
				}

				const current = currentMarkers(view);
				const viewModels = current.map(marker => view['markersViewModel'].getViewModel(marker));
				view.dispose();
				assert.deepStrictEqual({
					retained: current.map(marker => view['markersViewModel'].getViewModel(marker) !== null),
					disposed: viewModels.map(viewModel => viewModel?.['_store'].isDisposed)
				}, { retained: [false, false], disposed: [true, true] });
			});

			test('releases replaced and removed resource state while visible', async () => {
				const { view, markerService } = createView(viewMode);
				await update(view, markerService, resources[0], 'first');
				await update(view, markerService, resources[1], 'second');
				const previous = currentMarkers(view);
				await update(view, markerService, resources[0], 'replacement');
				const changed = Event.toPromise(view['markersModel'].onDidChange);
				markerService.changeOne('test', resources[1], []);
				await changed;

				assert.deepStrictEqual({
					previous: previous.map(marker => view['markersViewModel'].getViewModel(marker) !== null),
					messages: currentMarkers(view).map(marker => marker.marker.message),
					stats: view.getFilterStats()
				}, { previous: [false, false], messages: ['replacement'], stats: { total: 1, filtered: 1 } });
			});

			test('keeps the selected diagnostic when switching view mode', async () => {
				const { view, markerService } = createView(viewMode);
				await update(view, markerService, resources[0], 'first');
				const [selected] = currentMarkers(view);
				view['widget'].setMarkerSelection([selected], [selected]);
				const otherMode = viewMode === MarkersViewMode.Tree ? MarkersViewMode.Table : MarkersViewMode.Tree;

				view.setViewMode(otherMode);
				view.setViewMode(viewMode);

				assert.deepStrictEqual({
					viewMode: view['markersViewModel'].viewMode,
					selection: view['widget'].getSelection().map(element => element instanceof Marker ? element.marker.message : undefined),
					focus: view['widget'].getFocus().map(element => element instanceof Marker ? element.marker.message : undefined),
					rendered: view.element.textContent?.includes('first')
				}, { viewMode, selection: ['first'], focus: ['first'], rendered: true });
			});

			test('keeps several selected diagnostics when switching view mode', async () => {
				const { view, markerService } = createView(viewMode);
				await update(view, markerService, resources[0], 'first');
				await update(view, markerService, resources[1], 'second');
				const markers = currentMarkers(view);
				view['widget'].setMarkerSelection(markers, markers);
				const otherMode = viewMode === MarkersViewMode.Tree ? MarkersViewMode.Table : MarkersViewMode.Tree;

				view.setViewMode(otherMode);
				view.setViewMode(viewMode);

				assert.deepStrictEqual(view['widget'].getSelection().map(element => element instanceof Marker ? element.marker.message : undefined).sort(), ['first', 'second']);
			});

			test('switches view mode without a selection', async () => {
				const { view, markerService } = createView(viewMode);
				await update(view, markerService, resources[0], 'first');
				const otherMode = viewMode === MarkersViewMode.Tree ? MarkersViewMode.Table : MarkersViewMode.Tree;

				view.setViewMode(otherMode);
				view.setViewMode(viewMode);

				assert.deepStrictEqual({
					viewMode: view['markersViewModel'].viewMode,
					selection: view['widget'].getSelection().length,
					rendered: view.element.textContent?.includes('first')
				}, { viewMode, selection: 0, rendered: true });
			});
		});
	}
	/* eslint-enable local/code-no-bracket-notation-for-identifiers */
});
