/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, clearNode } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import { Separator, toAction } from '../../../../../../base/common/actions.js';
import { timeout } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { extUriBiasedIgnorePathCase } from '../../../../../../base/common/resources.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextMenuHandler } from '../../../../../../platform/contextview/browser/contextMenuHandler.js';
import { IContextMenuService, IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISessionLabel, ISessionLabelsService } from '../../../browser/sessionLabelsService.js';
import { MANAGE_SESSION_LABELS_COMMAND_ID } from '../../../browser/views/sessionLabelActions.js';
import { SessionLabelFilterActionViewItem } from '../../../browser/views/sessionLabelFilterActionViewItem.js';
import { SessionsListFilters } from '../../../browser/views/sessionsListFilters.js';

suite('SessionLabelFilterActionViewItem', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const labels: ISessionLabel[] = [{ id: 'private', name: 'Private', color: '#e5484d' }, { id: 'work', name: 'Work' }];
	// Ctrl, or Cmd on macOS
	const ctrl = isMacintosh ? { metaKey: true } : { ctrlKey: true };

	/** The dropdown, rendered in a fixed element at the top of the page, which shows its menu with `showContextMenu`. */
	function createDropdown(showContextMenu: (menu: IContextMenuDelegate) => void) {
		const filters = store.add(new SessionsListFilters(store.add(new InMemoryStorageService()), store.add(new NullLogService()), new TestConfigurationService(), upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase })));
		const commands: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ISessionLabelsService, new class extends mock<ISessionLabelsService>() {
			override readonly onDidChange = Event.None;
			override getLabels() { return labels; }
		});
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(menu: IContextMenuDelegate) { showContextMenu(menu); }
		});
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string): Promise<T | undefined> {
				commands.push(id);
				return undefined;
			}
		});
		instantiationService.stub(IThemeService, new TestThemeService());
		const item = store.add(instantiationService.createInstance(SessionLabelFilterActionViewItem, toAction({ id: 'filterByLabel', label: 'Filter by Label', run: () => { } }), undefined, filters));
		const element = appendFixed($('div'));
		item.render(element);
		return {
			element,
			commands,
			open: () => element.dispatchEvent(new MouseEvent('click', { bubbles: true })),
			shows: () => element.querySelector('.sessions-label-filter-label')?.textContent,
		};
	}

	/** Appends a fixed element at the top of the page, so that focusing a menu in it does not scroll the page. */
	function appendFixed<T extends HTMLElement>(element: T): T {
		element.style.position = 'fixed';
		element.style.top = '0';
		element.style.left = '0';
		mainWindow.document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));
		return element;
	}

	test('names the labels it shows and checks them, and in a native menu picks one label alone, adds or removes one with Ctrl (Cmd on macOS) or Shift, and clears or manages them', async () => {
		let delegate: IContextMenuDelegate | undefined;
		const dropdown = createDropdown(menu => delegate = menu);
		const steps: { readonly shows: string | null | undefined; readonly menu: string[] }[] = [];
		const record = () => {
			dropdown.open();
			delegate!.onHide?.(false);
			steps.push({
				shows: dropdown.shows(),
				menu: delegate!.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`),
			});
		};
		// As a native menu runs an item: it hides, then passes the modifiers of the click for the context
		const pick = async (label: string, modifiers = {}) => {
			delegate!.onHide?.(false);
			const context = delegate!.getActionsContext?.(modifiers);
			await delegate!.getActions().find(action => action.label === label)!.run(context);
		};

		dropdown.open();
		const expanded = dropdown.element.getAttribute('aria-expanded');
		delegate!.onHide?.(false);
		const collapsed = dropdown.element.getAttribute('aria-expanded');
		record();
		await pick('Private');
		record();
		await pick('Work', ctrl);
		record();
		await pick('Private', { shiftKey: true });
		record();
		await pick('No Label');
		record();
		await pick('All Labels');
		record();
		await pick('Manage Labels...');

		const menu = (checked: readonly string[]) => ['All Labels', '---', 'Private', 'Work', 'No Label', '---', 'Manage Labels...'].map(label => checked.includes(label) ? `${label} (checked)` : label);
		assert.deepStrictEqual({ expanded, collapsed, steps, commands: dropdown.commands }, {
			expanded: 'true',
			collapsed: 'false',
			steps: [
				{ shows: 'All Labels', menu: menu(['All Labels']) },
				{ shows: 'Private', menu: menu(['Private']) },
				{ shows: '2 Labels', menu: menu(['Private', 'Work']) },
				{ shows: 'Work', menu: menu(['Work']) },
				{ shows: 'No Label', menu: menu(['No Label']) },
				{ shows: 'All Labels', menu: menu(['All Labels']) },
			],
			commands: [MANAGE_SESSION_LABELS_COMMAND_ID],
		});
	});

	test('in an HTML menu, which passes no modifiers to the item it runs, picks one label alone, and adds or removes one with Ctrl (Cmd on macOS) or Shift as the click on the item has them', async () => {
		const host = appendFixed($('div'));
		let close = () => { };
		const contextViewService = upcastPartial<IContextViewService>({
			showContextView: delegate => {
				const rendered = delegate.render(host);
				delegate.focus?.();
				close = () => {
					close = () => { };
					rendered?.dispose();
					clearNode(host);
					delegate.onHide?.();
				};
				return { close: () => close() };
			},
			hideContextView: () => close(),
		});
		store.add(toDisposable(() => close()));
		const handler = new ContextMenuHandler(contextViewService, NullTelemetryService, new TestNotificationService(), new MockKeybindingService());
		const dropdown = createDropdown(menu => handler.showContextMenu(menu));
		const clickItem = async (label: string, modifiers: MouseEventInit = {}) => {
			dropdown.open();
			// The menu takes clicks a moment after it shows, and runs the clicked item after the click
			await timeout(150);
			const item = [...host.querySelectorAll<HTMLElement>('.action-item')].find(element => element.querySelector('.action-label')?.textContent === label)!;
			for (const type of ['mousedown', 'mouseup']) {
				item.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...modifiers }));
			}
			await timeout(10);
			return dropdown.shows();
		};

		assert.deepStrictEqual([
			await clickItem('Private'),
			await clickItem('Work', ctrl),
			await clickItem('Private', { shiftKey: true }),
			await clickItem('No Label'),
		], ['Private', '2 Labels', 'Work', 'No Label']);
	});
});
