/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, getWindow } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Action } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import Severity from '../../../../../base/common/severity.js';
import { mock, upcastDeepPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { TestTerminalGroupService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ITerminalConfigurationService, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../browser/terminal.js';
import { ITerminalAppearanceCustomization } from '../../browser/terminalActions.js';
import { SingleTerminalTabActionViewItem } from '../../browser/terminalView.js';
import { ITerminalConfiguration } from '../../common/terminal.js';
import '../../browser/media/terminal.css';

suite('Single terminal tab layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('ellipsizes long titles and preserves adjacent actions when resized or renamed', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const titleChange = store.add(new Emitter<ITerminalInstance>());
		const instance = new class extends mock<ITerminalInstance>() {
			override title = 'zsh';
			override readonly icon = Codicon.terminal;
			override readonly statusList = upcastDeepPartial<ITerminalInstance['statusList']>({
				primary: { id: 'test-status', severity: Severity.Warning, icon: Codicon.warning }
			});
		};
		const groupService = new TestTerminalGroupService();
		groupService.activeInstance = instance;
		instantiationService.stub(ITerminalGroupService, groupService);
		instantiationService.stub(ITerminalAppearanceCustomization, new class extends mock<ITerminalAppearanceCustomization>() { });
		instantiationService.stub(ITerminalConfigurationService, new class extends mock<ITerminalConfigurationService>() {
			override readonly config = upcastDeepPartial<ITerminalConfiguration>({ tabs: { separator: '-' } });
		});
		instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
			override readonly onAnyInstancePrimaryStatusChange = Event.None;
			override readonly onAnyInstanceIconChange = Event.None;
			override readonly onAnyInstanceTitleChange = titleChange.event;
			override readonly onDidChangeInstanceCapability = Event.None;
		});
		const root = append(document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		root.style.width = '300px';
		const container = append(root, $('div'));
		const action = instantiationService.createInstance(MenuItemAction, { id: 'terminal.focus', title: 'Focus Terminal' }, undefined, undefined, undefined, undefined);
		const actionBar = store.add(new ActionBar(container, {
			actionViewItemProvider: candidate => candidate === action ? instantiationService.createInstance(SingleTerminalTabActionViewItem, action, []) : undefined
		}));
		actionBar.push([action, ...['New', 'Split', 'Kill'].map(name => store.add(new Action(name, name)))]);
		const label = container.querySelector<HTMLElement>('.single-terminal-tab')!;
		const text = () => label.querySelector<HTMLElement>('.single-terminal-tab-text')!;
		const items = [...container.querySelectorAll<HTMLElement>('.action-item')];
		const actionWidths = items.slice(1).map(item => item.getBoundingClientRect().width);
		const checkLayout = (truncated: boolean) => {
			const bounds = container.getBoundingClientRect();
			assert.deepStrictEqual({
				truncated: text().scrollWidth > text().clientWidth,
				ellipsis: getWindow(label).getComputedStyle(text()).textOverflow,
				iconCount: label.querySelectorAll(':scope > .codicon').length,
				singleLine: text().getBoundingClientRect().height < 32,
				iconsFit: [...label.querySelectorAll<HTMLElement>(':scope > .codicon')].every(icon => {
					const rect = icon.getBoundingClientRect();
					const bounds = label.getBoundingClientRect();
					return rect.width === 16 && rect.left >= bounds.left && rect.right <= bounds.right;
				}),
				actionWidths: items.slice(1).map(item => item.getBoundingClientRect().width),
				actionsFit: items.slice(1).every(item => {
					const rect = item.getBoundingClientRect();
					return rect.left >= label.getBoundingClientRect().right && rect.right <= bounds.right;
				})
			}, { truncated, ellipsis: 'ellipsis', iconCount: 2, singleLine: true, iconsFit: true, actionWidths, actionsFit: true });
		};
		checkLayout(false);
		instance.title = '$(loading~spin) Loading $(check) Ready';
		titleChange.fire(instance);
		await Promise.resolve();
		checkLayout(false);
		instance.title = 'C:\\Users\\developer\\AppData\\Local\\Temp\\remote-session\\workspace\\Investigate terminal header actions and long Windows paths';
		titleChange.fire(instance);
		await Promise.resolve();
		checkLayout(true);
		root.style.width = '1400px';
		checkLayout(false);
		root.style.width = '300px';
		checkLayout(true);
		instance.title = 'zsh';
		titleChange.fire(instance);
		await Promise.resolve();
		checkLayout(false);
	});
});
