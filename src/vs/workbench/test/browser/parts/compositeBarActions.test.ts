/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../base/browser/dom.js';
import { BaseActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Action } from '../../../../base/common/actions.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { spinningLoading } from '../../../../platform/theme/common/iconRegistry.js';
import { CompositeBarAction, CompositeBarActionViewItem } from '../../../browser/parts/compositeBarActions.js';
import { IconBadge, NumberBadge } from '../../../services/activity/common/activity.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';
import '../../../../base/browser/ui/codicons/codiconStyles.js';
import '../../../browser/parts/activitybar/media/activityaction.css';
import '../../../browser/parts/media/paneCompositePart.css';

suite('CompositeBarActionViewItem', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let workbench: HTMLElement;

	setup(() => {
		workbench = append(mainWindow.document.body, $('.monaco-workbench'));
		workbench.style.setProperty('--vscode-codiconFontSize-compact', '12px');
	});

	teardown(() => {
		workbench.remove();
	});

	test('keeps the profile badge legible in high contrast and restores its normal color after blur', () => {
		workbench.style.setProperty('--vscode-strokeThickness', '1px');
		workbench.style.setProperty('--vscode-contrastBorder', 'blue');
		workbench.style.setProperty('--vscode-profileBadge-foreground', 'white');
		workbench.style.setProperty('--vscode-activityBar-foreground', 'black');

		const activityBar = append(workbench, $('.activitybar'));
		const globalActions = append(append(activityBar, $('.content')), $('.global-activity'));
		const actionBar = append(globalActions, $('.monaco-action-bar'));
		const item = append(actionBar, $('.action-item'));
		const badge = append(append(item, $('.profile-badge')), $('.profile-text-overlay'));
		badge.textContent = 'EM';
		const action = store.add(new Action('test.manage'));
		const viewItem = store.add(new BaseActionViewItem(undefined, action));
		viewItem.render(item);
		viewItem.focus();

		const styles = () => {
			const { color, outlineStyle, outlineWidth, outlineColor } = mainWindow.getComputedStyle(badge);
			return { color, outline: outlineStyle === 'none' ? undefined : { style: outlineStyle, width: outlineWidth, color: outlineColor } };
		};
		workbench.classList.add('hc-black');
		const dark = styles();
		workbench.classList.replace('hc-black', 'hc-light');
		const light = styles();
		workbench.classList.remove('hc-light');
		const normalFocused = styles();
		const windowFocused = mainWindow.document.hasFocus();
		const outside = append(workbench, $('input'));
		outside.focus();
		const normalBlurred = styles();

		const highContrast = { color: 'rgb(255, 255, 255)', outline: { style: 'solid', width: '1px', color: 'rgb(0, 0, 255)' } };
		assert.deepStrictEqual({ dark, light, normalFocused, normalBlurred }, {
			dark: highContrast,
			light: highContrast,
			normalFocused: { color: windowFocused ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)', outline: undefined },
			normalBlurred: { color: 'rgb(255, 255, 255)', outline: undefined },
		});
	});

	const layouts = [
		{ name: 'top activity bar', section: '.header-or-footer.header', compact: true, icon: true, size: 13 },
		{ name: 'bottom activity bar', section: '.header-or-footer.footer', compact: true, icon: true, size: 13 },
		{ name: 'title icons', section: '.title', compact: true, icon: true, size: 13 },
		{ name: 'compact left activity bar', section: undefined, side: 'left', compact: true, icon: true, size: 13 },
		{ name: 'compact right activity bar', section: undefined, side: 'right', compact: true, icon: true, size: 13 },
	];

	for (const layout of layouts) {
		test(`renders a square spinning icon badge in ${layout.name} without changing number badges`, () => {
			let compositeBar: HTMLElement;
			if (layout.section) {
				const part = append(workbench, $('.pane-composite-part'));
				const section = append(part, $(layout.section));
				compositeBar = append(append(section, $('.composite-bar-container')), $('.composite-bar'));
			} else {
				const part = append(workbench, $(`.activitybar.${layout.side}${layout.compact ? '.compact' : ''}`));
				compositeBar = append(append(part, $('.content')), $('.composite-bar'));
			}
			const actionBar = append(compositeBar, $('.monaco-action-bar'));
			const actions = append(actionBar, $('ul.actions-container'));
			const container = append(actions, $('li.action-item'));
			const action = store.add(new CompositeBarAction({ id: 'testing', name: 'Testing' }));
			const instantiationService = workbenchInstantiationService(undefined, store);
			const viewItem = store.add(instantiationService.createInstance(CompositeBarActionViewItem, action, {
				icon: layout.icon,
				compact: layout.compact,
				colors: () => ({}),
				hoverOptions: { position: () => HoverPosition.RIGHT },
			}, () => true));
			viewItem.render(container);

			const badge = container.querySelector<HTMLElement>('.badge')!;
			const content = badge.querySelector<HTMLElement>('.badge-content')!;
			const numberBadge = new NumberBadge(12345, () => '12345 tests');
			const numberState = () => {
				const style = mainWindow.getComputedStyle(content);
				return {
					text: content.textContent,
					width: content.offsetWidth,
					height: content.offsetHeight,
					padding: style.padding,
					classes: badge.className,
					label: container.getAttribute('aria-label'),
				};
			};
			action.activities = [{ badge: numberBadge }];
			const initialNumberState = numberState();

			action.activities = [{ badge: new IconBadge(spinningLoading, () => 'Tests are running') }];
			const style = mainWindow.getComputedStyle(content);
			assert.deepStrictEqual({
				width: content.offsetWidth,
				height: content.offsetHeight,
				padding: style.padding,
				display: style.display,
				alignItems: style.alignItems,
				justifyContent: style.justifyContent,
				fontSize: style.fontSize,
				spinning: content.classList.contains('codicon-modifier-spin'),
				label: container.getAttribute('aria-label'),
				decorativeCap: container.querySelector('.active-item-indicator > .tab-connected-edge')?.getAttribute('aria-hidden'),
				decorativeDivider: container.querySelector('.tab-divider')?.getAttribute('aria-hidden'),
				legacyDividerDisplay: mainWindow.getComputedStyle(container.querySelector('.tab-divider')!).display,
			}, {
				width: layout.size,
				height: layout.size,
				padding: '0px',
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'center',
				fontSize: '12px',
				spinning: true,
				label: 'Testing - Tests are running',
				decorativeCap: 'true',
				decorativeDivider: 'true',
				legacyDividerDisplay: 'none',
			});

			action.activities = [{ badge: numberBadge }];
			assert.deepStrictEqual(numberState(), initialNumberState);
		});
	}

	test('keeps the descriptions of number badges in the label while an icon badge is shown', () => {
		const container = append(workbench, $('li.action-item'));
		const action = store.add(new CompositeBarAction({ id: 'testing', name: 'Explorer' }));
		const viewItem = store.add(workbenchInstantiationService(undefined, store).createInstance(CompositeBarActionViewItem, action, {
			icon: true,
			colors: () => ({}),
			hoverOptions: { position: () => HoverPosition.RIGHT },
		}, () => true));
		viewItem.render(container);

		action.activities = [
			{ badge: new NumberBadge(2, () => '2 unsaved files') },
			{ badge: new IconBadge(spinningLoading, () => `'project' is open at feature-x`) }
		];

		assert.strictEqual(container.getAttribute('aria-label'), `Explorer - 'project' is open at feature-x - 2 unsaved files`);
	});
});
