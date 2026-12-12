/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { EventType as TouchEventType } from '../../../../../base/browser/touch.js';
import { toAction } from '../../../../../base/common/actions.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { nativeTabVisits, testWithNativeKeys } from '../../../../../base/test/browser/nativeKeyboard.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IListService, ListService, WorkbenchListFocusContextKey } from '../../../../../platform/list/browser/listService.js';
import { IMarker, MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import '../../../../browser/actions/listCommands.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { FilterOptions } from '../../browser/markersFilterOptions.js';
import { Marker, ResourceMarkers } from '../../browser/markersModel.js';
import { MarkersTable } from '../../browser/markersTable.js';
import { MarkersViewModel, MarkersWidgetAccessibilityProvider } from '../../browser/markersTreeViewer.js';
import '../../browser/media/markers.css';
import { MarkersViewMode } from '../../common/markers.js';

suite('MarkersTable', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const target = URI.parse('https://learn.microsoft.com/dotnet/fundamentals/code-analysis/style-rules/ide0270');
	const linkedCode = { value: 'IDE0270', target };

	function createTable(code: IMarker['code'], source?: string, container = $('div'), withMoreMarkers = false) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(IListService, store.add(new ListService()));
		const hovers = new Map<HTMLElement, unknown>();
		instantiationService.stub(IHoverService, {
			...NullHoverService,
			setupManagedHover(delegate, element, content, options) {
				hovers.set(element, content);
				return { ...NullHoverService.setupManagedHover(delegate, element, content, options), update: content => { hovers.set(element, content); } };
			}
		});
		const opened: string[] = [];
		instantiationService.stub(IOpenerService, { ...NullOpenerService, open: async href => { opened.push(href.toString()); return true; } });
		const resource = URI.file('/test.cs');
		const marker = new Marker('marker', {
			owner: 'test', resource, severity: MarkerSeverity.Warning,
			message: 'Null check can be simplified', code, source,
			startLineNumber: 33, startColumn: 17, endLineNumber: 33, endColumn: 18,
		});
		const resourceMarkers = new ResourceMarkers('resource', resource);
		const markers = [marker];
		if (withMoreMarkers) {
			markers.push(new Marker('next', { ...marker.marker, startLineNumber: 34, endLineNumber: 34 }));
			markers.push(new Marker('third', { ...marker.marker, startLineNumber: 35, endLineNumber: 35 }));
		}
		resourceMarkers.set(resource, markers);
		const viewModel = store.add(instantiationService.createInstance(MarkersViewModel, false, MarkersViewMode.Table));
		markers.forEach(m => viewModel.add(m));
		const filter = new FilterOptions('', [], true, true, true, instantiationService.get(IUriIdentityService));
		const accessibilityProvider = instantiationService.createInstance(MarkersWidgetAccessibilityProvider);
		const table = store.add(instantiationService.createInstance(MarkersTable, container, viewModel, [], filter, { accessibilityProvider, selectionNavigation: true }));
		table.layout(200, 800);
		table.reset([resourceMarkers]);
		return { table, hovers, opened, instantiationService, quickFixAction: viewModel.getViewModel(marker)!.quickFixAction };
	}

	for (const code of ['IDE0270', linkedCode]) {
		for (const source of [undefined, 'C#']) {
			test(`shows and announces ${typeof code === 'string' ? 'plain' : 'linked'} diagnostic code ${source ? 'with' : 'without'} a source`, () => {
				const { table, hovers } = createTable(code, source);
				const column = table.getHTMLElement().querySelector<HTMLElement>('.code')!;
				if (typeof code !== 'string') {
					assert.strictEqual(hovers.get(column.querySelector('a')!), source ? 'C# (IDE0270)' : 'IDE0270');
				}
				assert.deepStrictEqual({
					text: column.textContent,
					title: column.title,
					mode: column.className,
					href: column.querySelector('a')?.getAttribute('href'),
					ariaLabel: column.closest('.monaco-list-row')?.getAttribute('aria-label'),
				}, {
					text: source ? 'C#IDE0270' : 'IDE0270',
					title: source ? 'C# (IDE0270)' : 'IDE0270',
					mode: typeof code === 'string' ? 'code code-label' : 'code code-link',
					href: typeof code === 'string' ? '' : target.toString(true),
					ariaLabel: source
						? 'Warning: Null check can be simplified at line 33 and character 17, generated by C#. Diagnostic code IDE0270.'
						: 'Warning: Null check can be simplified at line 33 and character 17. Diagnostic code IDE0270.',
				});
			});
		}
	}

	test('keeps the existing announcement when there is no diagnostic code', () => {
		const { table } = createTable(undefined, 'C#');
		const row = table.getHTMLElement().querySelector('.monaco-list-row');
		assert.strictEqual(row?.getAttribute('aria-label'), 'Warning: Null check can be simplified at line 33 and character 17. generated by C#');
	});

	testWithNativeKeys('Tab follows native order with hidden and visible quick fixes', async pressKey => {
		const visitsLink = await nativeTabVisits(pressKey, $('a', { href: '#', tabindex: 0 }, 'Code'));
		const visitsAction = await nativeTabVisits(pressKey, $('a', { role: 'button', tabindex: 0 }, 'Fix'));
		const panel = document.body.appendChild($('.markers-panel'));
		store.add(toDisposable(() => panel.remove()));
		const { table, quickFixAction } = createTable(linkedCode, undefined, panel.appendChild($('.markers-table-container')));
		const outside = panel.appendChild($('input'));
		const tableElement = table.getHTMLElement();
		const codeLink = tableElement.querySelector('.code a')!;
		const quickFixButton = tableElement.querySelector('.actions .action-label')!;
		table.setMarkerSelection();

		const tabFromTable = async () => {
			table.domFocus();
			assert.strictEqual(table.contextKeyService.contextMatchesRules(WorkbenchListFocusContextKey), true);
			await pressKey('Tab');
			return document.activeElement;
		};

		const first = visitsLink ? codeLink : outside;
		assert.strictEqual(await tabFromTable(), first);
		assert.strictEqual(table.contextKeyService.contextMatchesRules(WorkbenchListFocusContextKey), visitsLink);
		quickFixAction.quickFixes = [toAction({ id: 'fix', label: 'Fix', run: () => { } })];
		assert.strictEqual(await tabFromTable(), visitsAction ? quickFixButton : first);
	});
	test('a tap opens the diagnostic link and a context menu targets its own row', () => {
		const panel = document.body.appendChild($('.markers-panel'));
		store.add(toDisposable(() => panel.remove()));
		const { table, opened } = createTable(linkedCode, undefined, panel.appendChild($('.markers-table-container')), true);
		table.setMarkerSelection();
		const link = panel.querySelectorAll('.code a')[1];
		const rowOpens: (string | undefined)[] = [];
		store.add(table.onDidOpen(e => rowOpens.push(e.element?.id)));
		// Gesture dispatches the same non-bubbling tap directly to both registered targets.
		const tap = Object.assign(new Event(TouchEventType.Tap, { cancelable: true }), { initialTarget: link });
		link.dispatchEvent(tap);
		link.closest('.monaco-list-rows')!.dispatchEvent(tap);
		assert.deepStrictEqual(opened, [target.toString(true)]);
		assert.deepStrictEqual(rowOpens, []);
		assert.strictEqual(table.getFocus()[0]?.id, 'marker');
		assert.strictEqual(table.getSelection()[0]?.id, 'marker');

		link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		assert.strictEqual(table.getFocus()[0]?.id, 'next');

		link.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual(rowOpens, []);
		link.closest('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual(rowOpens, ['next']);
	});

	testWithNativeKeys('Enter opens a focused diagnostic link once without opening its row', async pressKey => {
		const panel = document.body.appendChild($('.markers-panel'));
		store.add(toDisposable(() => panel.remove()));
		const { table, opened } = createTable(linkedCode, undefined, panel.appendChild($('.markers-table-container')));
		const rowOpens: (string | undefined)[] = [];
		store.add(table.onDidOpen(e => rowOpens.push(e.element?.id)));
		table.setMarkerSelection();
		const codeLink = table.getHTMLElement().querySelector<HTMLAnchorElement>('.code a[href]:not([role])')!;
		codeLink.focus();
		assert.strictEqual(document.activeElement, codeLink);
		await pressKey('Enter');
		assert.deepStrictEqual({ opened, rowOpens, selection: table.getSelection().map(marker => marker?.id) }, {
			opened: [target.toString(true)], rowOpens: [], selection: ['marker'],
		});
	});

	function createTableWithNavigationKeybindings() {
		const panel = document.body.appendChild($('.markers-panel'));
		store.add(toDisposable(() => panel.remove()));
		const { table, instantiationService } = createTable(linkedCode, undefined, panel.appendChild($('.markers-table-container')), true);
		// Dispatch the registered workbench binding in the table's scoped context.
		const bindings = KeybindingsRegistry.getDefaultKeybindings().filter(binding => binding.command === 'list.focusDown' || binding.command === 'list.focusUp' || binding.command === 'list.focusLast');
		store.add(addDisposableListener(panel, 'keydown', event => {
			const chord = new StandardKeyboardEvent(event).toKeyCodeChord();
			const binding = bindings.find(binding => binding.keybinding?.chords[0].equals(chord) && table.contextKeyService.contextMatchesRules(binding.when ?? undefined));
			if (binding?.command) {
				instantiationService.invokeFunction(CommandsRegistry.getCommand(binding.command)!.handler);
			}
		}));
		table.setMarkerSelection();
		return { table, panel };
	}

	testWithNativeKeys('Down from a focused diagnostic link moves focus to the next problem', async pressKey => {
		const { table, panel } = createTableWithNavigationKeybindings();
		const link = panel.querySelector<HTMLAnchorElement>('.code a')!;
		link.focus();
		assert.strictEqual(document.activeElement, link);
		await pressKey('ArrowDown');
		assert.strictEqual(table.getFocus()[0]?.id, 'next');
		assert.strictEqual(document.activeElement, panel.querySelector('.monaco-list'));
	});

	testWithNativeKeys('Down from a later diagnostic link selects and opens the following problem', async pressKey => {
		const { table, panel } = createTableWithNavigationKeybindings();
		const rowOpens: (string | undefined)[] = [];
		store.add(table.onDidOpen(e => rowOpens.push(e.element?.id)));
		const links = panel.querySelectorAll<HTMLAnchorElement>('.code a');
		if (await nativeTabVisits(pressKey, $('a', { href: '#', tabindex: 0 }, 'Code'))) {
			table.domFocus();
			await pressKey('Tab');
			assert.strictEqual(document.activeElement, links[0]);
			await pressKey('Tab');
		} else {
			links[1].focus();
		}
		assert.strictEqual(document.activeElement, links[1]);
		assert.strictEqual(table.getSelection()[0]?.id, 'marker');
		assert.deepStrictEqual(rowOpens, []);

		await pressKey('ArrowDown');
		assert.strictEqual(table.getFocus()[0]?.id, 'third');
		assert.deepStrictEqual(table.getSelection().map(item => item?.id), ['third']);
		assert.deepStrictEqual(rowOpens, ['third']);
	});

	testWithNativeKeys('End on the last diagnostic link selects its row and Up follows selection', async pressKey => {
		const { table, panel } = createTableWithNavigationKeybindings();
		const rowOpens: (string | undefined)[] = [];
		store.add(table.onDidOpen(e => rowOpens.push(e.element?.id)));
		panel.querySelectorAll<HTMLAnchorElement>('.code a')[2].focus();
		assert.strictEqual(table.getSelection()[0]?.id, 'marker');

		await pressKey('End');
		assert.strictEqual(table.getSelection()[0]?.id, 'third');
		await pressKey('ArrowUp');
		assert.strictEqual(table.getFocus()[0]?.id, 'next');
		assert.strictEqual(table.getSelection()[0]?.id, 'next');
		assert.deepStrictEqual(rowOpens, ['third', 'next']);
	});

	testWithNativeKeys('changing the selection after focusing a link stops selection navigation', async pressKey => {
		const { table, panel } = createTableWithNavigationKeybindings();
		const first = table.getSelection()[0]!;
		const link = panel.querySelectorAll<HTMLAnchorElement>('.code a')[1];
		link.focus();
		const second = table.getFocus()[0]!;
		assert.strictEqual(second.id, 'next');
		table.setMarkerSelection([first, second], [second]);
		table.setMarkerSelection([first], [second]);
		await pressKey('ArrowDown');
		assert.strictEqual(table.getFocus()[0]?.id, 'third');
		assert.deepStrictEqual(table.getSelection().map(item => item?.id), ['marker']);
	});

	function createShadowControls(container: Element) {
		const host = container.appendChild($('span'));
		const shadow = host.attachShadow({ mode: 'open' });
		const input = shadow.appendChild($('input'));
		const button = shadow.appendChild($('button', {}, 'Details'));
		return { shadow, input, button };
	}

	testWithNativeKeys('Down follows focus between an input and a button inside a shadow root', async pressKey => {
		const { table, panel } = createTableWithNavigationKeybindings();
		const { shadow, input, button } = createShadowControls(panel.querySelector('.monaco-list-row .code')!);

		button.focus();
		await pressKey('Shift+Tab');
		assert.strictEqual(shadow.activeElement, input);
		await pressKey('ArrowDown');
		assert.strictEqual(shadow.activeElement, input);
		assert.strictEqual(table.getFocus()[0]?.id, 'marker');

		// Some keyboard configurations skip buttons during sequential focus navigation.
		button.focus();
		assert.strictEqual(shadow.activeElement, button);
		await pressKey('ArrowDown');
		assert.strictEqual(table.getFocus()[0]?.id, 'next');
		assert.strictEqual(document.activeElement, panel.querySelector('.monaco-list'));
	});

	testWithNativeKeys('Down from a shadow-root action continues from the row containing the input', async pressKey => {
		const { table, panel } = createTableWithNavigationKeybindings();
		// Check the browser's native Tab order in a matching shadow root outside the list.
		const reference = createShadowControls(panel);
		const afterReference = panel.appendChild($('input'));
		reference.input.focus();
		await pressKey('Tab');
		const tabVisitsButton = reference.shadow.activeElement === reference.button;
		if (!tabVisitsButton) {
			assert.strictEqual(document.activeElement, afterReference);
		}

		const { shadow, input, button } = createShadowControls(panel.querySelectorAll('.monaco-list-row .code')[1]);
		input.focus();
		assert.strictEqual(table.getFocus()[0]?.id, 'marker');
		if (tabVisitsButton) {
			await pressKey('Tab');
		} else {
			button.focus();
		}
		assert.strictEqual(shadow.activeElement, button);
		await pressKey('ArrowDown');
		assert.strictEqual(table.getFocus()[0]?.id, 'third');
		assert.strictEqual(document.activeElement, panel.querySelector('.monaco-list'));
	});
});
