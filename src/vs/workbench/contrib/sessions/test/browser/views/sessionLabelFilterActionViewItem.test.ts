/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ModifierKeyEmitter } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import { Separator, toAction } from '../../../../../../base/common/actions.js';
import { Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { extUriBiasedIgnorePathCase } from '../../../../../../base/common/resources.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISessionLabel, ISessionLabelsService } from '../../../browser/sessionLabelsService.js';
import { MANAGE_SESSION_LABELS_COMMAND_ID } from '../../../browser/views/sessionLabelActions.js';
import { SessionLabelFilterActionViewItem } from '../../../browser/views/sessionLabelFilterActionViewItem.js';
import { SessionsListFilters } from '../../../browser/views/sessionsListFilters.js';

suite('SessionLabelFilterActionViewItem', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('names the labels it shows, picks one label alone, adds or removes one with Ctrl (Cmd on macOS) in a native or HTML menu, and clears or manages them', async () => {
		store.add(toDisposable(() => ModifierKeyEmitter.disposeInstance()));
		const labels: ISessionLabel[] = [{ id: 'private', name: 'Private', color: '#e5484d' }, { id: 'work', name: 'Work' }];
		const filters = store.add(new SessionsListFilters(store.add(new InMemoryStorageService()), store.add(new NullLogService()), new TestConfigurationService(), upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase })));
		let delegate: IContextMenuDelegate | undefined;
		const commands: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ISessionLabelsService, new class extends mock<ISessionLabelsService>() {
			override readonly onDidChange = Event.None;
			override getLabels() { return labels; }
		});
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(menu: IContextMenuDelegate) { delegate = menu; }
		});
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string): Promise<T | undefined> {
				commands.push(id);
				return undefined;
			}
		});
		instantiationService.stub(IThemeService, new TestThemeService());
		const item = store.add(instantiationService.createInstance(SessionLabelFilterActionViewItem, toAction({ id: 'filterByLabel', label: 'Filter by Label', run: () => { } }), undefined, filters));
		const container = mainWindow.document.createElement('div');
		item.render(container);

		const steps: { readonly shows: string | null | undefined; readonly menu: string[] }[] = [];
		const open = () => {
			container.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			const expanded = container.getAttribute('aria-expanded');
			delegate!.onHide?.(false);
			return { expanded, collapsed: container.getAttribute('aria-expanded') };
		};
		const record = () => {
			open();
			steps.push({
				shows: container.querySelector('.sessions-label-filter-label')?.textContent,
				menu: delegate!.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`),
			});
		};
		const action = (label: string) => delegate!.getActions().find(candidate => candidate.label === label)!;
		// As a native menu runs an item: it passes the modifiers of the click, Ctrl or Cmd as the platform has it, for the context
		const pickNative = async (label: string, additive = false) => {
			const context = delegate!.getActionsContext?.({ ctrlKey: additive, metaKey: additive });
			await action(label).run(context);
		};
		// As an HTML menu runs an item: it asked for its context without a click, and runs the item with its own item; the
		// window's keys have the modifiers
		const pickHtml = async (label: string, additive = false) => {
			delegate!.getActionsContext?.();
			const modifiers = { ctrlKey: additive, metaKey: additive };
			mainWindow.dispatchEvent(new KeyboardEvent('keydown', { key: isMacintosh ? 'Meta' : 'Control', ...modifiers }));
			await action(label).run({ menuItem: label });
			mainWindow.dispatchEvent(new KeyboardEvent('keyup', { key: isMacintosh ? 'Meta' : 'Control' }));
		};

		const expansion = open();
		record();
		await pickNative('Private');
		record();
		await pickHtml('Work', true);
		record();
		await pickNative('Private', true);
		record();
		await pickHtml('No Label');
		record();
		await pickNative('All Labels');
		record();
		await pickHtml('Manage Labels...');

		const menu = (checked: readonly string[]) => ['All Labels', '---', 'Private', 'Work', 'No Label', '---', 'Manage Labels...'].map(label => checked.includes(label) ? `${label} (checked)` : label);
		assert.deepStrictEqual({ expansion, steps, commands }, {
			expansion: { expanded: 'true', collapsed: 'false' },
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
});
