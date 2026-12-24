/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { addDisposableListener, isActiveElement } from '../../../../base/browser/dom.js';
import { getBaseLayerHoverDelegate, setBaseLayerHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate2.js';
import { EventType as TouchEventType } from '../../../../base/browser/touch.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { SubmenuAction, toAction } from '../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Event as CommonEvent } from '../../../../base/common/event.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { IContextViewService } from '../../../contextview/browser/contextView.js';
import { IHoverService } from '../../../hover/browser/hover.js';
import { NullHoverService } from '../../../hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { MockKeybindingService } from '../../../keybinding/test/common/mockKeybindingService.js';
import { IKeybindingService, IKeyboardEvent } from '../../../keybinding/common/keybinding.js';
import { ResolutionResult, ResultKind } from '../../../keybinding/common/keybindingResolver.js';
import { ILayoutService } from '../../../layout/browser/layoutService.js';
import { IOpenerService } from '../../../opener/common/opener.js';
import { NullOpenerService } from '../../../opener/test/common/nullOpenerService.js';
import { URI } from '../../../../base/common/uri.js';
import { acceptSelectedActionCommand, ActionList, ActionListItemKind, ActionListWidget, IActionListDelegate, IActionListItem, IActionListOptions } from '../../browser/actionList.js';
import { AnchorPosition } from '../../../../base/common/layout.js';

interface ITestActionItem {
	readonly id: string;
	readonly checked?: boolean;
}

function action(id: string): IActionListItem<ITestActionItem> {
	return { kind: ActionListItemKind.Action, label: id, item: { id } };
}

function separator(label?: string): IActionListItem<ITestActionItem> {
	return { kind: ActionListItemKind.Separator, label };
}

function createActionListWidget(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, options: {
	readonly items?: readonly IActionListItem<ITestActionItem>[];
	readonly onFilter?: (filter: string, cancellationToken: CancellationToken) => Promise<readonly IActionListItem<ITestActionItem>[]>;
	readonly onHide?: () => void;
	readonly onHover?: IActionListDelegate<ITestActionItem>['onHover'];
	readonly onSelect?: (item: ITestActionItem) => void;
	readonly listOptions?: Partial<IActionListOptions>;
	readonly keybindingService?: IKeybindingService;
}): ActionListWidget<ITestActionItem> {
	const instantiationService = disposables.add(new TestInstantiationService());
	instantiationService.set(IKeybindingService, options.keybindingService ?? new MockKeybindingService());
	instantiationService.set(IHoverService, NullHoverService);
	instantiationService.set(IOpenerService, NullOpenerService);
	const delegate = {
		onHide: options.onHide ?? (() => { }),
		onSelect: options.onSelect ?? (() => { }),
		onFilter: options.onFilter,
		onHover: options.onHover,
	};

	const widget = disposables.add(instantiationService.createInstance(
		ActionListWidget<ITestActionItem>,
		'testActionList',
		false,
		options.items ?? [action('initial')],
		delegate,
		undefined,
		{ showFilter: true, ...options.listOptions },
	));

	if (widget.filterContainer) {
		document.body.appendChild(widget.filterContainer);
		disposables.add({ dispose: () => widget.filterContainer?.remove() });
	}
	// The header banner is a standalone element the caller attaches (like the
	// filter container), so the test appends it to exercise header behaviors.
	const headerContainer = widget.headerContainer;
	if (headerContainer) {
		document.body.appendChild(headerContainer);
		disposables.add({ dispose: () => headerContainer.remove() });
	}
	document.body.appendChild(widget.domNode);
	disposables.add({ dispose: () => widget.domNode.remove() });
	if (widget.footerContainer) {
		document.body.appendChild(widget.footerContainer);
		disposables.add({ dispose: () => widget.footerContainer?.remove() });
	}
	widget.layout(200, 200);

	return widget;
}

function typeFilter(widget: ActionListWidget<ITestActionItem>, value: string): void {
	assert.ok(widget.filterInput);
	widget.filterInput.value = value;
	widget.filterInput.dispatchEvent(new Event('input'));
}

function dispatchKeyDown(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
	const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
	target.dispatchEvent(event);
	return event;
}

function settleLayout(): Promise<void> {
	return new Promise(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
}

function getVisibleRowText(widget: ActionListWidget<ITestActionItem>): string[] {
	return Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row'))
		.map(row => row.textContent ?? '')
		.filter(text => text.length > 0);
}

function withWindowInnerHeight<T>(height: number, callback: () => T): T {
	const originalDescriptor = Object.getOwnPropertyDescriptor(mainWindow, 'innerHeight');
	Object.defineProperty(mainWindow, 'innerHeight', { configurable: true, value: height });
	try {
		return callback();
	} finally {
		if (originalDescriptor) {
			Object.defineProperty(mainWindow, 'innerHeight', originalDescriptor);
		} else {
			Reflect.deleteProperty(mainWindow, 'innerHeight');
		}
	}
}

function withWindowInnerWidth<T>(width: number, callback: () => T): T {
	const originalDescriptor = Object.getOwnPropertyDescriptor(mainWindow, 'innerWidth');
	Object.defineProperty(mainWindow, 'innerWidth', { configurable: true, value: width });
	try {
		return callback();
	} finally {
		if (originalDescriptor) {
			Object.defineProperty(mainWindow, 'innerWidth', originalDescriptor);
		} else {
			Reflect.deleteProperty(mainWindow, 'innerWidth');
		}
	}
}

function createActionList(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, items: readonly IActionListItem<ITestActionItem>[], options?: {
	readonly listOptions?: Partial<IActionListOptions>;
	readonly anchor?: { x: number; y: number; width: number; height: number };
}): ActionList<ITestActionItem> {
	const instantiationService = disposables.add(new TestInstantiationService());
	instantiationService.set(IKeybindingService, new MockKeybindingService());
	instantiationService.set(IHoverService, NullHoverService);
	instantiationService.set(IOpenerService, NullOpenerService);
	instantiationService.stub(IContextViewService, {
		layout: () => { },
		hideContextView: () => { },
		getContextViewElement: () => document.body,
	} as Partial<IContextViewService> as IContextViewService);
	instantiationService.stub(ILayoutService, {
		getContainer: () => document.body,
		mainContainer: document.body,
		activeContainer: document.body,
		onDidLayoutMainContainer: CommonEvent.None,
		onDidLayoutContainer: CommonEvent.None,
		onDidLayoutActiveContainer: CommonEvent.None,
		onDidAddContainer: CommonEvent.None,
		onDidChangeActiveContainer: CommonEvent.None,
	} as Partial<ILayoutService> as ILayoutService);

	const list = disposables.add(instantiationService.createInstance(
		ActionList<ITestActionItem>,
		'testActionList',
		false,
		items,
		{
			onHide: () => { },
			onSelect: () => { },
		},
		undefined,
		{ showFilter: true, ...options?.listOptions },
		options?.anchor ?? { x: 10, y: 150, width: 20, height: 20 },
	));

	const widget = document.createElement('div');
	widget.classList.add('action-widget');
	document.body.appendChild(widget);
	disposables.add({ dispose: () => widget.remove() });
	if (list.filterContainer) {
		widget.appendChild(list.filterContainer);
	}
	widget.appendChild(list.domNode);

	return list;
}

suite('ActionListWidget', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('it opens on its checked item, scrolling only where that item is out of view, so the items above it in view still show', () => {
		const checked: IActionListItem<ITestActionItem> = { kind: ActionListItemKind.Action, label: 'current', item: { id: 'current', checked: true } };
		// More items than its height shows, as a picker of many choices has
		const widget = createActionListWidget(disposables, { items: [action('first'), separator(), checked, ...Array.from({ length: 30 }, (_, index) => action(`other-${index}`))] });
		const row = (index: number) => widget.domNode.querySelector<HTMLElement>(`.monaco-list-row[data-index="${index}"]`);

		assert.deepStrictEqual({ firstShows: !!row(0), focused: row(2)?.classList.contains('focused') }, { firstShows: true, focused: true });
	});

	test('the footer name is independently keyboard-operable without selecting a row', () => {
		let renames = 0;
		let selections = 0;
		const widget = createActionListWidget(disposables, {
			onSelect: () => selections++,
			listOptions: {
				showFilter: false,
				footerText: 'Shared as \'Workstation\'.',
				footerAction: toAction({ id: 'rename', label: 'Workstation', tooltip: 'Rename Remote Environment', run: () => renames++ }),
			},
		});
		widget.focus();
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
		const link = widget.footerContainer!.querySelector<HTMLElement>('.monaco-link')!;
		dispatchKeyDown(list, { key: 'Tab' });
		const tabFocus = isActiveElement(link);
		dispatchKeyDown(link, { key: 'Tab', shiftKey: true });
		const shiftTabFocus = isActiveElement(list);
		dispatchKeyDown(list, { key: 'Tab' });
		dispatchKeyDown(link, { key: 'Enter', keyCode: 13 });
		assert.deepStrictEqual({
			tabFocus, shiftTabFocus, renames, selections,
			label: link.getAttribute('aria-label'),
			popup: link.getAttribute('aria-haspopup'),
			text: widget.footerContainer?.textContent,
		}, {
			tabFocus: true, shiftTabFocus: true, renames: 1, selections: 0,
			label: 'Rename Remote Environment', popup: 'dialog', text: 'Shared as \'Workstation\'.',
		});
	});

	test('footer navigation only intercepts forward Tab from the list and Shift+Tab from the link', () => {
		const widget = createActionListWidget(disposables, {
			listOptions: {
				showFilter: true,
				footerText: 'Shared as Workstation',
				footerAction: toAction({ id: 'rename', label: 'Workstation', run: () => { } }),
			},
		});
		widget.focus();
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
		const link = widget.footerContainer!.querySelector<HTMLElement>('.monaco-link')!;
		const reverseFromList = dispatchKeyDown(list, { key: 'Tab', shiftKey: true });
		const reverseKeptListFocus = isActiveElement(list);
		const forwardFromList = dispatchKeyDown(list, { key: 'Tab' });
		const forwardFocusedLink = isActiveElement(link);
		const forwardFromLink = dispatchKeyDown(link, { key: 'Tab' });
		const reverseFromLink = dispatchKeyDown(link, { key: 'Tab', shiftKey: true });
		assert.deepStrictEqual({
			reverseFromList: reverseFromList.defaultPrevented,
			reverseKeptListFocus,
			forwardFromList: forwardFromList.defaultPrevented,
			forwardFocusedLink,
			forwardFromLink: forwardFromLink.defaultPrevented,
			reverseFromLink: reverseFromLink.defaultPrevented,
			reverseFocusedList: isActiveElement(list),
		}, {
			reverseFromList: false,
			reverseKeptListFocus: true,
			forwardFromList: true,
			forwardFocusedLink: true,
			forwardFromLink: false,
			reverseFromLink: true,
			reverseFocusedList: true,
		});
	});

	test('the footer links the name rather than matching text in the status prefix', () => {
		const widget = createActionListWidget(disposables, {
			listOptions: {
				footerText: 'Registered as GitHub environment \'GitHub\'.',
				footerAction: toAction({ id: 'rename', label: 'GitHub', run: () => { } }),
			},
		});
		assert.deepStrictEqual({
			before: widget.footerContainer?.firstChild?.textContent,
			link: widget.footerContainer?.querySelector('.monaco-link')?.textContent,
		}, { before: 'Registered as GitHub environment \'', link: 'GitHub' });
	});

	test('the header name is reached with Shift+Tab from the list and describes the list', () => {
		let renames = 0;
		const widget = createActionListWidget(disposables, {
			listOptions: {
				showFilter: false,
				headerText: 'Will be shared as: Workstation',
				headerAction: toAction({ id: 'rename', label: 'Workstation', tooltip: 'Rename Remote Environment', run: () => renames++ }),
				footerText: 'Policy footer',
			},
		});
		widget.focus();
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
		const link = widget.headerContainer!.querySelector<HTMLElement>('.monaco-link')!;
		const forwardFromList = dispatchKeyDown(list, { key: 'Tab' });
		const reverseFromList = dispatchKeyDown(list, { key: 'Tab', shiftKey: true });
		const reverseFocusedLink = isActiveElement(link);
		const reverseFromLink = dispatchKeyDown(link, { key: 'Tab', shiftKey: true });
		const forwardFromLink = dispatchKeyDown(link, { key: 'Tab' });
		const forwardFocusedList = isActiveElement(list);
		link.click();
		const headerText = widget.headerContainer!.querySelector('.action-list-header-text')!;
		assert.deepStrictEqual({
			forwardFromList: forwardFromList.defaultPrevented,
			reverseFromList: reverseFromList.defaultPrevented,
			reverseFocusedLink,
			reverseFromLink: reverseFromLink.defaultPrevented,
			forwardFromLink: forwardFromLink.defaultPrevented,
			forwardFocusedList,
			renames,
			text: headerText.textContent,
			describedBy: list.getAttribute('aria-describedby'),
		}, {
			forwardFromList: false,
			reverseFromList: true,
			reverseFocusedLink: true,
			reverseFromLink: false,
			forwardFromLink: true,
			forwardFocusedList: true,
			renames: 1,
			text: 'Will be shared as: Workstation',
			describedBy: `${headerText.id} ${widget.footerContainer!.id}`,
		});
	});

	test('label icons are decorative, preserve the selection icon, and reset when a row is reused', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('GitHub Environments'), labelIcon: Codicon.github, group: { title: '', icon: Codicon.check } }],
			listOptions: { showFilter: false },
		});
		const before = {
			check: !!widget.domNode.querySelector('.codicon-check'),
			icon: !!widget.domNode.querySelector('.action-list-label-icon.codicon-github'),
			decorative: widget.domNode.querySelector('.action-list-label-icon')?.getAttribute('aria-hidden'),
			label: widget.domNode.querySelector('.title')?.textContent,
		};
		widget.updateItems([action('Off')]);
		assert.deepStrictEqual({
			before,
			after: {
				staleIcon: !!widget.domNode.querySelector('.codicon-github'),
				iconWidth: widget.domNode.querySelector('.action-list-label-icon')?.getBoundingClientRect().width,
				label: widget.domNode.querySelector('.title')?.textContent,
			},
		}, {
			before: { check: true, icon: true, decorative: 'true', label: 'GitHub Environments' },
			after: { staleIcon: false, iconWidth: 0, label: 'Off' },
		});
	});

	test('wrapped details resize rows without clipping or overlapping subsequent items', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('Remote environment'), detail: 'Access agents on this machine from VS Code, vscode.dev/agents, GitHub apps, or github.com/copilot. '.repeat(3) }, action('Next')],
			listOptions: { showFilter: false, wrapDetails: true },
		});
		const wrapper = document.createElement('div');
		wrapper.classList.add('action-widget');
		widget.domNode.parentElement?.insertBefore(wrapper, widget.domNode);
		wrapper.appendChild(widget.domNode);
		disposables.add({ dispose: () => wrapper.remove() });
		widget.layout(600, 180);
		const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action');
		const detail = rows[0].querySelector<HTMLElement>('.detail')!;
		const narrowHeight = rows[0].getBoundingClientRect().height;
		const narrow = {
			wraps: detail.getBoundingClientRect().height > 14,
			fitsWidth: detail.scrollWidth <= detail.clientWidth,
			fitsHeight: detail.getBoundingClientRect().bottom <= rows[0].getBoundingClientRect().bottom,
			noOverlap: rows[1].getBoundingClientRect().top >= rows[0].getBoundingClientRect().bottom,
		};
		widget.layout(600, 360);
		assert.deepStrictEqual({
			...narrow,
			shrinksWhenWidened: rows[0].getBoundingClientRect().height < narrowHeight,
			measuredTotal: widget.computeListHeight() === [...rows].reduce((sum, row) => sum + row.getBoundingClientRect().height, 0),
		}, { wraps: true, fitsWidth: true, fitsHeight: true, noOverlap: true, shrinksWhenWidened: true, measuredTotal: true });
	});

	test('wrapped details release the explicit width before a natural-width layout', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('Remote environment'), detail: 'A wrapping description for this remote environment.' }],
			listOptions: { showFilter: false, wrapDetails: true },
		});
		const wrapper = document.createElement('div');
		wrapper.classList.add('action-widget');
		wrapper.style.width = '240px';
		widget.domNode.parentElement?.insertBefore(wrapper, widget.domNode);
		wrapper.appendChild(widget.domNode);
		disposables.add({ dispose: () => wrapper.remove() });
		widget.layout(200, 180);
		const explicitWidth = widget.domNode.style.width;
		widget.layout(200);
		const naturalWidth = { style: widget.domNode.style.width, measured: widget.domNode.getBoundingClientRect().width };
		widget.layout(200, 300);
		assert.deepStrictEqual({ explicitWidth, naturalWidth, updatedWidth: widget.domNode.style.width }, {
			explicitWidth: '180px', naturalWidth: { style: '', measured: 240 }, updatedWidth: '300px',
		});
	});

	test('the footer describes the list for screen readers', () => {
		const widget = createActionListWidget(disposables, { listOptions: { footerText: 'Shared as Test Machine' } });
		const describedBy = widget.domNode.querySelector('[aria-describedby]')?.getAttribute('aria-describedby');
		assert.deepStrictEqual({
			describedBy: describedBy === widget.footerContainer?.id,
			text: widget.footerContainer?.textContent,
		}, { describedBy: true, text: 'Shared as Test Machine' });
	});

	test('keeps shared badges borderless and sized without workbench size tokens', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('model'), badge: 'Preview' }],
			listOptions: { showFilter: false },
		});
		widget.domNode.classList.add('action-widget');
		const badge = widget.domNode.querySelector<HTMLElement>('.action-item-badge')!;
		for (const token of ['--vscode-spacing-size60', '--vscode-cornerRadius-circle', '--vscode-fontSize-label2', '--vscode-strokeThickness']) {
			badge.style.setProperty(token, 'initial');
		}
		badge.style.setProperty('--vscode-contrastBorder', '#ffffff');
		const style = mainWindow.getComputedStyle(badge);
		const defaultStyle = {
			padding: style.padding,
			borderWidth: style.borderWidth,
			borderRadius: style.borderRadius,
			fontSize: style.fontSize,
			height: badge.getBoundingClientRect().height,
		};
		badge.style.lineHeight = '16px';

		assert.deepStrictEqual({ defaultStyle, customizedHeight: badge.getBoundingClientRect().height }, {
			defaultStyle: {
				padding: '0px 6px',
				borderWidth: '0px',
				borderRadius: '9999px',
				fontSize: '11px',
				height: 18,
			},
			customizedHeight: 16,
		});
	});

	test('includes primary and additional badges in accessible labels and clears them on reuse', () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('Assisted permissions'),
				badge: 'Experimental',
				additionalBadges: [{ label: 'Org default', className: 'organization-default', tooltip: 'Default for new chats.' }],
				detail: 'Evaluates risk before running tools',
			}],
			listOptions: { showFilter: false },
		});
		const readRow = () => {
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.action')!;
			const badge = row.querySelector<HTMLElement>('.action-item-badge')!;
			return {
				label: row.ariaLabel,
				badge: badge.textContent,
				badgeHidden: badge.ariaHidden,
				badgeVisible: badge.style.display !== 'none',
				afterTitle: badge.previousElementSibling?.classList.contains('title'),
				additionalBadges: Array.from(row.querySelectorAll('.action-item-additional-badges .action-item-badge'), element => ({
					text: element.textContent, className: element.className,
				})),
			};
		};
		const initial = readRow();
		widget.updateItems([action('Manual permissions')]);

		assert.deepStrictEqual({ initial, updated: readRow() }, {
			initial: {
				label: 'Assisted permissions, Experimental, Org default, Evaluates risk before running tools',
				badge: 'Experimental',
				badgeHidden: 'true',
				badgeVisible: true,
				afterTitle: true,
				additionalBadges: [{ text: 'Org default', className: 'action-item-badge organization-default' }],
			},
			updated: {
				label: 'Manual permissions',
				badge: '',
				badgeHidden: 'true',
				badgeVisible: false,
				afterTitle: true,
				additionalBadges: [],
			},
		});
	});

	test('keeps leading badges in visual and accessible order when rows resolve or are reused', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('Pull Request'), badge: '#123', badgeBeforeLabel: true }],
			listOptions: { showFilter: false },
		});
		const read = () => {
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.action')!;
			return {
				ariaLabel: row.ariaLabel,
				order: [...row.children].filter(element => element.classList.contains('title') || element.classList.contains('action-item-badge')).map(element => element.textContent),
			};
		};
		const initial = read();
		widget.updateItems([{ ...action('Resolved title'), badge: '#123', badgeBeforeLabel: true }]);
		const resolved = read();
		widget.updateItems([{ ...action('Ordinary action'), badge: 'New' }]);
		assert.deepStrictEqual({ initial, resolved, reused: read() }, {
			initial: { ariaLabel: '#123, Pull Request', order: ['#123', 'Pull Request'] },
			resolved: { ariaLabel: '#123, Resolved title', order: ['#123', 'Resolved title'] },
			reused: { ariaLabel: 'Ordinary action, New', order: ['Ordinary action', 'New'] },
		});
	});

	test('toolbar labels remain actionable and revert to icons when a row is reused', () => {
		const selected: string[] = [];
		let configured = 0;
		const configure = toAction({ id: 'configure', label: 'Medium', tooltip: 'Configure Model, Medium', class: 'codicon-settings-gear', run: () => { configured++; } });
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('Model'), toolbarLabels: true, toolbarActions: [configure] }],
			onSelect: item => selected.push(item.id),
			listOptions: { showFilter: false, stopToolbarPointerPropagation: true },
		});
		const read = () => {
			const button = widget.domNode.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!;
			return { label: button.textContent, ariaLabel: button.getAttribute('aria-label'), icon: button.classList.contains('codicon') };
		};
		const initial = read();
		widget.domNode.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!.click();
		widget.updateItems([{ ...action('Model'), toolbarActions: [configure] }]);
		assert.deepStrictEqual({ initial, updated: read(), configured, selected }, {
			initial: { label: 'Medium', ariaLabel: 'Configure Model, Medium', icon: false },
			updated: { label: '', ariaLabel: 'Configure Model, Medium', icon: true },
			configured: 1,
			selected: [],
		});
	});

	test('visible toolbar labels are searchable without searching icon-only action labels', () => {
		const readout = toAction({ id: 'configure', label: 'Medium · 264K', run: () => { } });
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('Model with readout'), toolbarLabels: true, toolbarActions: [readout] },
				{ ...action('Model with icon'), toolbarActions: [readout] },
			],
		});
		typeFilter(widget, '264k');
		assert.deepStrictEqual(getVisibleRowText(widget), ['Model with readoutMedium · 264K']);
	});

	test('section badges are rendered and cleared on reuse', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...separator('Optimize for'), additionalBadges: [{ label: 'Org default', tooltip: 'Default for new chats.' }] }, action('Balance')],
			listOptions: { showFilter: false },
		});
		const read = () => Array.from(widget.domNode.querySelectorAll('.separator .action-item-badge'), badge => badge.textContent);
		const initial = read();
		widget.updateItems([separator('Models'), action('A model')]);
		assert.deepStrictEqual({ initial, updated: read() }, { initial: ['Org default'], updated: [] });
	});

	test('recycled action icons do not retain a previous fallback or theme color', () => {
		const widget = createActionListWidget(disposables, {
			items: [action('fallback')],
			listOptions: { showFilter: false },
		});
		widget.domNode.style.setProperty('--vscode-editorLightBulb-foreground', '#ffcc00');
		widget.domNode.style.setProperty('--vscode-problemsWarningIcon-foreground', '#ffaa00');
		widget.domNode.style.color = '#123456';
		const originalIcon = widget.domNode.querySelector<HTMLElement>('.monaco-list-row > .codicon')!;
		const iconState = () => {
			const icon = widget.domNode.querySelector<HTMLElement>('.monaco-list-row > .codicon')!;
			return { reused: icon === originalIcon, inlineColor: icon.style.color, color: mainWindow.getComputedStyle(icon).color };
		};
		const states = [iconState()];
		const icons = [
			Codicon.shield,
			{ ...Codicon.warning, color: { id: 'problemsWarningIcon.foreground' } },
			Codicon.shield,
		];
		for (const icon of icons) {
			widget.updateItems([{ ...action(icon.id), group: { title: '', icon } }]);
			states.push(iconState());
		}
		assert.deepStrictEqual(states, [
			{ reused: true, inlineColor: 'var(--vscode-editorLightBulb-foreground)', color: 'rgb(255, 204, 0)' },
			{ reused: true, inlineColor: '', color: 'rgb(18, 52, 86)' },
			{ reused: true, inlineColor: 'var(--vscode-problemsWarningIcon-foreground)', color: 'rgb(255, 170, 0)' },
			{ reused: true, inlineColor: '', color: 'rgb(18, 52, 86)' },
		]);
	});

	test('opening under a stationary pointer preserves keyboard focus and selection', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [action('first'), action('second'), action('third')],
			onSelect: item => selected.push(item.id),
			listOptions: { showFilter: false },
		});
		const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
		widget.focus();
		rows[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		rows[2].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		assert.strictEqual(widget.getFocusedElement()?.item?.id, 'first');

		widget.focusNext();
		rows[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		rows[2].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		widget.acceptSelected();
		assert.deepStrictEqual(selected, ['second']);
	});

	test('pointer movement enables hover on the initial row and subsequent rows', () => {
		const widget = createActionListWidget(disposables, {
			items: [action('first'), action('second'), action('third')],
			listOptions: { showFilter: false },
		});
		const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
		widget.focus();
		rows[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		rows[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		assert.strictEqual(widget.getFocusedElement()?.item?.id, 'second');

		rows[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		assert.strictEqual(widget.getFocusedElement()?.item?.id, 'third');
	});

	for (const scenario of ['unchanged', 'filtered', 'replaced', 'focus moved', 'hidden', 'disposed']) {
		test(`deferred hover preview: ${scenario}`, async () => {
			const preview = new DeferredPromise<{ canPreview: boolean }>();
			const third = action('third');
			const widget = createActionListWidget(disposables, {
				items: [action('first'), action('second'), third],
				onHover: () => preview.p,
			});
			widget.domNode.querySelectorAll('.monaco-list-row')[2].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			assert.strictEqual(widget.getFocusedElement(), third);

			switch (scenario) {
				case 'filtered': typeFilter(widget, 'first'); break;
				case 'replaced': widget.updateItems([action('first'), action('second'), action('replacement')], 'replacement'); break;
				case 'focus moved': widget.focusPrevious(); break;
				case 'hidden': widget.hide(); break;
				case 'disposed': widget.dispose(); break;
			}

			const focused = scenario === 'disposed' ? undefined : widget.getFocusedElement();
			await preview.complete({ canPreview: true });
			assert.strictEqual(third.canPreview, scenario === 'unchanged' ? true : undefined);
			if (scenario !== 'disposed') {
				assert.strictEqual(widget.getFocusedElement(), focused);
			}
		});
	}

	test('pointer movement to a disabled hover row restores list focus before hiding the previous toolbar', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('enabled'), toolbarActions: [toAction({ id: 'configure', label: 'Configure', run: () => { } })] },
				{ ...action('disabled'), disabled: true, hover: { content: 'Unavailable' } },
			],
			listOptions: { showFilter: false, tabThroughItemActions: true },
		});
		const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
		widget.focus();
		rows[0].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		widget.domNode.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!.focus();
		const before = widget.getFocusedElement()?.item?.id;
		rows[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		rows[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		const after = widget.getFocusedElement()?.item?.id;
		const focusRestored = document.activeElement === widget.domNode.querySelector('.monaco-list');
		widget.focusNext();

		assert.deepStrictEqual({ before, after, focusRestored, keyboardRecovered: widget.getFocusedElement()?.item?.id }, {
			before: 'enabled',
			after: undefined,
			focusRestored: true,
			keyboardRecovered: 'enabled',
		});
	});

	for (const filterAsCombobox of [false, true]) {
		test(`only keyboard navigation draws the selection border (combobox: ${filterAsCombobox})`, () => {
			const widget = createActionListWidget(disposables, {
				items: [action('first'), action('second')],
				listOptions: { showFilter: filterAsCombobox, focusFilterOnOpen: filterAsCombobox, filterAsCombobox },
			});
			widget.domNode.classList.add('action-widget');
			widget.domNode.style.setProperty('--vscode-menu-selectionBorder', '#0069cc');
			widget.domNode.style.setProperty('--vscode-list-focusOutline', '#0069cc');
			widget.domNode.style.setProperty('--vscode-contrastActiveBorder', 'transparent');
			const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
			const outline = () => mainWindow.getComputedStyle(widget.domNode.querySelector<HTMLElement>('.monaco-list-row.focused')!).outlineColor;

			widget.focus();
			widget.focusNext();
			const states = [outline()];
			rows[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			rows[0].classList.add('hovered');
			rows[0].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			states.push(outline());
			widget.focusNext();
			states.push(outline());
			rows[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			rows[0].classList.remove('hovered');
			rows[1].classList.add('hovered');
			rows[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementY: 1 }));
			states.push(outline());
			widget.focusPrevious();
			states.push(outline());
			rows[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			rows[1].classList.remove('hovered');
			rows[0].classList.add('hovered');
			rows[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
			states.push(outline());
			dispatchKeyDown(filterAsCombobox ? widget.filterInput! : widget.domNode.querySelector<HTMLElement>('.monaco-list')!, { key: 'Shift', keyCode: 16 });
			states.push(outline());
			if (filterAsCombobox) {
				widget.focus();
				states.push(outline());
			}

			assert.deepStrictEqual(states, [
				'rgb(0, 105, 204)',
				'rgba(0, 0, 0, 0)',
				'rgb(0, 105, 204)',
				'rgba(0, 0, 0, 0)',
				'rgb(0, 105, 204)',
				'rgba(0, 0, 0, 0)',
				'rgb(0, 105, 204)',
				...filterAsCombobox ? ['rgba(0, 0, 0, 0)'] : [],
			]);
		});
	}

	test('uses dashed high contrast hover and solid keyboard focus outlines', () => {
		const widget = createActionListWidget(disposables, {
			items: [action('first'), action('second')],
			listOptions: { showFilter: false },
		});
		widget.domNode.classList.add('action-widget');
		widget.domNode.style.setProperty('--vscode-menu-selectionBorder', '#f38518');
		widget.domNode.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
		widget.domNode.style.setProperty('--vscode-strokeThickness', '1px');
		widget.focus();
		widget.focusNext();
		const keyboardRow = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.focused')!;
		const readOutline = (row: HTMLElement) => {
			const style = mainWindow.getComputedStyle(row);
			return {
				color: style.outlineColor,
				offset: style.outlineOffset,
				style: style.outlineStyle,
				width: style.outlineWidth,
			};
		};
		const keyboard = readOutline(keyboardRow);
		const row = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.classList.add('hovered');
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));

		assert.deepStrictEqual({
			keyboard,
			pointer: readOutline(row),
		}, {
			keyboard: { color: 'rgb(243, 133, 24)', offset: '-1px', style: 'solid', width: '1px' },
			pointer: { color: 'rgb(243, 133, 24)', offset: '-1px', style: 'dashed', width: '1px' },
		});
	});

	test('filtered high contrast lists stay solid until pointer navigation occurs', () => {
		const widget = createActionListWidget(disposables, {
			items: [action('first'), action('second')],
			listOptions: { showFilter: true, focusFilterOnOpen: true, filterAsCombobox: true },
		});
		widget.domNode.classList.add('action-widget');
		widget.domNode.style.setProperty('--vscode-menu-selectionBorder', '#f38518');
		widget.domNode.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
		widget.domNode.style.setProperty('--vscode-strokeThickness', '1px');
		const readOutline = () => {
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.focused')!;
			const style = mainWindow.getComputedStyle(row);
			return { style: style.outlineStyle, color: style.outlineColor };
		};

		widget.focus();
		const initial = readOutline();
		widget.domNode.querySelector<HTMLElement>('.monaco-list')!
			.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		const deadSpace = readOutline();
		widget.filterInput!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		const filterPointer = readOutline();
		const focusedRow = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.focused')!;
		focusedRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		focusedRow.classList.add('hovered');
		focusedRow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		const pointer = readOutline();
		focusedRow.classList.remove('hovered');
		const pointerAway = readOutline();
		dispatchKeyDown(widget.filterInput!, { key: 'Shift', keyCode: 16 });
		const keyboard = readOutline();

		assert.deepStrictEqual({ initial, deadSpace, filterPointer, pointer, pointerAway, keyboard }, {
			initial: { style: 'solid', color: 'rgb(243, 133, 24)' },
			deadSpace: { style: 'solid', color: 'rgb(243, 133, 24)' },
			filterPointer: { style: 'solid', color: 'rgb(243, 133, 24)' },
			pointer: { style: 'dashed', color: 'rgb(243, 133, 24)' },
			pointerAway: { style: 'solid', color: 'rgb(243, 133, 24)' },
			keyboard: { style: 'solid', color: 'rgb(243, 133, 24)' },
		});
	});

	test('the first click selects its row without prior pointer movement', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [action('first'), action('second')],
			onSelect: item => selected.push(item.id),
			listOptions: { showFilter: false },
		});
		widget.focus();
		const row = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
		row.click();
		assert.deepStrictEqual(selected, ['second']);
	});

	for (const activation of ['click', 'tap'] as const) {
		test(`${activation} on an opted-in submenu row opens its submenu without selecting it`, () => {
			const selected: string[] = [];
			const widget = createActionListWidget(disposables, {
				items: [{
					...action('submenu-only'),
					submenuActions: [toAction({ id: 'child', label: 'Child', run: () => { } })],
					openSubmenuOnClick: true,
				}, {
					...action('actionable'),
					submenuActions: [toAction({ id: 'option', label: 'Option', run: () => { } })],
				}],
				onSelect: item => selected.push(item.id),
				listOptions: { showFilter: false },
			});
			const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
			const activate = (row: HTMLElement): void => {
				if (activation === 'click') {
					row.click();
				} else {
					const event = Object.assign(new CustomEvent(TouchEventType.Tap, { bubbles: true }), { initialTarget: row });
					row.dispatchEvent(event);
				}
			};

			activate(rows[0]);
			const submenuOnlyState = {
				selected: [...selected],
				expanded: rows[0].getAttribute('aria-expanded'),
				submenu: widget.domNode.querySelector('.action-list-submenu-panel .title')?.textContent,
			};
			activate(rows[1]);

			assert.deepStrictEqual({
				submenuOnlyState,
				selected,
			}, {
				submenuOnlyState: {
					selected: [],
					expanded: 'true',
					submenu: 'Child',
				},
				selected: ['actionable'],
			});
		});
	}

	for (const activation of ['click', 'tap', 'keyboard'] as const) {
		test(`${activation} opens opted-in live details and preserves them through refresh`, () => {
			const selected: string[] = [];
			const content = document.createElement('div');
			content.textContent = 'Running, Attached, 1s';
			const item = (): IActionListItem<ITestActionItem> => ({
				...action('shell'),
				hover: { content, expandable: true },
				openSubmenuOnClick: true,
			});
			const widget = createActionListWidget(disposables, {
				items: [item()],
				onSelect: entry => selected.push(entry.id),
				listOptions: { showFilter: false },
			});
			widget.focus();
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;
			if (activation === 'keyboard') {
				widget.acceptSelected();
			} else if (activation === 'tap') {
				row.dispatchEvent(Object.assign(new CustomEvent(TouchEventType.Tap, { bubbles: true }), { initialTarget: row }));
			} else {
				row.click();
			}
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			const opened = panel.style.display !== 'none' && panel.contains(content);
			const keyboardFocused = activation !== 'keyboard' || document.activeElement === panel;
			content.textContent = 'Running, Attached, 2s';
			widget.updateItems([item()], undefined, { preserveHover: true });
			const retained = panel.style.display !== 'none' && panel.contains(content);
			const elapsed = panel.textContent?.includes('Running, Attached, 2s');
			widget.updateItems([], undefined, { preserveHover: true });

			assert.deepStrictEqual({ selected, opened, keyboardFocused, retained, elapsed, closedOnCompletion: panel.style.display === 'none' }, {
				selected: [], opened: true, keyboardFocused: true, retained: true, elapsed: true, closedOnCompletion: true,
			});
		});
	}

	for (const zoom of [1, 1.25]) {
		test(`fractional hover content fits its panel at ${zoom} zoom`, () => {
			const widget = createActionListWidget(disposables, {
				items: [{ ...action('details'), hover: { content: 'Details about this action', expandable: true } }],
				listOptions: { showFilter: false },
			});
			widget.domNode.style.zoom = String(zoom);
			widget.domNode.style.fontFamily = 'monospace';
			widget.domNode.style.letterSpacing = '0.01px';
			widget.domNode.style.setProperty('--vscode-editorHoverWidget-border', 'transparent');
			widget.focus();
			widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
			const paragraph = widget.domNode.querySelector('.action-list-submenu-hover-header p')!;
			const range = document.createRange();
			range.selectNodeContents(paragraph);
			assert.strictEqual(range.getClientRects().length, 1);
		});
	}

	for (const zoom of [1, 1.25]) {
		for (const contentHeight of [80, 800]) {
			test(`bottom-aligned details remain above the input boundary at ${zoom} zoom with ${contentHeight}px content`, async () => {
				const content = document.createElement('div');
				content.style.cssText = `width: 200px; height: ${contentHeight}px;`;
				content.textContent = 'Background shell details';
				const item = (): IActionListItem<ITestActionItem> => ({
					...action('shell'),
					hover: { content, expandable: true, alignToParentBottom: true },
					openSubmenuOnClick: true,
				});
				const widget = createActionListWidget(disposables, {
					items: [item()],
					listOptions: { showFilter: false },
				});
				const popup = document.createElement('div');
				popup.className = 'action-widget';
				popup.style.cssText = `position: fixed; top: 160px; left: 40px; zoom: ${zoom};`;
				document.body.appendChild(popup);
				disposables.add({ dispose: () => popup.remove() });
				popup.appendChild(widget.domNode);
				widget.layout(24, 240);
				widget.focus();
				widget.acceptSelected();
				await settleLayout();
				const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
				const initial = panel.getBoundingClientRect();
				for (let i = 0; i < 3; i++) {
					widget.updateItems([item()], undefined, { preserveHover: true });
					await settleLayout();
				}
				const updated = panel.getBoundingClientRect();
				const bottom = popup.getBoundingClientRect().bottom;

				assert.deepStrictEqual({
					initialAbove: initial.bottom <= bottom + 1,
					updatedAbove: updated.bottom <= bottom + 1,
					withinViewport: updated.top >= -1,
					stableHeight: Math.abs(updated.height - initial.height) < 1,
					visible: updated.height > 0,
				}, { initialAbove: true, updatedAbove: true, withinViewport: true, stableHeight: true, visible: true });
			});
		}
	}

	test('keyboard activation on an opted-in submenu row focuses its filter without selecting it', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [toAction({ id: 'child', label: 'Child', run: () => { } })],
				openSubmenuOnClick: true,
				submenuOptions: { showFilter: true, focusFilterOnOpen: true },
			}],
			onSelect: item => selected.push(item.id),
			listOptions: { showFilter: false },
		});
		widget.focus();

		widget.acceptSelected();

		const row = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
			.find(candidate => candidate.querySelector<HTMLElement>('.title')?.textContent === 'remote')!;
		const filter = widget.domNode.querySelector<HTMLInputElement>('.action-list-submenu-panel .action-list-filter-input')!;
		assert.deepStrictEqual({
			selected,
			expanded: row.getAttribute('aria-expanded'),
			filterFocused: document.activeElement === filter,
		}, {
			selected: [],
			expanded: 'true',
			filterFocused: true,
		});
	});

	for (const activation of ['mousemove', 'mousedown'] as const) {
		test(`stops mapping mouse moves after ${activation} enables hover`, () => {
			const widget = createActionListWidget(disposables, {
				items: [action('first'), action('second')],
				listOptions: { showFilter: false },
			});
			const row = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
			const getAttribute = spy(row, 'getAttribute');
			disposables.add({ dispose: () => getAttribute.restore() });

			row.dispatchEvent(new MouseEvent(activation, { bubbles: true, movementX: 1 }));
			const mappedActivation = getAttribute.calledWith('data-index');
			getAttribute.resetHistory();
			row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementY: 1 }));
			assert.deepStrictEqual({
				mappedActivation,
				mappedSubsequentMovement: getAttribute.calledWith('data-index'),
			}, {
				mappedActivation: true,
				mappedSubsequentMovement: false,
			});
		});
	}

	test('initial pointer movement and clicks do not select disabled items', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [action('first'), { ...action('disabled'), disabled: true }],
			onSelect: item => selected.push(item.id),
			listOptions: { showFilter: false },
		});
		widget.focus();
		const row = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
		row.click();
		assert.deepStrictEqual(selected, []);
	});

	test('initial hover does not open a submenu until the pointer moves', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [action('first'), { ...action('second'), hover: { content: 'Details' } }],
			listOptions: { showFilter: false },
		});
		widget.focus();
		const row = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		await timeout(500);
		assert.strictEqual(panel.style.display, 'none');

		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementY: 1 }));
		await timeout(500);
		assert.notStrictEqual(panel.style.display, 'none');
	}));

	test('only a submenu button or the keyboard opens its submenu, which takes focus and stays open as the pointer moves until the button closes it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('details'), hover: { content: 'Details' } }, {
				...action('branch'),
				submenuActions: [toAction({ id: 'main', label: 'main', run: () => { } })],
				submenuOptions: { showFilter: true, focusFilterOnOpen: true },
				submenuButton: { icon: Codicon.edit, label: 'Change Base Branch' },
			}, action('plain')],
			listOptions: { showFilter: false },
		});
		widget.focus();
		const rows = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
		const button = rows[1].querySelector<HTMLElement>('.action-list-submenu-indicator')!;
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const snapshot = () => ({
			submenu: panel.style.display === 'none' ? null : panel.querySelector('.monaco-list-row .title')?.textContent ?? null,
			filterFocused: document.activeElement === panel.querySelector('.action-list-filter-input'),
		});
		const hover = async (target: HTMLElement) => {
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			await timeout(600);
		};

		const icon = { pen: button.classList.contains('codicon-edit'), chevron: button.classList.contains('codicon-chevron-right') };
		widget.focusNext();
		const focused = snapshot();
		await hover(rows[1]);
		const hoveredRow = snapshot();
		await hover(button);
		const hoveredButton = snapshot();
		button.click();
		const clicked = snapshot();
		await hover(rows[0]);
		await hover(rows[2]);
		panel.dispatchEvent(new MouseEvent('mouseleave'));
		await timeout(600);
		const hoveredOthers = snapshot();
		button.click();
		const clickedAgain = snapshot();
		widget.focusPrevious();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const arrowRight = snapshot();

		assert.deepStrictEqual({ icon, focused, hoveredRow, hoveredButton, clicked, hoveredOthers, clickedAgain, arrowRight }, {
			icon: { pen: true, chevron: false },
			focused: { submenu: null, filterFocused: false },
			hoveredRow: { submenu: null, filterFocused: false },
			hoveredButton: { submenu: null, filterFocused: false },
			clicked: { submenu: 'main', filterFocused: true },
			hoveredOthers: { submenu: 'main', filterFocused: true },
			clickedAgain: { submenu: null, filterFocused: false },
			arrowRight: { submenu: 'main', filterFocused: true },
		});
	}));

	test('ArrowLeft moves the caret in the filter of a submenu, and returns to the list once the caret is at its start', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('branch'),
				submenuActions: [toAction({ id: 'main', label: 'main', run: () => selected.push('main') })],
				submenuOptions: { showFilter: true, focusFilterOnOpen: true },
			}],
			listOptions: { showFilter: false },
			onSelect: item => selected.push(item.id),
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const filter = panel.querySelector<HTMLInputElement>('.action-list-filter-input')!;
		const isOpen = () => panel.style.display !== 'none';
		const press = (key: string) => filter.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

		filter.value = 'ma';
		filter.setSelectionRange(2, 2);
		press('ArrowLeft');
		const whileEditing = { open: isOpen(), selected: [...selected] };
		filter.setSelectionRange(0, 0);
		press('ArrowLeft');

		assert.deepStrictEqual({ whileEditing, atStart: { open: isOpen(), selected } }, {
			whileEditing: { open: true, selected: [] },
			atStart: { open: false, selected: [] },
		});
	});

	for (const { name, preserveHover, remove, expected } of [
		{ name: 'preserves pending hover through replacement', preserveHover: true, remove: false, expected: 'Updated details' },
		{ name: 'cancels pending hover when its entry is removed', preserveHover: true, remove: true, expected: '' },
		{ name: 'cancels pending hover when preservation is disabled', preserveHover: false, remove: false, expected: '' },
	]) {
		test(name, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const widget = createActionListWidget(disposables, {
				items: [{ ...action('entry'), hover: { content: 'Initial details' } }],
				listOptions: { showFilter: false },
			});
			widget.focus();
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			await timeout(100);
			widget.updateItems(remove ? [] : [{ ...action('entry'), hover: { content: 'Updated details' } }], undefined, { preserveHover });
			await timeout(399);
			const beforeDelay = panel.textContent;
			await timeout(1);
			assert.deepStrictEqual({ beforeDelay, afterDelay: panel.textContent }, { beforeDelay: '', afterDelay: expected });
		}));
	}

	for (const count of [1, 3, 30]) {
		test(`opening ${count} interactive previews stays quiet until intentional hover`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			let rendered = 0;
			const widget = createActionListWidget(disposables, {
				items: Array.from({ length: count }, (_, i) => ({
					...action(`item-${i}`),
					hover: {
						content: () => {
							rendered++;
							const content = document.createElement('div');
							content.textContent = `Details ${i}`;
							return content;
						},
						expandable: true,
						tabThroughPanel: true,
					},
				})),
				listOptions: { showFilter: false },
			});
			widget.focus();
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
			await timeout(1000);
			const initial = { item: widget.getFocusedElement()?.item?.id, hidden: panel.style.display === 'none', rendered };
			row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			await timeout(499);
			const beforeDelay = rendered;
			await timeout(1);
			assert.deepStrictEqual({ initial, beforeDelay, afterDelay: rendered, content: panel.textContent }, {
				initial: { item: 'item-0', hidden: true, rendered: 0 },
				beforeDelay: 0,
				afterDelay: 1,
				content: 'Details 0',
			});
		}));
	}

	for (const key of ['ArrowRight', 'Tab', 'ArrowDown']) {
		test(`${key} reveals an interactive preview after quiet initial focus`, () => {
			let controls: HTMLElement[] = [];
			const widget = createActionListWidget(disposables, {
				items: ['first', 'second'].map(id => ({
					...action(id),
					hover: {
						content: () => {
							const button = document.createElement('button');
							button.textContent = `Details ${id}`;
							controls = [button];
							return button;
						},
						expandable: true,
						tabThroughPanel: true,
						getTabbableElements: () => controls,
					},
				})),
				listOptions: { showFilter: false },
			});
			widget.focus();
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			const initiallyHidden = panel.style.display === 'none';
			if (key === 'ArrowDown') {
				widget.focusNext();
			} else {
				dispatchKeyDown(widget.domNode, { key });
			}
			assert.deepStrictEqual({
				initiallyHidden,
				visible: panel.style.display !== 'none',
				content: panel.textContent,
			}, { initiallyHidden: true, visible: true, content: `Details ${key === 'ArrowDown' ? 'second' : 'first'}` });
		});
	}

	test('unrelated keys and modified Tab do not render an initially quiet preview', () => {
		let renders = 0;
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('reference'),
				hover: { content: () => { renders++; return document.createElement('div'); }, tabThroughPanel: true },
			}],
			listOptions: { showFilter: false },
		});
		widget.focus();
		for (const event of [{ key: 'x' }, { key: 'Tab', ctrlKey: true }, { key: 'Tab', metaKey: true }, { key: 'Escape' }]) {
			dispatchKeyDown(widget.domNode, event);
		}
		assert.deepStrictEqual({
			renders,
			hidden: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!.style.display === 'none',
		}, { renders: 0, hidden: true });
	});

	function createPersistentPreview(side: 'left' | 'right' = 'right', pointerIntentOnly = false) {
		const selected: string[] = [];
		const contents = ['first', 'second', 'third'].map(label => {
			const content = document.createElement('div');
			content.textContent = `Details for ${label}`;
			content.style.cssText = 'width: 180px; height: 180px;';
			return content;
		});
		const widget = createActionListWidget(disposables, {
			items: [
				...contents.map((content, index) => ({
					...action(['first', 'second', 'third'][index]),
					hover: { content },
				})),
				action('plain'),
			],
			onSelect: item => selected.push(item.id),
			listOptions: {
				showFilter: false,
				persistentHover: !pointerIntentOnly,
				submenuPointerIntent: pointerIntentOnly,
				headerText: 'Cache hint',
			},
		});
		const popup = document.createElement('div');
		popup.className = 'action-widget';
		popup.style.cssText = `position: fixed; top: 120px; left: ${side === 'left' ? mainWindow.innerWidth - 320 : 40}px; width: 260px; padding: 8px;`;
		document.body.appendChild(popup);
		disposables.add({ dispose: () => popup.remove() });
		popup.appendChild(widget.domNode);
		widget.layout(120, 240);
		const rows = () => widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row');
		const hover = (index: number, clientX?: number) => {
			const row = rows()[index];
			const bounds = row.getBoundingClientRect();
			const point = { x: clientX ?? bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
			row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: point.x, clientY: point.y }));
			row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: point.x, clientY: point.y, movementX: 1 }));
			return point;
		};
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const isCenteredOnRow = (index: number) => {
			const rowBounds = rows()[index].getBoundingClientRect();
			const panelBounds = panel.getBoundingClientRect();
			return Math.abs(panelBounds.top + panelBounds.height / 2 - rowBounds.top - rowBounds.height / 2) < 1;
		};
		return { widget, popup, panel, contents, selected, rows, hover, isCenteredOnRow };
	}

	test('renders and activates a standalone toggle row', () => {
		let checked = false;
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('Sandboxing for terminal'),
				standaloneToggle: {
					label: 'Sandboxing for terminal',
					checked: false,
					onChange: value => { checked = value; },
				},
			}],
			listOptions: { showFilter: false },
		});

		widget.focus();
		widget.acceptSelected();

		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row');
		assert.deepStrictEqual({
			checked,
			standaloneClass: row?.classList.contains('has-standalone-toggle'),
			label: row?.querySelector('.title')?.textContent,
			toggleLabelCount: row?.querySelectorAll('.action-list-item-inline-toggle-label').length,
			switchChecked: row?.querySelector('.monaco-switch')?.classList.contains('checked'),
			title: row?.title,
		}, {
			checked: true,
			standaloneClass: true,
			label: 'Sandboxing for terminal',
			toggleLabelCount: 0,
			switchChecked: true,
			title: '',
		});
	});

	test('does not activate a disabled standalone toggle row', () => {
		let changeCount = 0;
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('Sandboxing for terminal'),
				standaloneToggle: {
					label: 'Sandboxing for terminal',
					title: 'Managed by your organization',
					checked: true,
					disabled: true,
					onChange: () => { changeCount++; },
				},
			}],
		});

		widget.focus();
		widget.acceptSelected();
		const toggle = widget.domNode.querySelector<HTMLElement>('.monaco-switch');

		assert.deepStrictEqual({
			changeCount,
			checked: toggle?.classList.contains('checked'),
			disabled: (toggle as HTMLButtonElement | null)?.disabled,
			title: toggle?.getAttribute('aria-label'),
		}, {
			changeCount: 0,
			checked: true,
			disabled: true,
			title: 'Managed by your organization',
		});
	});

	test('shows only the row hover for a standalone toggle row that has one', () => {
		const switchHovers = new Map<HTMLElement, string | undefined>();
		const previous = getBaseLayerHoverDelegate();
		setBaseLayerHoverDelegate({
			...previous,
			setupDelayedHover: (target, options, lifecycleOptions) => {
				if (target.classList.contains('monaco-switch')) {
					const content = (typeof options === 'function' ? options() : options).content;
					switchHovers.set(target, typeof content === 'string' ? content : undefined);
				}
				return previous.setupDelayedHover(target, options, lifecycleOptions);
			},
		});
		disposables.add(toDisposable(() => setBaseLayerHoverDelegate(previous)));

		const required = 'Sandboxing is required by your organization';
		const widget = createActionListWidget(disposables, {
			items: [
				{
					...action('Locked'),
					disabled: true,
					hover: { content: required },
					standaloneToggle: { label: 'Locked', title: required, checked: true, disabled: true, onChange: () => { } },
				},
				{
					...action('Unlocked'),
					standaloneToggle: { label: 'Unlocked', title: 'Run commands in a sandbox', checked: false, onChange: () => { } },
				},
				{
					...action('Default'),
					hover: { content: 'Copilot asks before running tools' },
					inlineToggle: { label: 'Sandboxing for terminal', title: 'Managed by your organization', checked: true, disabled: true, onChange: () => { } },
				},
			],
			listOptions: { showFilter: false },
		});

		assert.deepStrictEqual([...widget.domNode.querySelectorAll<HTMLElement>('.monaco-switch')].map(toggle => ({
			ariaLabel: toggle.getAttribute('aria-label'),
			switchHover: switchHovers.get(toggle),
		})), [
			{ ariaLabel: required, switchHover: undefined },
			{ ariaLabel: 'Run commands in a sandbox', switchHover: 'Run commands in a sandbox' },
			{ ariaLabel: 'Managed by your organization', switchHover: 'Managed by your organization' },
		]);
	});

	test('renders an optional information icon after the standalone toggle label', () => {
		const label = 'Sandboxing in Dev Container';
		const title = 'This relaxes the outer container isolation.';
		const widget = createActionListWidget(disposables, {
			items: [{
				...action(label),
				hover: { content: title },
				standaloneToggle: { label, title, checked: true, showInfoIcon: true, onChange: () => { } },
			}],
			listOptions: { showFilter: false },
		});
		const labelElement = widget.domNode.querySelector('.title');
		const icon = labelElement?.querySelector('.codicon-info');
		assert.ok(icon);
		assert.deepStrictEqual({
			label: labelElement?.firstChild?.textContent,
			iconAfterLabel: labelElement?.lastChild === icon,
			hiddenFromScreenReaders: icon.getAttribute('aria-hidden'),
			switchDescription: widget.domNode.querySelector('.monaco-switch')?.getAttribute('aria-label'),
		}, { label, iconAfterLabel: true, hiddenFromScreenReaders: 'true', switchDescription: title });

		widget.updateItems([{
			...action('Sandboxing for terminal'),
			standaloneToggle: { label: 'Sandboxing for terminal', checked: true, onChange: () => { } },
		}]);
		assert.strictEqual(widget.domNode.querySelector('.action-list-item-toggle-info'), null);
	});

	for (const fontSize of [13, 16, 18]) {
		test(`centers the toggle information icon beside its label at ${fontSize}px`, () => {
			const label = 'Sandboxing in Dev Container';
			const widget = createActionListWidget(disposables, {
				items: [{
					...action(label),
					standaloneToggle: { label, checked: true, showInfoIcon: true, onChange: () => { } },
				}],
				listOptions: { showFilter: false },
			});
			widget.domNode.classList.add('action-widget');
			widget.domNode.style.setProperty('--vscode-fontSize-body1', `${fontSize}px`);
			widget.domNode.style.font = `${fontSize}px/20px "Segoe UI", sans-serif`;
			widget.layout(400, 200);
			const labelElement = widget.domNode.querySelector('.title');
			const icon = labelElement?.querySelector('.codicon-info');
			assert.ok(labelElement?.firstChild);
			assert.ok(icon);
			const textRange = document.createRange();
			textRange.selectNodeContents(labelElement.firstChild);
			const textBounds = textRange.getBoundingClientRect();
			const iconBounds = icon.getBoundingClientRect();
			const offset = iconBounds.top + iconBounds.height / 2 - textBounds.top - textBounds.height / 2;
			assert.ok(Math.abs(offset) <= 1, `Information icon is vertically offset by ${offset}px at ${fontSize}px`);
		});
	}

	test('nested action groups expose a keyboard-accessible submenu and select the parent item', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [new SubmenuAction('hosts', '', [
					new SubmenuAction('workspace', 'Workspace', [
						toAction({ id: 'container', label: 'Use Dev Container', run: () => selected.push('container') }),
					]),
				])],
			}],
			onSelect: item => selected.push(item.id),
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const submenu = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel > .actionList')!;
		const workspaceRow = submenu.querySelector<HTMLElement>('.monaco-list-row.action')!;
		assert.ok(workspaceRow.querySelector('.action-list-submenu-indicator.has-submenu'));
		submenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const nested = submenu.querySelector<HTMLElement>('.action-list-submenu-panel > .actionList');
		assert.ok(nested);
		const submenuAnimated = submenu.parentElement?.classList.contains('action-widget-animated');
		const nestedAnimated = nested.parentElement?.classList.contains('action-widget-animated');
		nested.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		assert.deepStrictEqual({
			selected,
			submenuAnimated,
			nestedAnimated,
		}, {
			selected: ['container', 'remote'],
			submenuAnimated: true,
			nestedAnimated: true,
		});
	});

	test('disabled submenu actions render disabled and cannot be selected', () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('parent'),
				submenuActions: [
					new SubmenuAction('group', 'Group', [toAction({ id: 'grouped', label: 'Grouped', enabled: false, run: () => selected.push('grouped') })]),
					toAction({ id: 'ungrouped', label: 'Ungrouped', enabled: false, run: () => selected.push('ungrouped') }),
				],
			}],
			listOptions: { showFilter: false },
			onSelect: item => selected.push(item.id),
		});

		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const rows = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.action-list-submenu-panel .monaco-list-row.action'));
		for (const row of rows) {
			row.click();
		}

		assert.deepStrictEqual({
			rows: rows.map(row => ({ label: row.querySelector('.title')?.textContent, ariaDisabled: row.getAttribute('aria-disabled') })),
			selected,
		}, {
			rows: [{ label: 'Grouped', ariaDisabled: 'true' }, { label: 'Ungrouped', ariaDisabled: 'true' }],
			selected: [],
		});
	});

	test('a submenu shows at most the visible items its options allow, and scrolls to the others', () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('parent'),
				submenuActions: Array.from({ length: 20 }, (_, i) => toAction({ id: `child${i}`, label: `Child ${i}`, run: () => { } })),
				submenuOptions: { maxVisibleItems: 5 },
			}],
			listOptions: { showFilter: false },
		});

		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const submenu = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel > .actionList')!;
		const rowHeight = parseFloat(submenu.querySelector<HTMLElement>('.monaco-list-row')!.style.height);

		assert.deepStrictEqual({ visibleRows: parseFloat(submenu.style.height) / rowHeight }, { visibleRows: 5 });
	});

	test('a submenu can align its top with the popup that holds its row', () => {
		const panelOffset = (alignToParentTop: boolean) => {
			const widget = createActionListWidget(disposables, {
				items: [action('first'), action('second'), {
					...action('branch'),
					hover: alignToParentTop ? { alignToParentTop } : undefined,
					submenuActions: Array.from({ length: 8 }, (_, i) => toAction({ id: `branch${i}`, label: `Branch ${i}`, run: () => { } })),
				}],
				listOptions: { showFilter: false },
			});
			const popup = document.createElement('div');
			popup.className = 'action-widget';
			popup.style.paddingTop = '20px';
			document.body.appendChild(popup);
			disposables.add({ dispose: () => popup.remove() });
			popup.appendChild(widget.domNode);
			widget.focus();
			widget.focusNext();
			widget.focusNext();
			widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			return Math.round(panel.getBoundingClientRect().top - popup.getBoundingClientRect().top);
		};

		const aligned = panelOffset(true);
		const centeredOnRow = panelOffset(false);

		assert.deepStrictEqual({ aligned, centeredOnRowAligned: centeredOnRow === 0 }, { aligned: 0, centeredOnRowAligned: false });
	});

	test('a submenu button keeps no room for itself in the other rows, unlike a chevron', () => {
		const otherRowIndicator = (submenuButton: boolean) => {
			const widget = createActionListWidget(disposables, {
				items: [{
					...action('branch'),
					submenuActions: [toAction({ id: 'main', label: 'main', run: () => { } })],
					submenuButton: submenuButton ? { icon: Codicon.edit, label: 'Change Base Branch' } : undefined,
				}, action('plain')],
				listOptions: { showFilter: false },
			});
			const indicator = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1].querySelector<HTMLElement>('.action-list-submenu-indicator')!;
			return indicator.style.display === 'none' ? 'none' : indicator.style.visibility === 'hidden' ? 'reserved' : 'shown';
		};

		assert.deepStrictEqual({ chevron: otherRowIndicator(false), button: otherRowIndicator(true) }, { chevron: 'reserved', button: 'none' });
	});

	test('Escape from a submenu hides the action list', () => {
		let hideCount = 0;
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('parent'),
				submenuActions: [toAction({ id: 'child', label: 'Child', run: () => { } })],
			}],
			onHide: () => hideCount++,
		});

		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const submenu = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel > .actionList');
		assert.ok(submenu);
		submenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

		assert.strictEqual(hideCount, 1);
	});

	test('hovering back to the parent keeps focus in the menu when a submenu was focused', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const states = [];
		for (const hover of [undefined, { content: 'Mode details' }]) {
			const widget = createActionListWidget(disposables, {
				items: [{ ...action('mode'), hover }, {
					...action('permissions'),
					label: 'Permissions',
					submenuActions: [toAction({ id: 'manual', label: 'Manual', run: () => { } })],
				}],
				listOptions: { showFilter: false },
			});
			const parentList = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
			const modeRow = parentList.querySelector<HTMLElement>('.monaco-list-row')!;
			widget.focus();
			widget.focusNext();
			parentList.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			const initiallyFocusedSubmenu = panel.contains(document.activeElement);

			modeRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			modeRow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			await timeout(600);

			states.push({
				initiallyFocusedSubmenu,
				parentFocused: document.activeElement === parentList,
				highlightedRow: widget.getFocusedElement()?.item?.id,
				panel: panel.textContent,
			});
		}
		assert.deepStrictEqual(states, [
			{ initiallyFocusedSubmenu: true, parentFocused: true, highlightedRow: 'mode', panel: '' },
			{ initiallyFocusedSubmenu: true, parentFocused: true, highlightedRow: 'mode', panel: 'Mode details' },
		]);
	}));

	test('replacing a focused submenu moves focus before disposing its contents', () => {
		const widget = createActionListWidget(disposables, {
			items: ['permissions', 'configuration'].map(id => ({
				...action(id),
				submenuActions: [toAction({ id, label: id, run: () => { } })],
			})),
			listOptions: { showFilter: false },
		});
		const parentList = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
		widget.focus();
		parentList.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const secondRow = parentList.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
		secondRow.querySelector<HTMLElement>('.action-list-submenu-indicator')!.click();

		assert.deepStrictEqual({
			parentFocused: document.activeElement === parentList,
			content: widget.domNode.querySelector('.action-list-submenu-panel .title')?.textContent,
		}, { parentFocused: true, content: 'configuration' });
	});

	test('runs dynamic filter updates immediately', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const filters: string[] = [];
		const widget = createActionListWidget(disposables, {
			onFilter: async filter => {
				filters.push(filter);
				return [action(`server-${filter === 'ma' ? 'ranked' : filter}-result`)];
			},
		});

		typeFilter(widget, 'm');
		typeFilter(widget, 'ma');
		assert.deepStrictEqual(filters, ['m', 'ma']);
		await timeout(0);
		assert.ok(widget.domNode.textContent?.includes('server-ranked-result'));
	}));

	test('matches nonvisual filter text without rendering it', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('shared'), filterText: 'owner-one/shared' },
				{ ...action('shared'), filterText: 'owner-two/shared' },
			],
		});

		typeFilter(widget, 'owner-one/shared');

		assert.deepStrictEqual({
			rows: getVisibleRowText(widget),
			nonvisualTextRendered: widget.domNode.textContent?.includes('owner-one/shared'),
		}, {
			rows: ['shared'],
			nonvisualTextRendered: false,
		});
	});

	test('ignores stale dynamic filter results', async () => {
		const firstResult = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const secondResult = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const filters: string[] = [];
		const widget = createActionListWidget(disposables, {
			onFilter: filter => {
				filters.push(filter);
				return filter === 'm' ? firstResult.p : secondResult.p;
			},
		});

		typeFilter(widget, 'm');
		typeFilter(widget, 'ma');
		assert.deepStrictEqual(filters, ['m', 'ma']);

		firstResult.complete([action('ma-stale-result')]);
		await timeout(0);
		assert.ok(!widget.domNode.textContent?.includes('ma-stale-result'));

		secondResult.complete([action('ma-fresh-result')]);
		await timeout(0);
		assert.ok(widget.domNode.textContent?.includes('ma-fresh-result'));
	});

	test('does not filter while an IME composition is in progress', () => {
		const filters: string[] = [];
		const widget = createActionListWidget(disposables, {
			onFilter: async filter => {
				filters.push(filter);
				return [action(`result-${filter}`)];
			},
		});

		assert.ok(widget.filterInput);
		widget.filterInput.dispatchEvent(new Event('compositionstart'));
		typeFilter(widget, 'd');
		typeFilter(widget, 'deepseek');
		widget.filterInput.value = 'DeepSeek';
		widget.filterInput.dispatchEvent(new Event('compositionend'));
		// Chromium fires a trailing `input` for the committed text, which must not re-filter.
		typeFilter(widget, 'DeepSeek');

		assert.deepStrictEqual(filters, ['DeepSeek']);
	});

	test('cancels an in-flight dynamic filter when a composition starts', async () => {
		const pending = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const widget = createActionListWidget(disposables, {
			onFilter: () => pending.p,
		});

		typeFilter(widget, 'd');
		assert.ok(widget.filterInput);
		widget.filterInput.dispatchEvent(new Event('compositionstart'));

		// Resolving now must not splice/re-layout the list underneath the IME candidate window.
		pending.complete([action('stale-result')]);
		await timeout(0);
		assert.ok(!widget.domNode.textContent?.includes('stale-result'));
	});

	suite('combobox filtering', () => {
		test('initializes the query and exposes the active result to assistive technology', () => {
			const widget = createActionListWidget(disposables, {
				items: [action('alpha'), action('beta'), action('alpine')],
				listOptions: {
					initialFilterValue: 'al',
					filterPlaceholder: 'Search models',
					filterAsCombobox: true,
					focusFilterOnOpen: true,
				},
			});
			widget.focus();
			const input = widget.filterInput;
			assert.ok(input);
			const activeResult = document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
			const controlledList = document.getElementById(input.getAttribute('aria-controls') ?? '');

			assert.deepStrictEqual({
				value: input.value,
				rows: getVisibleRowText(widget),
				inputFocused: document.activeElement === input,
				role: input.getAttribute('role'),
				label: input.getAttribute('aria-label'),
				autocomplete: input.getAttribute('aria-autocomplete'),
				expanded: input.getAttribute('aria-expanded'),
				listRole: controlledList?.getAttribute('role'),
				activeResult: activeResult?.textContent,
			}, {
				value: 'al',
				rows: ['alpha', 'alpine'],
				inputFocused: true,
				role: 'combobox',
				label: 'Search models',
				autocomplete: 'list',
				expanded: 'true',
				listRole: 'listbox',
				activeResult: 'alpha',
			});
		});

		test('arrow navigation skips disabled rows and separators without leaving the input', () => {
			const widget = createActionListWidget(disposables, {
				items: [action('alpha'), separator('Models'), { ...action('beta'), disabled: true }, action('gamma')],
				listOptions: { filterAsCombobox: true, focusFilterOnOpen: true, initialFilterValue: 'a' },
			});
			widget.focus();
			const input = widget.filterInput;
			assert.ok(input);
			input.setSelectionRange(0, 1);

			const states = [
				{ key: 'ArrowDown', keyCode: 40 },
				{ key: 'ArrowUp', keyCode: 38 },
				{ key: 'ArrowUp', keyCode: 38 },
				{ key: 'ArrowDown', keyCode: 40 },
			].map(key => {
				const event = dispatchKeyDown(input, key);
				const activeResult = document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
				return {
					result: widget.getFocusedElement()?.label,
					inputFocused: document.activeElement === input,
					selection: [input.selectionStart, input.selectionEnd],
					activeResult: activeResult?.textContent,
					defaultPrevented: event.defaultPrevented,
				};
			});

			assert.deepStrictEqual(states, ['gamma', 'alpha', 'gamma', 'alpha'].map(result => ({
				result,
				inputFocused: true,
				selection: [0, 1],
				activeResult: result,
				defaultPrevented: true,
			})));
		});

		test('typing can refine the query after navigation and Enter accepts the new result', () => {
			const selected: string[] = [];
			const widget = createActionListWidget(disposables, {
				items: [action('first'), action('second'), action('third')],
				listOptions: { filterAsCombobox: true, focusFilterOnOpen: true },
				onSelect: item => selected.push(item.id),
			});
			widget.focus();
			const input = widget.filterInput;
			assert.ok(input);
			dispatchKeyDown(input, { key: 'ArrowDown', keyCode: 40 });
			typeFilter(widget, 'thi');
			dispatchKeyDown(input, { key: 'Enter', keyCode: 13 });

			assert.deepStrictEqual({
				value: input.value,
				inputFocused: document.activeElement === input,
				rows: getVisibleRowText(widget),
				selected,
			}, { value: 'thi', inputFocused: true, rows: ['third'], selected: ['third'] });
		});

		test('empty and disabled results cannot accept a stale selection', () => {
			const selected: string[] = [];
			const widget = createActionListWidget(disposables, {
				items: [action('first'), { ...action('disabled'), disabled: true }],
				listOptions: { filterAsCombobox: true, focusFilterOnOpen: true },
				onSelect: item => selected.push(item.id),
			});
			widget.focus();
			const input = widget.filterInput;
			assert.ok(input);
			const states = ['missing', 'disabled'].map(query => {
				typeFilter(widget, query);
				dispatchKeyDown(input, { key: 'ArrowDown', keyCode: 40 });
				dispatchKeyDown(input, { key: 'ArrowUp', keyCode: 38 });
				dispatchKeyDown(input, { key: 'Enter', keyCode: 13 });
				return {
					inputFocused: document.activeElement === input,
					activeResult: input.getAttribute('aria-activedescendant'),
					focused: widget.getFocusedElement(),
					selected: [...selected],
				};
			});

			assert.deepStrictEqual(states, ['missing', 'disabled'].map(() => ({
				inputFocused: true, activeResult: null, focused: undefined, selected: [],
			})));
		});

		test('unrelated shortcuts still reach the workbench keybinding handler', () => {
			const widget = createActionListWidget(disposables, {
				listOptions: { filterAsCombobox: true, focusFilterOnOpen: true },
			});
			widget.focus();
			const input = widget.filterInput;
			const filterContainer = widget.filterContainer;
			assert.ok(input && filterContainer);
			const received: string[] = [];
			disposables.add(addDisposableListener(filterContainer, 'keydown', (event: KeyboardEvent) => received.push(event.key)));
			const events = [
				{ key: 'P', keyCode: 80, ctrlKey: true, shiftKey: true },
				{ key: 'P', keyCode: 80, metaKey: true, shiftKey: true },
				{ key: 'Enter', keyCode: 13, ctrlKey: true },
			].map(init => dispatchKeyDown(input, init));

			assert.deepStrictEqual({
				received,
				prevented: events.filter(event => event.defaultPrevented).map(event => event.key),
			}, { received: ['P', 'P', 'Enter'], prevented: [] });
		});

		for (const filterAsCombobox of [undefined, true]) {
			test(`retaining filter focus is opt-in: ${filterAsCombobox}`, () => {
				const widget = createActionListWidget(disposables, {
					items: [action('first'), action('second')],
					listOptions: { filterAsCombobox, focusFilterOnOpen: true },
				});
				widget.focus();
				widget.focusNext();

				assert.deepStrictEqual({
					focused: widget.getFocusedElement()?.label,
					inputFocused: document.activeElement === widget.filterInput,
					role: widget.filterInput?.getAttribute('role'),
				}, {
					focused: 'second',
					inputFocused: !!filterAsCombobox,
					role: filterAsCombobox ? 'combobox' : null,
				});
			});
		}
	});

	test('typing requests a filter instead of performing list type navigation when opted in', () => {
		const typed: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [action('alpha'), action('beta')],
			listOptions: { showFilter: false, onType: text => typed.push(text) },
		});
		widget.focus();
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list');
		assert.ok(list);
		const event = dispatchKeyDown(list, { key: 'b', keyCode: 66 });

		assert.deepStrictEqual({
			typed,
			focused: widget.getFocusedElement()?.label,
			defaultPrevented: event.defaultPrevented,
		}, { typed: ['b'], focused: 'alpha', defaultPrevented: true });
	});

	test('type-to-filter leaves shortcuts, composition, and embedded controls alone', () => {
		const typed: string[] = [];
		const widget = createActionListWidget(disposables, {
			listOptions: { showFilter: false, onType: text => typed.push(text) },
		});
		widget.focus();
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list');
		assert.ok(list);
		const events = [
			{ key: ' ', keyCode: 32 },
			{ key: 'b', keyCode: 66, ctrlKey: true },
			{ key: 'b', keyCode: 66, metaKey: true },
			{ key: 'b', keyCode: 66, altKey: true },
			{ key: 'b', keyCode: 66, isComposing: true },
		].map(init => dispatchKeyDown(list, init));

		for (const tag of ['input', 'textarea', 'button', 'a']) {
			const control = document.createElement(tag);
			widget.domNode.appendChild(control);
			events.push(dispatchKeyDown(control, { key: 'b', keyCode: 66 }));
		}
		const editable = document.createElement('div');
		editable.contentEditable = 'true';
		widget.domNode.appendChild(editable);
		const text = editable.appendChild(document.createElement('span'));
		events.push(dispatchKeyDown(text, { key: 'b', keyCode: 66 }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel');
		assert.ok(panel);
		events.push(dispatchKeyDown(panel, { key: 'b', keyCode: 66 }));

		assert.deepStrictEqual({
			typed,
			prevented: events.filter(event => event.defaultPrevented).map(event => event.key),
		}, { typed: [], prevented: [] });
	});

	test('restarts a cancelled dynamic filter when IME composition leaves the query unchanged', async () => {
		const first = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const second = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const filters: string[] = [];
		const tokens: CancellationToken[] = [];
		const widget = createActionListWidget(disposables, {
			onFilter: (filter, token) => {
				filters.push(filter);
				tokens.push(token);
				return filters.length === 1 ? first.p : second.p;
			},
		});

		typeFilter(widget, 'release');
		widget.filterInput!.dispatchEvent(new Event('compositionstart'));
		typeFilter(widget, 'releases');
		widget.filterInput!.value = 'release';
		widget.filterInput!.dispatchEvent(new Event('compositionend'));
		typeFilter(widget, 'release');
		await first.complete([action('release-stale-result')]);
		await second.complete([action('release-fresh-result')]);
		await timeout(0);

		assert.deepStrictEqual({
			filters,
			cancelled: tokens.map(token => token.isCancellationRequested),
			staleVisible: widget.domNode.textContent?.includes('release-stale-result'),
			freshVisible: widget.domNode.textContent?.includes('release-fresh-result'),
		}, {
			filters: ['release', 'release'],
			cancelled: [true, false],
			staleVisible: false,
			freshVisible: true,
		});
	});

	for (const outcome of ['completed', 'failed'] as const) {
		test(`does not retry a ${outcome} dynamic filter when IME composition leaves the query unchanged`, async () => {
			const result = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
			const filters: string[] = [];
			const tokens: CancellationToken[] = [];
			const widget = createActionListWidget(disposables, {
				onFilter: (filter, token) => {
					filters.push(filter);
					tokens.push(token);
					return result.p;
				},
			});
			typeFilter(widget, 'release');
			if (outcome === 'completed') {
				await result.complete([action('release-result')]);
			} else {
				await result.error(new Error('Search failed'));
			}
			await timeout(0);
			const rows = getVisibleRowText(widget);
			widget.filterInput!.dispatchEvent(new Event('compositionstart'));
			typeFilter(widget, 'releases');
			widget.filterInput!.value = 'release';
			widget.filterInput!.dispatchEvent(new Event('compositionend'));
			typeFilter(widget, 'release');
			await timeout(0);

			assert.deepStrictEqual({
				filters,
				cancelled: tokens.map(token => token.isCancellationRequested),
				rows: getVisibleRowText(widget),
			}, { filters: ['release'], cancelled: [false], rows });
		});
	}

	test('settling a superseded dynamic filter preserves IME retry for the pending request', async () => {
		const first = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const second = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const retry = new DeferredPromise<readonly IActionListItem<ITestActionItem>[]>();
		const filters: string[] = [];
		const widget = createActionListWidget(disposables, {
			onFilter: filter => {
				filters.push(filter);
				return filters.length === 1 ? first.p : filters.length === 2 ? second.p : retry.p;
			},
		});
		typeFilter(widget, 'old');
		typeFilter(widget, 'release');
		await first.complete([action('old-result')]);
		await timeout(0);
		widget.filterInput!.dispatchEvent(new Event('compositionstart'));
		widget.filterInput!.dispatchEvent(new Event('compositionend'));
		typeFilter(widget, 'release');
		await second.complete([action('release-stale-result')]);
		await retry.complete([action('release-fresh-result')]);
		await timeout(0);

		assert.deepStrictEqual({
			filters,
			staleVisible: widget.domNode.textContent?.includes('release-stale-result'),
			freshVisible: widget.domNode.textContent?.includes('release-fresh-result'),
		}, { filters: ['old', 'release', 'release'], staleVisible: false, freshVisible: true });
	});

	test('batches row width writes before reading layout', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				action('first'),
				{ ...action('second'), toolbarActions: [toAction({ id: 'toolbar', label: 'Toolbar', run: () => { } })] },
				action('third'),
			],
		});
		const rows = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row'));
		const allRowsAutoAtRead: boolean[] = [];
		const measuredWidths = [120, 240, 180];
		for (let i = 0; i < rows.length; i++) {
			rows[i].getBoundingClientRect = () => {
				allRowsAutoAtRead.push(rows.every(row => row.style.width === 'auto'));
				return new mainWindow.DOMRect(0, 0, measuredWidths[i], 24);
			};
		}

		const width = widget.computeMaxWidth(0);

		assert.deepStrictEqual({
			width,
			allRowsAutoAtRead,
			restoredWidths: rows.map(row => row.style.width),
		}, {
			width: 278,
			allRowsAutoAtRead: [true, true, true],
			restoredWidths: ['', '', ''],
		});
	});

	test('does not double count a detail row toolbar when computing max width', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('detail'), detail: 'Description', toolbarActions: [toAction({ id: 'toolbar', label: 'Toolbar', run: () => { } })] },
			],
		});
		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;
		row.getBoundingClientRect = () => new mainWindow.DOMRect(0, 0, 240, 48);

		const width = widget.computeMaxWidth(0);

		assert.deepStrictEqual({
			width,
			restoredWidth: row.style.width,
		}, {
			width: 240,
			restoredWidth: '',
		});
	});

	test('keeps detail row geometry stable when its toolbar becomes visible', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('plain'), toolbarActions: [toAction({ id: 'toolbar', label: 'Toolbar', run: () => { } })] },
				{ ...action('detail'), detail: 'Description', toolbarActions: [toAction({ id: 'toolbar', label: 'Toolbar', run: () => { } })] },
				...Array.from({ length: 20 }, (_, index) => action(`filler-${index}`)),
			],
		});
		const wrapper = document.createElement('div');
		wrapper.classList.add('action-widget');
		widget.domNode.parentElement?.insertBefore(wrapper, widget.domNode);
		wrapper.appendChild(widget.domNode);
		disposables.add({ dispose: () => wrapper.remove() });

		const rows = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row'));
		const plainRow = rows[0];
		const plainToolbar = plainRow.querySelector<HTMLElement>('.action-list-item-toolbar')!;
		const detailRow = rows[1];
		const detail = detailRow.querySelector<HTMLElement>('.detail')!;
		const toolbar = detailRow.querySelector<HTMLElement>('.action-list-item-toolbar')!;
		const verticalScrollbar = widget.domNode.querySelector<HTMLElement>('.scrollbar.vertical')!;
		const initial = {
			rowHeight: detailRow.getBoundingClientRect().height,
			detailTop: detail.getBoundingClientRect().top,
			toolbarDisplay: mainWindow.getComputedStyle(toolbar).display,
			toolbarVisibility: mainWindow.getComputedStyle(toolbar).visibility,
			toolbarMarginRight: mainWindow.getComputedStyle(toolbar).marginRight,
		};
		detailRow.classList.add('focused');
		plainRow.classList.add('focused');
		const focused = {
			rowHeight: detailRow.getBoundingClientRect().height,
			detailTop: detail.getBoundingClientRect().top,
			toolbarDisplay: mainWindow.getComputedStyle(toolbar).display,
			toolbarVisibility: mainWindow.getComputedStyle(toolbar).visibility,
			toolbarMarginRight: mainWindow.getComputedStyle(toolbar).marginRight,
			clearsScrollbar: detailRow.getBoundingClientRect().right - toolbar.getBoundingClientRect().right >= verticalScrollbar.getBoundingClientRect().width,
			alignsWithPlainRowToolbar: detailRow.getBoundingClientRect().right - toolbar.getBoundingClientRect().right === plainRow.getBoundingClientRect().right - plainToolbar.getBoundingClientRect().right,
		};

		assert.deepStrictEqual({
			rows: rows.slice(0, 2).map(row => ({
				hasDetail: row.classList.contains('has-detail'),
				hasToolbar: row.classList.contains('has-toolbar'),
			})),
			initial,
			focused,
		}, {
			rows: [
				{ hasDetail: false, hasToolbar: true },
				{ hasDetail: true, hasToolbar: true },
			],
			initial: {
				rowHeight: 48,
				detailTop: initial.detailTop,
				toolbarDisplay: 'flex',
				toolbarVisibility: 'hidden',
				toolbarMarginRight: '6px',
			},
			focused: {
				rowHeight: 48,
				detailTop: initial.detailTop,
				toolbarDisplay: 'flex',
				toolbarVisibility: 'visible',
				toolbarMarginRight: '6px',
				clearsScrollbar: true,
				alignsWithPlainRowToolbar: true,
			},
		});
	});

	test('detail links open from pointer and keyboard without selecting their item', () => {
		const links: string[] = [];
		const selections: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [action('first'), { ...action('documented'), detail: 'Description', detailLink: { label: 'Learn more', uri: URI.parse('https://example.com/docs') } }],
			onSelect: item => selections.push(item.id),
			listOptions: { showFilter: false, linkHandler: uri => links.push(uri.toString(true)) },
		});
		widget.focus();
		widget.focusNext();
		const link = widget.domNode.querySelector<HTMLElement>('.detail .monaco-link')!;
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;

		dispatchKeyDown(list, { key: 'Tab' });
		const tabFocusedLink = document.activeElement === link;
		dispatchKeyDown(link, { key: 'Enter', keyCode: 13 });
		link.click();
		dispatchKeyDown(link, { key: 'Tab', shiftKey: true });

		assert.deepStrictEqual({ tabFocusedLink, shiftTabFocusedList: document.activeElement === list, links, selections }, {
			tabFocusedLink: true,
			shiftTabFocusedList: true,
			links: ['https://example.com/docs', 'https://example.com/docs'],
			selections: [],
		});
	});

	test('keeps titled separator above first filtered match', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				separator('Provider A'),
				action('alpha'),
				separator('Provider B'),
				action('beta'),
			],
		});

		typeFilter(widget, 'alpha');

		assert.deepStrictEqual(getVisibleRowText(widget), ['Provider A', 'alpha']);
	});

	test('keeps only titled separators for sections with filtered matches', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				separator('Provider A'),
				action('alpha'),
				separator('Provider B'),
				action('beta'),
				separator('Provider C'),
				action('gamma'),
			],
		});

		typeFilter(widget, 'beta');

		assert.deepStrictEqual(getVisibleRowText(widget), ['Provider B', 'beta']);
	});

	test('excludes separators from accessible list positions after filtering', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				action('selected'),
				separator(),
				action('alpha'),
				action('beta'),
			],
		});
		const getAriaPositions = () => Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row[role="option"]')).map(row => ({
			label: row.getAttribute('aria-label'),
			setSize: row.getAttribute('aria-setsize'),
			posInSet: row.getAttribute('aria-posinset'),
		}));

		const initial = getAriaPositions();
		typeFilter(widget, 'a');
		const filtered = getAriaPositions();

		assert.deepStrictEqual({ initial, filtered }, {
			initial: [
				{ label: 'selected', setSize: '3', posInSet: '1' },
				{ label: 'alpha', setSize: '3', posInSet: '2' },
				{ label: 'beta', setSize: '3', posInSet: '3' },
			],
			filtered: [
				{ label: 'alpha', setSize: '2', posInSet: '1' },
				{ label: 'beta', setSize: '2', posInSet: '2' },
			],
		});
	});

	test('leaves room for action widget chrome when clamping dynamic height', () => withWindowInnerHeight(300, () => {
		const list = createActionList(disposables, Array.from({ length: 50 }, (_, i) => action(`item-${i}`)));

		list.layout(200);

		const filterHeight = 36;
		const widget = list.domNode.parentElement!;
		const style = mainWindow.getComputedStyle(widget);
		const toPixels = (value: string): number => Number.parseFloat(value) || 0;
		const actionWidgetVerticalChromeHeight = toPixels(style.paddingTop) + toPixels(style.paddingBottom) + toPixels(style.borderTopWidth) + toPixels(style.borderBottomWidth);
		const availableSpaceAboveAnchor = 150;
		const listHeight = parseFloat(list.domNode.style.height);
		assert.ok(listHeight + filterHeight + actionWidgetVerticalChromeHeight <= availableSpaceAboveAnchor);
	}));

	test('forced above anchor position can clamp dynamic height without the default minimum floor', () => withWindowInnerHeight(300, () => {
		const list = createActionList(disposables, Array.from({ length: 50 }, (_, i) => action(`item-${i}`)), {
			listOptions: { anchorPosition: AnchorPosition.ABOVE },
			anchor: { x: 10, y: 20, width: 20, height: 20 },
		});

		list.layout(200);

		assert.deepStrictEqual(
			{ anchorPosition: list.anchorPosition, listHeight: parseFloat(list.domNode.style.height) },
			{ anchorPosition: AnchorPosition.ABOVE, listHeight: 0 },
		);
	}));

	for (const { preferred, top, expected } of [
		{ preferred: AnchorPosition.ABOVE, top: 250, expected: AnchorPosition.ABOVE },
		{ preferred: AnchorPosition.BELOW, top: 250, expected: AnchorPosition.BELOW },
		{ preferred: AnchorPosition.ABOVE, top: 118, expected: AnchorPosition.ABOVE },
		{ preferred: AnchorPosition.BELOW, top: 432, expected: AnchorPosition.BELOW },
		{ preferred: AnchorPosition.ABOVE, top: 110, expected: AnchorPosition.BELOW },
		{ preferred: AnchorPosition.BELOW, top: 460, expected: AnchorPosition.ABOVE },
	]) {
		test(`preferred anchor ${preferred} at ${top} resolves to ${expected} and stays stable after filtering`, () => withWindowInnerHeight(600, () => {
			const list = createActionList(disposables, [action('first'), action('second'), action('third')], {
				listOptions: { preferredAnchorPosition: preferred },
				anchor: { x: 10, y: top, width: 20, height: 20 },
			});
			list.layout(200);
			const initial = { position: list.anchorPosition, height: list.domNode.clientHeight };
			list.filterInput!.value = 'first';
			list.filterInput!.dispatchEvent(new Event('input'));
			assert.deepStrictEqual({ initial, position: list.anchorPosition, filteredHeight: list.domNode.clientHeight }, {
				initial: { position: expected, height: 72 },
				position: expected,
				filteredHeight: 24,
			});
		}));
	}

	test('preferred placement sizes against the capped height and fixed placement takes precedence', () => withWindowInnerHeight(600, () => {
		const positions = [undefined, AnchorPosition.ABOVE].map(anchorPosition => {
			const list = createActionList(disposables, Array.from({ length: 50 }, (_, i) => action(`item-${i}`)), {
				listOptions: { preferredAnchorPosition: AnchorPosition.BELOW, anchorPosition },
				anchor: { x: 10, y: 150, width: 20, height: 20 },
			});
			list.layout(200);
			return list.anchorPosition;
		});
		assert.deepStrictEqual(positions, [AnchorPosition.BELOW, AnchorPosition.ABOVE]);
	}));

	test('preferred placement uses the larger available side when neither fits without a minimum height floor', () => withWindowInnerHeight(180, () => {
		const list = createActionList(disposables, Array.from({ length: 50 }, (_, i) => action(`item-${i}`)), {
			listOptions: { preferredAnchorPosition: AnchorPosition.BELOW },
			anchor: { x: 10, y: 75, width: 20, height: 20 },
		});
		list.layout(200);
		assert.deepStrictEqual({ position: list.anchorPosition, fits: list.domNode.parentElement!.getBoundingClientRect().height <= 75 }, {
			position: AnchorPosition.ABOVE,
			fits: true,
		});
	}));

	test('full-height menus show all content instead of scrolling within the viewport fraction cap', () => withWindowInnerHeight(560, () => {
		const states = [false, true].map(useFullHeight => {
			const list = createActionList(disposables, Array.from({ length: 17 }, (_, index) => ({
				...action(`item-${index}`),
				item: { id: `item-${index}`, checked: index === 16 },
			})), {
				anchor: { x: 10, y: 432, width: 100, height: 24 },
				listOptions: { showFilter: false, anchorPosition: AnchorPosition.ABOVE, useFullHeight },
			});
			list.layout(260);
			list.focus();
			const rows = list.domNode.querySelector<HTMLElement>('.monaco-list-rows')!;
			return { useFullHeight, height: list.domNode.clientHeight, contentHeight: rows.clientHeight, contentTop: rows.style.top };
		});

		assert.deepStrictEqual(states, [
			{ useFullHeight: false, height: 336, contentHeight: 408, contentTop: '-72px' },
			{ useFullHeight: true, height: 408, contentHeight: 408, contentTop: '0px' },
		]);
	}));

	test('full-height filtered menus scroll only when content exceeds the available space', async () => {
		const items = Array.from({ length: Math.floor(mainWindow.innerHeight * 0.6 / 24) }, (_, index) => ({
			...action(`workspace-${index}`),
			item: { id: `workspace-${index}`, checked: index === 0 },
		}));
		const states = [];
		for (const { useFullHeight, anchorTop } of [
			{ useFullHeight: false, anchorTop: 20 },
			{ useFullHeight: true, anchorTop: 20 },
			{ useFullHeight: true, anchorTop: mainWindow.innerHeight - 180 },
		]) {
			const list = createActionList(disposables, items, {
				anchor: { x: 10, y: anchorTop, width: 100, height: 20 },
				listOptions: { showFilter: true, anchorPosition: AnchorPosition.BELOW, useFullHeight },
			});
			list.layout(260);
			const scrollable = list.domNode.querySelector<HTMLElement>('.monaco-scrollable-element')!;
			const scrollbar = scrollable.querySelector<HTMLElement>('.scrollbar.vertical')!;
			const rows = scrollable.querySelector<HTMLElement>('.monaco-list-rows')!;
			scrollable.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			await timeout(0);
			const initial = {
				allRowsFit: list.domNode.clientHeight === rows.clientHeight,
				scrollbarVisible: scrollbar.classList.contains('visible'),
				fitsAvailableSpace: list.domNode.parentElement!.getBoundingClientRect().height <= mainWindow.innerHeight - anchorTop - 20 - 30,
			};
			list.setFilter('workspace-0');
			await settleLayout();
			states.push({
				initial,
				filtered: {
					height: list.domNode.clientHeight,
					scrollbarVisible: scrollbar.classList.contains('visible'),
				},
			});
		}
		assert.deepStrictEqual(states, [
			{ initial: { allRowsFit: false, scrollbarVisible: true, fitsAvailableSpace: true }, filtered: { height: 24, scrollbarVisible: false } },
			{ initial: { allRowsFit: true, scrollbarVisible: false, fitsAvailableSpace: true }, filtered: { height: 24, scrollbarVisible: false } },
			{ initial: { allRowsFit: false, scrollbarVisible: true, fitsAvailableSpace: true }, filtered: { height: 24, scrollbarVisible: false } },
		]);
	});

	test('max visible items caps the height at the rows through that many actions, recomputed after filtering', () => withWindowInnerHeight(600, () => {
		const list = createActionList(disposables, [
			action('first'),
			separator(),
			{ ...action('detailed'), detail: 'Second line' },
			separator('Group'),
			...Array.from({ length: 20 }, (_, i) => action(`item-${i}`)),
		], {
			listOptions: { anchorPosition: AnchorPosition.BELOW, maxVisibleItems: 3 },
			anchor: { x: 10, y: 20, width: 20, height: 20 },
		});
		list.layout(200);
		const initial = list.domNode.clientHeight;
		list.filterInput!.value = 'item-1';
		list.filterInput!.dispatchEvent(new Event('input'));

		// 24px action + 8px separator + 48px detail action + 24px labeled separator + 24px action,
		// then the labeled separator kept as a section header above three 24px matches.
		assert.deepStrictEqual({ initial, filtered: list.domNode.clientHeight }, { initial: 128, filtered: 96 });
	}));

	test('max visible items placement accounts for rows hidden by the initial filter', () => withWindowInnerHeight(600, () => {
		const list = createActionList(disposables, [action('first'), action('second'), action('third')], {
			listOptions: {
				initialFilterValue: 'first',
				maxVisibleItems: 3,
				preferredAnchorPosition: AnchorPosition.BELOW,
			},
			anchor: { x: 10, y: 460, width: 20, height: 20 },
		});
		list.layout(200);

		assert.deepStrictEqual(
			{ position: list.anchorPosition, height: list.domNode.clientHeight },
			{ position: AnchorPosition.ABOVE, height: 24 },
		);
	}));

	test('header dismiss removes the banner and requests a re-layout', () => {
		let dismissed = false;
		let layoutRequested = false;
		const widget = createActionListWidget(disposables, {
			listOptions: { headerText: 'Cache hint', headerDismiss: () => { dismissed = true; } },
		});
		disposables.add(widget.onDidRequestLayout(() => { layoutRequested = true; }));

		const header = widget.headerContainer;
		assert.ok(header, 'header banner should render when headerText + headerDismiss are set');
		const dismissButton = header!.querySelector<HTMLElement>('.action-list-header-dismiss');
		assert.ok(dismissButton, 'dismiss button should render');

		dismissButton!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

		assert.deepStrictEqual(
			{ dismissed, layoutRequested, headerCleared: widget.headerContainer === undefined, headerStillInDom: header!.isConnected },
			{ dismissed: true, layoutRequested: true, headerCleared: true, headerStillInDom: false },
		);
	});

	test('an expandable row names the panel it opens, and stops when it closes', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('auto'), hover: { content: 'panel', expandable: true } }, action('plain')],
			listOptions: { reserveSubmenuSpace: 'always' },
		});
		const rows = () => Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action'));
		const state = () => rows().map(row => ({
			haspopup: row.getAttribute('aria-haspopup'),
			expanded: row.getAttribute('aria-expanded'),
		}));

		const initial = state();
		// The chevron is what opens the panel; ArrowRight does the same from the keyboard.
		rows()[0].querySelector<HTMLElement>('.action-list-submenu-indicator.has-submenu')?.click();
		const opened = state();
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel');
		const panelRole = panel?.getAttribute('role');
		const panelLabel = panel?.getAttribute('aria-label');
		// Escape inside the panel is the way back to the row.
		panel?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		const closed = state();

		assert.deepStrictEqual(
			{ initial, opened, closed, panelRole, panelLabel },
			{
				// The plain row opens nothing, so it says nothing.
				initial: [{ haspopup: 'dialog', expanded: 'false' }, { haspopup: null, expanded: null }],
				opened: [{ haspopup: 'dialog', expanded: 'true' }, { haspopup: null, expanded: null }],
				closed: [{ haspopup: 'dialog', expanded: 'false' }, { haspopup: null, expanded: null }],
				panelRole: 'dialog',
				panelLabel: 'auto',
			},
		);
	});

	test('a submenu beneath hover content is still advertised by its chevron and popup state', () => {
		const child = toAction({ id: 'child', label: 'Child', run: () => { } });
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('menu'), hover: { content: 'About this item' }, submenuActions: [child] }, { ...action('hover'), hover: { content: 'About this item' } }],
			listOptions: { showFilter: false },
		});
		const rows = () => Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action')).filter(row => !row.closest('.action-list-submenu-panel'));
		const state = () => rows().map(row => ({
			chevron: !!row.querySelector('.action-list-submenu-indicator.has-submenu'),
			haspopup: row.getAttribute('aria-haspopup'),
			expanded: row.getAttribute('aria-expanded'),
		}));

		const initial = state();
		rows()[0].querySelector<HTMLElement>('.action-list-submenu-indicator.has-submenu')?.click();
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel');

		assert.deepStrictEqual({
			initial,
			opened: state()[0].expanded,
			panel: {
				hover: panel?.querySelector('.action-list-submenu-hover-header')?.textContent,
				actions: Array.from(panel?.querySelectorAll('.monaco-list-row.action .title') ?? [], title => title.textContent),
			},
		}, {
			// A row with only hover content has no menu to advertise.
			initial: [{ chevron: true, haspopup: 'menu', expanded: 'false' }, { chevron: false, haspopup: null, expanded: null }],
			opened: 'true',
			panel: { hover: 'About this item', actions: ['Child'] },
		});
	});

	test('the submenu gutter follows the items the list currently holds', () => {
		const expandable = (id: string): IActionListItem<ITestActionItem> => ({ ...action(id), hover: { content: 'panel', expandable: true } });
		const gutters = (widget: ActionListWidget<ITestActionItem>) =>
			Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row .action-list-submenu-indicator'))
				.map(el => el.style.display === 'none' ? 'none' : (el.style.visibility || 'shown'));

		const widget = createActionListWidget(disposables, { items: [expandable('one'), action('two')] });
		const always = createActionListWidget(disposables, {
			items: [expandable('one'), action('two')],
			listOptions: { reserveSubmenuSpace: 'always' },
		});

		const before = { byDefault: gutters(widget), always: gutters(always) };
		// The chevrons go away, so by default the gutter goes with them.
		widget.updateItems([action('one'), action('two')]);
		always.updateItems([action('one'), action('two')]);

		assert.deepStrictEqual(
			{ before, afterLosingChevrons: { byDefault: gutters(widget), always: gutters(always) } },
			{
				before: { byDefault: ['shown', 'hidden'], always: ['shown', 'hidden'] },
				afterLosingChevrons: { byDefault: ['none', 'none'], always: ['hidden', 'hidden'] },
			},
		);
	});

	test('hidden hover chevrons preserve keyboard access without reserving a gutter', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('model'), hover: { content: 'Model details', expandable: true, showIndicator: false } }],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});

		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.action')!;
		const indicator = row.querySelector<HTMLElement>('.action-list-submenu-indicator')!;
		const initial = {
			indicator: indicator.style.display,
			haspopup: row.getAttribute('aria-haspopup'),
			expanded: row.getAttribute('aria-expanded'),
		};
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const opened = {
			role: panel.getAttribute('role'),
			focused: document.activeElement === panel,
			expanded: row.getAttribute('aria-expanded'),
		};
		panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));

		assert.deepStrictEqual({
			initial,
			opened,
			closed: { expanded: row.getAttribute('aria-expanded'), focusReturned: widget.domNode.contains(document.activeElement) && !panel.contains(document.activeElement) },
		}, {
			initial: { indicator: 'none', haspopup: 'dialog', expanded: 'false' },
			opened: { role: 'dialog', focused: true, expanded: 'true' },
			closed: { expanded: 'false', focusReturned: true },
		});
	});

	test('nested submenu options enable filtering', () => {
		const actionWidgetCommands = new Map<KeyCode, string>([
			[KeyCode.Space, 'toggleSectionCodeAction'],
			[KeyCode.Enter, acceptSelectedActionCommand],
			[KeyCode.Period, acceptSelectedActionCommand],
		]);
		const keybindingService = new class extends MockKeybindingService {
			override softDispatch(event: IKeyboardEvent): ResolutionResult {
				const commandId = actionWidgetCommands.get(event.keyCode);
				return commandId
					? { kind: ResultKind.KbFound, commandId, commandArgs: undefined, isBubble: false }
					: { kind: ResultKind.NoMatchingKb };
			}
		}();
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
				submenuActions: [
					toAction({ id: 'alpha', label: 'A long remote host label', tooltip: 'Remote host description', run: () => { } }),
					toAction({ id: 'beta', label: 'Beta', run: () => { } }),
				],
				submenuOptions: {
					showFilter: true,
					filterPlaceholder: 'Search Remote',
					filterAsCombobox: true,
					focusFilterOnOpen: true,
					minWidth: 180,
					maxWidth: 180,
				},
			}],
			listOptions: { showFilter: false },
			keybindingService,
		});
		let hidden = 0;
		const dismissibleWidget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [toAction({ id: 'alpha', label: 'Alpha', run: () => { } })],
				submenuOptions: { showFilter: true, filterAsCombobox: true, focusFilterOnOpen: true },
			}],
			listOptions: { showFilter: false },
			onHide: () => hidden++,
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const parentRow = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
			.find(row => row.querySelector<HTMLElement>('.title')?.textContent === 'remote')!;
		const filter = panel.querySelector<HTMLInputElement>('.action-list-filter-input')!;
		const bubbledKeys: string[] = [];
		disposables.add(addDisposableListener(widget.domNode, 'keydown', event => bubbledKeys.push(event.key)));
		const descriptionTooltip = Array.from(panel.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
			.find(row => row.querySelector<HTMLElement>('.title')?.textContent === 'A long remote host label')?.title;
		[
			{ key: 'r' },
			{ key: 'P', ctrlKey: true },
			{ key: 'F1', altKey: true },
			{ key: ' ' },
			{ key: 'Enter', ctrlKey: true },
			{ key: '.', ctrlKey: true },
			{ key: 'Process' },
		].forEach(init => filter.dispatchEvent(new KeyboardEvent('keydown', {
			bubbles: true,
			keyCode: init.key === ' ' ? 32 : init.key === 'Enter' ? 13 : init.key === '.' ? 190 : undefined,
			...init,
		})));
		filter.value = 'bet';
		filter.dispatchEvent(new Event('input'));
		const filteredState = {
			placeholder: filter.placeholder,
			role: filter.getAttribute('role'),
			width: panel.style.width,
			alignment: {
				panelStyle: panel.style.top,
				expectedStyle: `${parentRow.getBoundingClientRect().top - widget.domNode.getBoundingClientRect().top}px`,
			},
			bubbledKeys,
			listWidth: panel.querySelector<HTMLElement>('.actionList')?.style.width,
			descriptionTooltip,
			rows: Array.from(panel.querySelectorAll<HTMLElement>('.monaco-list-row.action')).map(row => row.querySelector<HTMLElement>('.title')?.textContent),
		};
		dismissibleWidget.focus();
		dismissibleWidget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const dismissiblePanel = dismissibleWidget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const dismissibleFilter = dismissiblePanel.querySelector<HTMLInputElement>('.action-list-filter-input')!;
		const focusedOnOpen = document.activeElement === dismissibleFilter;
		dismissibleFilter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		const hiddenFromFilter = hidden;
		dismissibleWidget.focus();
		dismissibleWidget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		dismissiblePanel.querySelector<HTMLElement>('.monaco-list')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

		assert.deepStrictEqual({
			...filteredState,
			dismissal: { focusedOnOpen, hiddenFromFilter, hiddenFromList: hidden },
		}, {
			placeholder: 'Search Remote',
			role: 'combobox',
			width: '190px',
			alignment: {
				panelStyle: '0px',
				expectedStyle: '0px',
			},
			bubbledKeys: ['P', 'F1', 'Process'],
			dismissal: { focusedOnOpen: true, hiddenFromFilter: 1, hiddenFromList: 2 },
			listWidth: '180px',
			descriptionTooltip: 'Remote host description',
			rows: ['Beta'],
		});
	});

	test('submenu rows do not duplicate labels as descriptions', () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('chat'),
				submenuActions: [
					toAction({ id: 'local', label: 'Local', run: () => { } }),
					toAction({ id: 'remote', label: 'Test Remote B', run: () => { } }),
				],
				submenuOptions: {
					showFilter: true,
					filterAsCombobox: true,
					focusFilterOnOpen: true,
					stopToolbarPointerPropagation: true,
				},
			}],
			listOptions: { showFilter: false },
		});

		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const rows = Array.from(panel.querySelectorAll<HTMLElement>('.monaco-list-row.action')).map(row => ({
			label: row.querySelector<HTMLElement>('.title')?.textContent,
			description: row.querySelector<HTMLElement>('.description')?.textContent?.trim() || undefined,
		}));

		assert.deepStrictEqual(rows, [
			{ label: 'Local', description: undefined },
			{ label: 'Test Remote B', description: undefined },
		]);
	});

	test('mousedown on submenu remove toolbar keeps focus in the picker', async () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [
					Object.assign(toAction({ id: 'remove', label: 'Test Remote A', run: () => { } }), {
						onRemove: async () => { await timeout(20); },
					}),
				],
				submenuOptions: {
					showFilter: true,
					filterAsCombobox: true,
					focusFilterOnOpen: true,
					stopToolbarPointerPropagation: true,
				},
			}],
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const removeButton = panel.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!;
		const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		removeButton.dispatchEvent(mousedown);

		assert.deepStrictEqual({
			defaultPrevented: mousedown.defaultPrevented,
			focusInsidePicker: widget.domNode.contains(document.activeElement),
		}, {
			defaultPrevented: true,
			focusInsidePicker: true,
		});
	});

	test('clicking submenu remove toolbar does not select the row', async () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [
					Object.assign(toAction({ id: 'remove', label: 'Test Remote A', run: () => { selected.push('submenu-select'); } }), {
						onRemove: async () => { await timeout(20); },
					}),
				],
				submenuOptions: {
					showFilter: true,
					filterAsCombobox: true,
					focusFilterOnOpen: true,
					stopToolbarPointerPropagation: true,
				},
			}],
			listOptions: { showFilter: false },
			onSelect: item => selected.push(item.id),
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const removeButton = panel.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!;
		removeButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		removeButton.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
		removeButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await timeout(50);

		assert.deepStrictEqual({
			selected,
			panelVisible: panel.style.display !== 'none',
		}, {
			selected: [],
			panelVisible: true,
		});
	});

	test('clicking remove in a wrapped submenu group keeps the submenu open', async () => {
		const selected: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [new SubmenuAction('workspacePicker.remote.options', '', [
					Object.assign(toAction({ id: 'remove', label: 'Manage Provider remote-a', run: () => { selected.push('submenu-select'); } }), {
						onRemove: async () => { await timeout(20); },
					}),
				])],
				submenuOptions: {
					showFilter: true,
					filterAsCombobox: true,
					focusFilterOnOpen: true,
				},
			}],
			listOptions: { showFilter: false },
			onSelect: item => selected.push(item.id),
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const removeButton = panel.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!;
		removeButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		removeButton.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
		removeButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await timeout(50);

		assert.deepStrictEqual({
			selected,
			panelVisible: panel.style.display !== 'none',
			focusInsidePanel: panel.contains(document.activeElement),
		}, {
			selected: [],
			panelVisible: true,
			focusInsidePanel: true,
		});
	});

	test('filtering replaces a submenu trigger with matching child items and preserves parent matches', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				action('local'),
				{
					...action('remote'),
					filterItems: [action('Alpha'), action('Beta')],
					submenuActions: [toAction({ id: 'alpha', label: 'Remote Alpha', run: () => { } })],
				},
			],
		});

		typeFilter(widget, 'alpha');
		const childMatch = getVisibleRowText(widget);
		typeFilter(widget, 'remote');
		const parentMatch = getVisibleRowText(widget);

		assert.deepStrictEqual({ childMatch, parentMatch }, {
			childMatch: ['Alpha'],
			parentMatch: ['Alpha', 'Beta'],
		});
	});

	test('submenu hover labels preserve literal markdown characters', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const childAction = toAction({ id: 'remote', label: 'host_*_[name](target)', run: () => { } });
		Object.assign(childAction, { hoverContent: '**Online**' });
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('remote'), submenuActions: [childAction] }],
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const childRow = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
			.find(row => row.querySelector('.title')?.textContent === childAction.label)!;
		childRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		childRow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(600);

		assert.deepStrictEqual({
			text: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-hover-header')?.textContent,
			links: widget.domNode.querySelectorAll('.action-list-submenu-hover-header a').length,
		}, { text: `${childAction.label}Online`, links: 0 });
	}));

	test('nested submenu renders footer and removes the list strip when filtering has no matches', () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
				submenuActions: [toAction({ id: 'alpha', label: 'Alpha', run: () => { } })],
				submenuOptions: { showFilter: true, filterAsCombobox: true, footerText: 'Remote footer' },
			}],
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const filter = panel.querySelector<HTMLInputElement>('.action-list-filter-input')!;
		filter.value = 'missing';
		filter.dispatchEvent(new Event('input'));

		assert.deepStrictEqual({
			footer: panel.querySelector('.action-list-footer')?.textContent,
			listHeight: panel.querySelector<HTMLElement>('.actionList')?.style.height,
		}, { footer: 'Remote footer', listHeight: '0px' });
	});

	test('refreshing parent items while removing a nested row keeps the submenu open', async () => {
		let hidden = 0;
		const widgetRef: { current: ActionListWidget<ITestActionItem> | undefined } = { current: undefined };
		const remaining = toAction({ id: 'beta', label: 'Beta', run: () => { } });
		const removed = Object.assign(
			toAction({ id: 'alpha', label: 'Alpha', run: () => { } }),
			{
				onRemove: () => widgetRef.current?.updateItems([{
					...action('remote'),
					submenuActions: [remaining],
					submenuOptions: { showFilter: true, filterAsCombobox: true, focusFilterOnOpen: true },
				}], undefined, { preserveHover: true }),
			},
		);
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				submenuActions: [removed, remaining],
				submenuOptions: { showFilter: true, filterAsCombobox: true, focusFilterOnOpen: true },
			}],
			listOptions: { showFilter: false },
			onHide: () => hidden++,
		});
		widgetRef.current = widget;
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const filter = panel.querySelector<HTMLInputElement>('.action-list-filter-input')!;
		filter.value = 'a';
		filter.dispatchEvent(new Event('input'));
		const removeButton = Array.from(panel.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
			.find(row => row.querySelector<HTMLElement>('.title')?.textContent === 'Alpha')!
			.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!;
		removeButton.focus();
		removeButton.click();
		await timeout(0);

		assert.deepStrictEqual({
			hidden,
			panelDisplay: panel.style.display,
			filterValue: filter.value,
			rows: Array.from(panel.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
				.map(row => row.querySelector<HTMLElement>('.title')?.textContent),
			focusInsidePanel: panel.contains(document.activeElement),
		}, {
			hidden: 0,
			panelDisplay: '',
			filterValue: 'a',
			rows: ['Beta'],
			focusInsidePanel: true,
		});
	});

	test('a filtered submenu near the viewport bottom shifts enough to show all rows', () => withWindowInnerHeight(300, () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
				submenuActions: Array.from({ length: 10 }, (_, index) =>
					toAction({ id: `remote-${index}`, label: `Remote ${index}`, run: () => { } })),
				submenuOptions: {
					showFilter: true,
					filterPlaceholder: 'Search Remote',
					filterAsCombobox: true,
					minWidth: 180,
					maxWidth: 180,
				},
			}],
			listOptions: { showFilter: false },
		});
		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.action')!;
		widget.domNode.getBoundingClientRect = () => new mainWindow.DOMRect(40, 260, 180, 24);
		row.getBoundingClientRect = () => new mainWindow.DOMRect(40, 260, 180, 24);
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const viewport = panel.querySelector<HTMLElement>('.action-list-submenu-viewport')!;
		const filter = panel.querySelector<HTMLElement>('.action-list-filter')!;
		const submenuList = panel.querySelector<HTMLElement>('.actionList')!;
		panel.getBoundingClientRect = () => new mainWindow.DOMRect(220, 260, 190, 200);
		viewport.getBoundingClientRect = () => new mainWindow.DOMRect(220, 260, 190, 190);
		Object.defineProperty(filter, 'offsetHeight', { configurable: true, value: 30 });
		mainWindow.dispatchEvent(new Event('resize'));

		const top = parseFloat(panel.style.top);
		const listHeight = parseFloat(submenuList.style.height);
		const viewportHeight = parseFloat(viewport.style.height);
		assert.deepStrictEqual({
			listHeight,
			panelFitsViewport: 260 + top + 10 + 30 + listHeight <= 300 - 8,
			viewportHeight,
		}, {
			listHeight: 240,
			panelFitsViewport: true,
			viewportHeight: 270,
		});
	}));

	test('a long filtered submenu scrolls its rows beneath the fixed filter', () => withWindowInnerHeight(300, () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('remote'),
				hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
				submenuActions: Array.from({ length: 30 }, (_, index) =>
					toAction({ id: `remote-${index}`, label: `Remote ${index}`, run: () => { } })),
				submenuOptions: {
					showFilter: true,
					filterPlaceholder: 'Search Remote',
					filterAsCombobox: true,
					minWidth: 180,
					maxWidth: 180,
				},
			}],
			listOptions: { showFilter: false },
		});
		const popup = document.createElement('div');
		popup.className = 'action-widget';
		popup.style.cssText = 'position: fixed; top: 100px; left: 40px; width: 200px; padding: 8px;';
		document.body.appendChild(popup);
		disposables.add({ dispose: () => popup.remove() });
		popup.appendChild(widget.domNode);
		widget.layout(24, 180);
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const submenuList = panel.querySelector<HTMLElement>('.actionList')!;
		const filter = panel.querySelector<HTMLElement>('.action-list-filter')!;
		const scrollable = submenuList.querySelector<HTMLElement>('.monaco-scrollable-element')!;

		assert.deepStrictEqual({
			filterOutsideList: !submenuList.contains(filter),
			listIsConstrained: parseFloat(submenuList.style.height) < 30 * 24,
			rowsAreScrollable: scrollable.scrollHeight > scrollable.clientHeight,
		}, {
			filterOutsideList: true,
			listIsConstrained: true,
			rowsAreScrollable: true,
		});
	}));

	test('scrolling a submenu relayouts an open child hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const submenuActions = Array.from({ length: 30 }, (_, index) => {
			const child = toAction({ id: `remote-${index}`, label: `Remote ${index}`, run: () => { } });
			Object.assign(child, { hoverContent: `Status ${index}` });
			return child;
		});
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('remote'), submenuActions }],
			listOptions: { showFilter: false },
		});
		widget.layout(24, 180);
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const parentPanel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const childRow = Array.from(parentPanel.querySelectorAll<HTMLElement>('.monaco-list-row.action'))
			.find(row => row.querySelector('.title')?.textContent === 'Remote 0')!;
		childRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		childRow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(600);
		const childPanel = parentPanel.querySelector<HTMLElement>('.actionList .action-list-submenu-panel')!;
		const submenuWidget = (widget as unknown as {
			_currentSubmenuWidget: {
				_layoutSubmenu: (() => void) | undefined;
				_list: { scrollTop: number };
			} | undefined;
		})._currentSubmenuWidget!;
		const layout = submenuWidget._layoutSubmenu;
		let layouts = 0;
		submenuWidget._layoutSubmenu = () => {
			layouts++;
			layout?.();
		};
		submenuWidget._list.scrollTop = 24;

		assert.deepStrictEqual({
			panelVisible: childPanel.style.display !== 'none',
			layouts,
		}, { panelVisible: true, layouts: 1 });
	}));

	test('notifies initially visible rows once when scrolling begins', async () => {
		const visible: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: Array.from({ length: 20 }, (_, index): IActionListItem<ITestActionItem> => ({
				...action(`item-${index}`),
				onDidBecomeVisible: () => visible.push(`item-${index}`),
			})),
			listOptions: { showFilter: false },
		});
		widget.layout(47, 200);
		await settleLayout();
		const list = (widget as unknown as { _list: { scrollTop: number } })._list;
		list.scrollTop = 1;
		await settleLayout();
		list.scrollTop = 0;
		await settleLayout();
		assert.deepStrictEqual(visible, ['item-0', 'item-1']);
	});

	test('notifies virtualized items when scrolling makes them visible', async () => {
		const visible: string[] = [];
		const items = Array.from({ length: 20 }, (_, index): IActionListItem<ITestActionItem> => ({
			...action(`item-${index}`),
			onDidBecomeVisible: () => visible.push(`item-${index}`),
		}));
		const widget = createActionListWidget(disposables, {
			items,
			listOptions: { showFilter: false },
		});
		widget.layout(48, 200);
		await settleLayout();
		const list = (widget as unknown as { _list: { scrollTop: number } })._list;
		list.scrollTop = 240;
		await settleLayout();
		widget.updateItems(items.map(item => ({ ...item })), undefined, { preserveScrollPosition: true });
		list.scrollTop = 241;
		list.scrollTop = 242;
		await settleLayout();

		assert.ok(visible.length > 0);
		assert.ok(visible.every(id => Number(id.slice('item-'.length)) >= 9));
		assert.strictEqual(new Set(visible).size, visible.length, 'Already visible rows must not be notified again after metadata or pixel scroll updates');
	});

	test('tabs through a focused row toolbar and hover panel while preserving list navigation', () => {
		const createPanel = (id: string) => {
			const panel = document.createElement('div');
			const repository = document.createElement('a');
			repository.href = `https://example.com/${id}`;
			repository.textContent = `repo-${id}`;
			const reference = document.createElement('a');
			reference.href = `https://example.com/${id}/1`;
			reference.textContent = `#${id}`;
			const branch = document.createElement('button');
			branch.textContent = `branch-${id}`;
			branch.setAttribute('aria-label', `Copy branch ${id}`);
			panel.append(repository, reference, branch);
			return { panel, controls: [repository, reference, branch] };
		};
		const integratedAction = (id: string): IActionListItem<ITestActionItem> => {
			let panelControls: readonly HTMLElement[] = [];
			return {
				...action(id),
				toolbarActions: [toAction({ id: `copy-${id}`, label: `Copy ${id}`, run: () => { } })],
				hover: {
					content: () => {
						const result = createPanel(id);
						panelControls = result.controls;
						return result.panel;
					},
					expandable: true,
					showIndicator: false,
					tabThroughPanel: true,
					getTabbableElements: () => panelControls,
					contentOwnsPadding: true,
				},
			};
		};
		const widget = createActionListWidget(disposables, {
			items: [integratedAction('one'), integratedAction('two')],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});
		const press = (key: string, shiftKey = false) =>
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
		const focusState = () => {
			const active = document.activeElement;
			return {
				location: active === widget.domNode.querySelector('.monaco-list')
					? 'list'
					: active?.closest('.action-list-submenu-panel')
						? 'panel'
						: active?.closest('.action-list-item-toolbar')
							? 'toolbar'
							: 'other',
				label: active?.getAttribute('aria-label') ?? active?.textContent,
			};
		};
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;

		widget.focus();
		const initial = {
			focus: focusState(),
			hidden: panel.style.display === 'none',
		};
		press('Tab');
		const opened = {
			panelRole: panel.getAttribute('role'),
			panelLabel: panel.getAttribute('aria-label'),
			contentOwnsPadding: panel.querySelector('.action-list-submenu-hover-header')?.classList.contains('content-owns-padding'),
		};
		const copy = focusState();
		press('Tab');
		const repository = focusState();
		press('Tab');
		const reference = focusState();
		press('Tab');
		const branch = focusState();
		const bubbledPanelActivationKeys: string[] = [];
		widget.domNode.addEventListener('keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') {
				bubbledPanelActivationKeys.push(event.key);
			}
		});
		const enterDefaultPreserved = press('Enter');
		const spaceDefaultPreserved = press(' ');
		press('Tab', true);
		const backToReference = focusState();
		press('Tab', true);
		const backToRepository = focusState();
		press('Tab', true);
		const backToCopy = focusState();
		press('Tab', true);
		const backToList = focusState();
		press('Tab');
		press('Tab');
		press('ArrowDown');
		const nextItem = {
			focus: focusState(),
			item: widget.getFocusedElement()?.item?.id,
			panelLabel: panel.getAttribute('aria-label'),
		};

		assert.deepStrictEqual({
			initial,
			opened,
			copy,
			repository,
			reference,
			branch,
			panelActivation: { bubbledPanelActivationKeys, enterDefaultPreserved, spaceDefaultPreserved },
			backToReference,
			backToRepository,
			backToCopy,
			backToList,
			nextItem,
		}, {
			initial: {
				focus: { location: 'list', label: 'Action Widget' },
				hidden: true,
			},
			opened: {
				panelRole: 'dialog',
				panelLabel: 'one',
				contentOwnsPadding: true,
			},
			copy: { location: 'toolbar', label: 'Copy one' },
			repository: { location: 'panel', label: 'repo-one' },
			reference: { location: 'panel', label: '#one' },
			branch: { location: 'panel', label: 'Copy branch one' },
			panelActivation: { bubbledPanelActivationKeys: [], enterDefaultPreserved: true, spaceDefaultPreserved: true },
			backToReference: { location: 'panel', label: '#one' },
			backToRepository: { location: 'panel', label: 'repo-one' },
			backToCopy: { location: 'toolbar', label: 'Copy one' },
			backToList: { location: 'list', label: 'Action Widget' },
			nextItem: {
				focus: { location: 'list', label: 'Action Widget' },
				item: 'two',
				panelLabel: 'two',
			},
		});
	});

	test('Shift+Tab traverses the panel and toolbar controls in reverse order', () => {
		const createPanel = () => {
			const panel = document.createElement('div');
			const control = document.createElement('a');
			control.href = 'https://example.com';
			control.textContent = 'link';
			panel.append(control);
			return { panel, controls: [control] };
		};
		let panelControls: readonly HTMLElement[] = [];
		const item: IActionListItem<ITestActionItem> = {
			...action('one'),
			toolbarActions: [toAction({ id: 'copy', label: 'Copy', run: () => { } })],
			onRemove: () => { },
			hover: {
				content: () => {
					const result = createPanel();
					panelControls = result.controls;
					return result.panel;
				},
				expandable: true,
				showIndicator: false,
				tabThroughPanel: true,
				getTabbableElements: () => panelControls,
				contentOwnsPadding: true,
			},
		};
		const widget = createActionListWidget(disposables, {
			items: [item],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});

		const press = (key: string, shiftKey = false) =>
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
		const focusedToolbarLabel = () => document.activeElement?.closest('.action-list-item-toolbar') ? document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent : undefined;

		widget.focus();
		press('Tab'); // list -> Copy
		press('Tab'); // Copy -> Remove
		press('Tab'); // Remove -> panel link
		press('Tab', true); // panel link -> Shift+Tab back into the toolbar
		const firstReverseTarget = focusedToolbarLabel();
		press('Tab', true); // Remove -> Copy

		assert.deepStrictEqual({ firstReverseTarget, secondReverseTarget: focusedToolbarLabel() }, {
			firstReverseTarget: 'Remove',
			secondReverseTarget: 'Copy',
		});
	});

	test('mouse removal from a row toolbar does not select the row', async () => {
		const selected: string[] = [];
		let removed = 0;
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('reference'),
				toolbarActions: [toAction({ id: 'remove-reference', label: 'Remove Reference from Session', run: () => { removed++; } })],
			}],
			onSelect: item => selected.push(item.id),
			listOptions: { showFilter: false },
		});

		widget.domNode.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!.click();
		await timeout(0);

		assert.deepStrictEqual({ removed, selected }, { removed: 1, selected: [] });
	});

	test('Ctrl/Meta/Alt+Tab bubble to the keybinding service instead of driving panel traversal', () => {
		const createPanel = () => {
			const panel = document.createElement('div');
			const control = document.createElement('a');
			control.href = 'https://example.com';
			control.textContent = 'link';
			panel.append(control);
			return { panel, controls: [control] };
		};
		let panelControls: readonly HTMLElement[] = [];
		const item: IActionListItem<ITestActionItem> = {
			...action('one'),
			toolbarActions: [toAction({ id: 'copy', label: 'Copy', run: () => { } })],
			hover: {
				content: () => {
					const result = createPanel();
					panelControls = result.controls;
					return result.panel;
				},
				expandable: true,
				showIndicator: false,
				tabThroughPanel: true,
				getTabbableElements: () => panelControls,
				contentOwnsPadding: true,
			},
		};
		const widget = createActionListWidget(disposables, {
			items: [item],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});
		widget.focus();

		const modifiedTabResults = (['ctrlKey', 'metaKey', 'altKey'] as const).map(modifier => {
			const before = document.activeElement;
			const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, [modifier]: true });
			const propagated = widget.domNode.dispatchEvent(event);
			return { modifier, focusUnchanged: document.activeElement === before, propagated };
		});

		assert.deepStrictEqual(modifiedTabResults, [
			{ modifier: 'ctrlKey', focusUnchanged: true, propagated: true },
			{ modifier: 'metaKey', focusUnchanged: true, propagated: true },
			{ modifier: 'altKey', focusUnchanged: true, propagated: true },
		]);
	});

	test('rebuilding the items in place re-measures only when the row count changed', () => {
		const widget = createActionListWidget(disposables, { items: [action('one'), action('two')] });
		const layouts: string[] = [];
		disposables.add(widget.onDidRequestLayout(() => { layouts.push(getVisibleRowText(widget).join(',')); }));

		widget.updateItems([action('one'), action('two-renamed')]);
		const afterSameCount = layouts.length;
		widget.updateItems([action('one'), action('two-renamed'), action('three')]);

		assert.deepStrictEqual(
			{ afterSameCount, afterGrowing: layouts, rows: getVisibleRowText(widget) },
			{ afterSameCount: 0, afterGrowing: ['one,two-renamed,three'], rows: ['one', 'two-renamed', 'three'] },
		);
	});

	test('expanding search results preserves filter focus through layout', () => {
		const list = createActionList(disposables, [action('Recent')], {
			listOptions: {
				focusFilterOnOpen: true,
				onDidChangeFilter: () => list.updateItems([action('Recent'), action('Older')]),
			},
		});
		list.layout(200);
		list.focus();
		const input = list.filterInput!;
		let blurs = 0;
		disposables.add(addDisposableListener(input, 'blur', () => blurs++));
		input.value = 'o';
		input.dispatchEvent(new Event('input'));

		assert.deepStrictEqual({
			focused: isActiveElement(input),
			blurs,
			query: input.value,
			rows: Array.from(list.domNode.querySelectorAll('.monaco-list-row')).map(row => row.textContent),
		}, { focused: true, blurs: 0, query: 'o', rows: ['Older'] });
	});

	test('clearing a filter refreshes dynamically supplied items', () => {
		const queries: string[] = [];
		const list = createActionList(disposables, [action('Recent')], {
			listOptions: {
				focusFilterOnOpen: true,
				onDidChangeFilter: value => {
					queries.push(value);
					list.updateItems([action(value ? 'Older' : 'Recent')]);
				},
			},
		});
		list.layout(200);
		list.focus();
		const input = list.filterInput!;
		input.value = 'Older';
		input.dispatchEvent(new Event('input'));

		const cleared = list.clearFilter();
		const clearedAgain = list.clearFilter();

		assert.deepStrictEqual({
			cleared,
			clearedAgain,
			queries,
			query: input.value,
			focused: isActiveElement(input),
			rows: Array.from(list.domNode.querySelectorAll('.monaco-list-row')).map(row => row.textContent),
		}, { cleared: true, clearedAgain: false, queries: ['Older', ''], query: '', focused: true, rows: ['Recent'] });
	});

	test('layout moves a misplaced filter above the list', () => {
		const list = createActionList(disposables, [action('Recent')]);
		list.domNode.parentElement!.appendChild(list.filterContainer!);

		list.layout(200);

		assert.strictEqual(list.filterContainer?.nextSibling, list.domNode);
	});

	test('rebuilding the items in place leaves focus alone when the list does not have it', () => {
		const widget = createActionListWidget(disposables, { items: [action('one'), action('two')] });
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		disposables.add({ dispose: () => outside.remove() });
		outside.focus();

		widget.updateItems([action('one'), action('two'), action('three')]);

		assert.deepStrictEqual(
			{ focusStayedOutside: document.activeElement === outside, rows: getVisibleRowText(widget) },
			{ focusStayedOutside: true, rows: ['one', 'two', 'three'] },
		);
	});

	for (const { focusItemId, focusFilter } of [
		{ focusItemId: undefined, focusFilter: false },
		{ focusItemId: 'item-15', focusFilter: false },
		{ focusItemId: 'item-15', focusFilter: true },
	]) {
		test(`rebuilding the items in place preserves scroll and combobox focus (focused item: ${focusItemId}, focus filter: ${focusFilter})`, async () => {
			const items = Array.from({ length: 20 }, (_, index) => action(`item-${index}`));
			const widget = createActionListWidget(disposables, {
				items: items.map((item, index) => index === 0 ? { ...item, item: { id: 'item-0', checked: true } } : item),
				listOptions: { showFilter: true, focusFilterOnOpen: true, filterAsCombobox: true },
			});
			widget.layout(120, 200);
			widget.focus();
			if (focusFilter) {
				widget.domNode.querySelector<HTMLElement>('.monaco-list')!.focus();
			}
			const list = (widget as unknown as { _list: { scrollTop: number } })._list;
			list.scrollTop = 120;

			widget.updateItems(items.map(item => ({ ...item })), focusItemId, { preserveScrollPosition: true, focusFilter });
			await timeout(0);

			assert.deepStrictEqual({
				scrollTop: list.scrollTop,
				filterFocused: widget.filterInput && isActiveElement(widget.filterInput),
			}, { scrollTop: 120, filterFocused: true });
		});
	}

	test('refreshing an open submenu keeps its row focused while the filter has focus', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const submenuAction = toAction({ id: 'child', label: 'Child', run: () => { } });
		const item = (id: string, checked = false): IActionListItem<ITestActionItem> => ({
			...action(id),
			item: { id, checked },
			...id === 'other' ? { submenuActions: [submenuAction] } : undefined,
		});
		const widget = createActionListWidget(disposables, {
			items: [item('selected', true), item('other')],
			listOptions: { showFilter: true, focusFilterOnOpen: true, filterAsCombobox: true },
		});
		widget.focus();
		const otherRow = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[1];
		otherRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		otherRow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(600);

		widget.updateItems([item('selected', true), item('other')], undefined, { preserveHover: true });
		const focusedRow = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.focused')!;

		assert.deepStrictEqual({
			filterFocused: document.activeElement === widget.filterInput,
			focusedItem: widget.getFocusedElement()?.item?.id,
			submenuVisible: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')?.style.display !== 'none',
			activeDescendant: widget.filterInput?.getAttribute('aria-activedescendant'),
			focusedRowId: focusedRow.id,
		}, {
			filterFocused: true,
			focusedItem: 'other',
			submenuVisible: true,
			activeDescendant: focusedRow.id,
			focusedRowId: focusedRow.id,
		});
	}));

	test('removing the focused row toolbar restores focus inside the remaining list', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('one'), toolbarActions: [toAction({ id: 'remove', label: 'Remove', run: () => { } })] },
				action('two'),
				action('three'),
			],
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.domNode.querySelector<HTMLElement>('.action-list-item-toolbar .action-label')!.focus();
		widget.updateItems([action('two'), action('three')]);

		assert.deepStrictEqual({
			focusInside: widget.domNode.contains(document.activeElement),
			focusedItem: widget.getFocusedElement()?.item?.id,
			rows: getVisibleRowText(widget),
		}, { focusInside: true, focusedItem: 'two', rows: ['two', 'three'] });
	});

	test('refreshing the initial selection stays quiet until hover or keyboard navigation', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const items = [
			{ ...action('selected'), item: { id: 'selected', checked: true }, hover: { content: 'Selected details' } },
			{ ...action('other'), hover: { content: 'Other details' } },
		];
		const widget = createActionListWidget(disposables, {
			items,
			listOptions: { showFilter: false },
		});
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const state = () => ({
			focused: widget.getFocusedElement()?.item?.id,
			display: panel.style.display,
			text: panel.textContent,
			listFocused: widget.domNode.querySelector('.monaco-list') === document.activeElement,
		});
		widget.focus();
		const initial = state();
		widget.updateItems(items.map(item => ({ ...item })));
		await timeout(1000);
		const refreshed = state();
		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(1000);
		const hovered = state();
		widget.focusNext();
		const navigated = state();

		assert.deepStrictEqual({ initial, refreshed, hovered, navigated }, {
			initial: { focused: 'selected', display: 'none', text: '', listFocused: true },
			refreshed: { focused: 'selected', display: 'none', text: '', listFocused: true },
			hovered: { focused: 'selected', display: '', text: 'Selected details', listFocused: true },
			navigated: { focused: 'other', display: '', text: 'Other details', listFocused: true },
		});
	}));

	for (const persistentHover of [false, true]) {
		test(`refreshing an open hover preserves its latest content: persistent=${persistentHover}`, () => {
			const widget = createActionListWidget(disposables, {
				items: [{ ...action('selected'), item: { id: 'selected', checked: true }, hover: { content: 'Original details' } }],
				listOptions: { showFilter: false, persistentHover },
			});
			widget.focus();
			widget.showHoverForCheckedItem();
			widget.updateItems([{ ...action('selected'), item: { id: 'selected', checked: true }, hover: { content: 'Updated details' } }]);
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;

			assert.deepStrictEqual({ focused: widget.getFocusedElement()?.item?.id, display: panel.style.display, text: panel.textContent }, {
				focused: 'selected', display: '', text: 'Updated details',
			});
		});
	}

	test('an explicit focus target after refreshing can still open a hover', () => {
		const items = [
			{ ...action('selected'), item: { id: 'selected', checked: true }, hover: { content: 'Selected details' } },
			{ ...action('other'), hover: { content: 'Other details' } },
		];
		const widget = createActionListWidget(disposables, {
			items,
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.updateItems(items, 'other');
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;

		assert.deepStrictEqual({ focused: widget.getFocusedElement()?.item?.id, display: panel.style.display, text: panel.textContent }, {
			focused: 'other', display: '', text: 'Other details',
		});
	});

	test('shows a row hover panel once the hover delay elapses', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('auto'), hover: { content: 'Auto routes based on your task' } }, action('other')],
			listOptions: { headerText: 'Cache hint' },
		});
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;

		widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(1000);

		assert.deepStrictEqual({ display: panel.style.display, text: panel.textContent }, { display: '', text: 'Auto routes based on your task' });
	}));

	test('persistent previews follow each row immediately without selecting or taking pointer focus', () => {
		const { widget, panel, selected, hover, isCenteredOnRow } = createPersistentPreview();
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		disposables.add({ dispose: () => outside.remove() });
		outside.focus();

		hover(0);
		const first = panel.textContent;
		const firstCentered = isCenteredOnRow(0);
		hover(1);
		const second = panel.textContent;
		const secondCentered = isCenteredOnRow(1);
		const pointerFocusPreserved = document.activeElement === outside;
		widget.focus();
		widget.focusNext();

		assert.deepStrictEqual({
			first,
			second,
			keyboard: panel.textContent,
			pointerFocusPreserved,
			selected,
			centeredOnRows: [firstCentered, secondCentered, isCenteredOnRow(2)],
		}, {
			first: 'Details for first',
			second: 'Details for second',
			keyboard: 'Details for third',
			pointerFocusPreserved: true,
			selected: [],
			centeredOnRows: [true, true, true],
		});
	});

	test('persistent previews start with the focused item when the tab has no checked item', () => {
		const { widget, panel, selected } = createPersistentPreview();
		widget.focus();
		widget.showHoverForCheckedItem();

		assert.deepStrictEqual({
			content: panel.textContent,
			selected,
			focused: widget.getFocusedElement()?.item?.id,
		}, { content: 'Details for first', selected: [], focused: 'first' });
	});

	test('persistent previews remain visible over chrome, plain rows, and pointer gaps', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { widget, panel, contents, hover } = createPersistentPreview();
		hover(0);
		widget.domNode.dispatchEvent(new MouseEvent('mouseleave'));
		panel.dispatchEvent(new MouseEvent('mouseenter'));
		panel.dispatchEvent(new MouseEvent('mouseleave'));
		widget.headerContainer!.dispatchEvent(new MouseEvent('mouseenter'));
		hover(3);
		await timeout(1000);

		assert.deepStrictEqual({
			display: panel.style.display,
			content: panel.textContent,
			sameContent: panel.firstElementChild === contents[0],
		}, { display: '', content: 'Details for first', sameContent: true });
	}));

	test('persistent previews close when their source items are replaced', () => {
		const { widget, panel, hover } = createPersistentPreview();
		hover(0);
		widget.updateItems([action('replacement')]);
		assert.deepStrictEqual({ display: panel.style.display, content: panel.textContent }, { display: 'none', content: '' });
	});

	test('persistent previews retain their last row position during virtualization', () => {
		const { widget, panel, contents, hover } = createPersistentPreview();
		hover(2);
		const top = panel.getBoundingClientRect().top;
		widget.layout(24, 240);

		assert.deepStrictEqual({
			display: panel.style.display,
			sameContent: panel.firstElementChild === contents[2],
			positionRetained: Math.abs(panel.getBoundingClientRect().top - top) < 1,
		}, { display: '', sameContent: true, positionRetained: true });
	});

	test('persistent previews keep their side and width across differently sized content', () => {
		const { popup, panel, contents, hover, isCenteredOnRow } = createPersistentPreview();
		popup.style.left = `${mainWindow.innerWidth - 480}px`;
		contents[0].style.width = '260px';
		contents[1].style.width = '120px';
		hover(0);
		const first = panel.getBoundingClientRect();
		const firstCentered = isCenteredOnRow(0);
		hover(1);
		const second = panel.getBoundingClientRect();
		const parent = popup.getBoundingClientRect();

		assert.deepStrictEqual({
			firstOnLeft: Math.abs(first.right - parent.left) < 1,
			secondOnLeft: Math.abs(second.right - parent.left) < 1,
			centeredOnRows: [firstCentered, isCenteredOnRow(1)],
			widthUnchanged: first.width === second.width,
		}, { firstOnLeft: true, secondOnLeft: true, centeredOnRows: [true, true], widthUnchanged: true });
	});

	for (const side of ['left', 'right'] as const) {
		test(`pointer travel into the ${side} preview does not switch to a crossed row`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { panel, hover } = createPersistentPreview(side);
			const origin = hover(0);
			hover(1, origin.x + (side === 'right' ? 60 : -60));
			const duringTravel = panel.textContent;
			await timeout(100);
			panel.dispatchEvent(new MouseEvent('mouseenter'));
			await timeout(300);
			const afterEntering = panel.textContent;
			panel.dispatchEvent(new MouseEvent('mouseleave'));
			hover(1);

			assert.deepStrictEqual({ duringTravel, afterEntering, afterReturning: panel.textContent }, {
				duringTravel: 'Details for first',
				afterEntering: 'Details for first',
				afterReturning: 'Details for second',
			});
		}));
	}

	test('submenu pointer intent does not apply persistent preview sizing', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { panel, popup, hover } = createPersistentPreview('right', true);
		const origin = hover(0);
		const initialWidth = panel.getBoundingClientRect().width;
		hover(1, origin.x + 60);
		await timeout(100);
		panel.dispatchEvent(new MouseEvent('mouseenter'));
		await timeout(300);

		assert.deepStrictEqual({
			content: panel.textContent,
			matchesParentWidth: initialWidth === popup.getBoundingClientRect().width,
		}, {
			content: 'Details for first',
			matchesParentWidth: false,
		});
	}));

	test('submenu pointer intent keeps the panel open while crossing a plain row', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { panel, hover } = createPersistentPreview('right', true);
		const origin = hover(0);
		hover(3, origin.x + 60);
		const duringTravel = panel.textContent;
		panel.dispatchEvent(new MouseEvent('mouseenter'));
		await timeout(300);

		assert.deepStrictEqual({
			duringTravel,
			afterEntering: panel.textContent,
		}, {
			duringTravel: 'Details for first',
			afterEntering: 'Details for first',
		});
	}));

	for (const side of ['left', 'right'] as const) {
		test(`Chat submenu tolerates diagonal pointer travel into the ${side} flyout`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { widget, panel, hover } = createPersistentPreview(side, true);
			widget.updateItems([{
				...action('Chat'),
				hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
				submenuActions: ['This Computer', 'ah1', 'ah2', 'ah3', 'ah4', 'sh1', 'sh2', 'sh3', 'sh4'].map(label =>
					toAction({ id: label, label, run: () => { } })),
				openSubmenuOnClick: true,
			}, action('workspace'), action('another workspace'), action('Remote')]);

			const origin = hover(0);
			const initialContents = panel.textContent;
			hover(2, origin.x + (side === 'right' ? 60 : -60));
			const duringTravel = panel.textContent;
			panel.dispatchEvent(new MouseEvent('mouseenter'));
			await timeout(350);

			assert.deepStrictEqual({
				opened: initialContents?.includes('sh4'),
				preservedDuringTravel: duringTravel === initialContents,
				preservedAfterEntering: panel.textContent === initialContents,
				visible: panel.style.display !== 'none',
			}, {
				opened: true,
				preservedDuringTravel: true,
				preservedAfterEntering: true,
				visible: true,
			});
		}));
	}

	test('pointer travel grace is bounded across multiple crossed rows', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { panel, hover } = createPersistentPreview();
		const origin = hover(0);
		hover(1, origin.x + 60);
		await timeout(150);
		hover(2, origin.x + 80);
		const beforeExpiry = panel.textContent;
		await timeout(60);

		assert.deepStrictEqual({ beforeExpiry, afterExpiry: panel.textContent }, {
			beforeExpiry: 'Details for first',
			afterExpiry: 'Details for third',
		});
	}));

	test('keyboard navigation supersedes a pending pointer preview', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { widget, panel, hover } = createPersistentPreview();
		const origin = hover(0);
		hover(1, origin.x + 60);
		widget.focus();
		widget.focusNext();
		const immediate = panel.textContent;
		await timeout(300);

		assert.deepStrictEqual({ immediate, afterDelay: panel.textContent }, {
			immediate: 'Details for third',
			afterDelay: 'Details for third',
		});
	}));

	for (const { name, crossWorkspace, enterSubmenu } of [
		{ name: 'returning to its trigger', crossWorkspace: true, enterSubmenu: false },
		{ name: 'returning to its trigger and entering it', crossWorkspace: true, enterSubmenu: true },
		{ name: 'entering it after the pointer leaves', crossWorkspace: false, enterSubmenu: true },
	]) {
		test(`keyboard navigation cancels pending submenu dismissal when ${name}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { widget, panel } = createPersistentPreview('right', true);
			widget.updateItems([{
				...action('Chat'),
				submenuActions: [toAction({ id: 'local', label: 'This Computer', run: () => { } })],
			}, action('workspace')]);
			const parentList = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
			const hoverRow = (index: number) => {
				const row = parentList.querySelectorAll<HTMLElement>('.monaco-list-row')[index];
				const bounds = row.getBoundingClientRect();
				const point = { clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 };
				row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...point }));
				row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1, ...point }));
			};
			parentList.focus();
			hoverRow(0);
			if (crossWorkspace) {
				hoverRow(1);
				widget.focusPrevious();
			} else {
				panel.dispatchEvent(new MouseEvent('mouseleave'));
			}
			if (enterSubmenu) {
				dispatchKeyDown(parentList, { key: 'ArrowRight', keyCode: 39 });
			}
			const immediateFocus = enterSubmenu ? panel.contains(document.activeElement) : document.activeElement === parentList;
			await timeout(350);

			assert.deepStrictEqual({
				immediateFocus,
				retainedFocus: enterSubmenu ? panel.contains(document.activeElement) : document.activeElement === parentList,
				visible: panel.style.display !== 'none',
				content: panel.querySelector('.title')?.textContent,
			}, {
				immediateFocus: true,
				retainedFocus: true,
				visible: true,
				content: 'This Computer',
			});
		}));
	}

	test('disposing a persistent preview cancels pending pointer travel', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { widget, panel, hover } = createPersistentPreview();
		const origin = hover(0);
		hover(1, origin.x + 60);
		widget.dispose();
		await timeout(300);

		assert.strictEqual(panel.textContent, 'Details for first');
	}));

	test('opens a submenu on hover after the delay without moving DOM focus', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('permissions'),
				label: 'Permissions',
				submenuActions: [toAction({ id: 'manual', label: 'Manual', run: () => { } })],
			}, action('mode')],
			listOptions: { showFilter: false },
		});
		const popup = document.createElement('div');
		popup.className = 'action-widget';
		popup.style.cssText = 'position: fixed; top: 100px; left: 40px; width: 200px; padding: 8px;';
		document.body.appendChild(popup);
		disposables.add({ dispose: () => popup.remove() });
		popup.appendChild(widget.domNode);
		widget.layout(200, 180);
		widget.focus();
		widget.focusNext();
		const focusedElement = document.activeElement;
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;

		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(300);
		const displayBeforeDelay = panel.style.display;
		await timeout(300);

		assert.deepStrictEqual({
			displayBeforeDelay,
			display: panel.style.display,
			label: panel.querySelector('.title')?.textContent,
			expanded: row.getAttribute('aria-expanded'),
			focusUnchanged: document.activeElement === focusedElement,
			highlightedRows: Array.from(widget.domNode.querySelectorAll('.monaco-list-row.focused .title'), title => title.textContent),
		}, {
			displayBeforeDelay: 'none',
			display: '',
			label: 'Manual',
			expanded: 'true',
			focusUnchanged: true,
			highlightedRows: ['Permissions'],
		});
	}));

	test('opens a submenu immediately when the hover delay is zero', () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('permissions'),
				label: 'Permissions',
				submenuActions: [toAction({ id: 'manual', label: 'Manual', run: () => { } })],
			}],
			listOptions: { showFilter: false, submenuHoverDelay: 0 },
		});
		widget.domNode.classList.add('action-widget');
		widget.domNode.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
		widget.domNode.style.setProperty('--vscode-strokeThickness', '1px');
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;

		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));

		assert.deepStrictEqual({
			display: panel.style.display,
			label: panel.querySelector('.title')?.textContent,
			expanded: row.getAttribute('aria-expanded'),
			outline: mainWindow.getComputedStyle(row).outlineStyle,
		}, {
			display: '',
			label: 'Manual',
			expanded: 'true',
			outline: 'solid',
		});
	});

	test('cancels a submenu hover when the pointer leaves before the delay', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('permissions'),
				label: 'Permissions',
				submenuActions: [toAction({ id: 'manual', label: 'Manual', run: () => { } })],
			}],
			listOptions: { showFilter: false },
		});
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		widget.domNode.dispatchEvent(new MouseEvent('mouseleave'));
		await timeout(1000);

		assert.deepStrictEqual({ display: panel.style.display, text: panel.textContent }, { display: 'none', text: '' });
	}));

	test('does not open a row hover panel once the pointer has left the list', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('auto'), hover: { content: 'Auto routes based on your task' } }, action('other')],
			listOptions: { headerText: 'Cache hint' },
		});
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;

		// The banner is a sibling of the list, so reaching it drags the pointer across a row.
		widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		widget.domNode.dispatchEvent(new MouseEvent('mouseleave'));
		await timeout(1000);

		assert.deepStrictEqual({ display: panel.style.display, text: panel.textContent }, { display: 'none', text: '' });
	}));

	test('dismisses an open row hover panel when the pointer reaches the header banner', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('auto'), hover: { content: 'Auto routes based on your task' } }, action('other')],
			listOptions: { headerText: 'Cache hint' },
		});
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;

		// Dwelling on the row long enough for the panel to open, then continuing to the banner.
		widget.domNode.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
		await timeout(600);
		const openedWhileOnRow = panel.textContent;

		widget.domNode.dispatchEvent(new MouseEvent('mouseleave'));
		widget.headerContainer!.dispatchEvent(new MouseEvent('mouseenter'));

		assert.deepStrictEqual(
			{ openedWhileOnRow, display: panel.style.display, text: panel.textContent },
			{ openedWhileOnRow: 'Auto routes based on your task', display: 'none', text: '' },
		);
	}));

	test('header renders a "Learn more" link to the given uri', () => {
		const widget = createActionListWidget(disposables, {
			listOptions: { headerText: 'Cache hint', headerLink: { label: 'Learn more', uri: URI.parse('https://aka.ms/test') } },
		});

		const link = widget.headerContainer?.querySelector<HTMLAnchorElement>('a.monaco-link');
		assert.ok(link, 'a "Learn more" link should render in the header');
		assert.deepStrictEqual(
			{ text: link!.textContent, href: link!.getAttribute('href') },
			{ text: 'Learn more', href: 'https://aka.ms/test' },
		);
	});

	test('updates an open search and focuses the exact duplicate-label row without selecting', () => {
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('source'), label: 'GPT' }, { ...action('target'), label: 'GPT' }, action('different')],
			listOptions: { showFilter: true, filterAsCombobox: true },
		});
		widget.setFilter('GPT', 'target');
		widget.setFilter('GPT', 'target');
		assert.deepStrictEqual({ query: widget.filterInput?.value, focused: widget.getFocusedElement()?.item?.id }, { query: 'GPT', focused: 'target' });
	});

	test('focuses the configured initial item when opened', () => {
		const widget = createActionListWidget(disposables, {
			items: [action('first'), action('active'), action('last')],
			listOptions: { initialFocusItemId: 'active' },
		});

		widget.focus();

		assert.strictEqual(widget.getFocusedElement()?.item?.id, 'active');
	});

	test('skips a disabled configured and checked item when choosing initial focus', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				action('first'),
				{ ...action('disabled'), item: { id: 'disabled', checked: true }, disabled: true },
				action('last'),
			],
			listOptions: { initialFocusItemId: 'disabled' },
		});

		widget.focus();

		assert.strictEqual(widget.getFocusedElement()?.item?.id, 'first');
	});

	test('shows focus on a disabled row that is focusable to explain why it is unavailable, and not on other disabled rows', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				{ ...action('disabled'), disabled: true },
				{ ...action('saved'), item: { id: 'saved', checked: true }, disabled: true, focusableWhenDisabled: true },
				action('last'),
			],
		});
		widget.focus();
		const rows = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row'));

		assert.deepStrictEqual({
			focused: widget.getFocusedElement()?.item?.id,
			focusableDisabled: rows.map(row => row.classList.contains('option-focusable-disabled')),
		}, {
			focused: 'saved',
			focusableDisabled: [false, true, false],
		});
	});

	test('opening the checked hover reveals a model in a collapsed section', () => {
		const widget = createActionListWidget(disposables, {
			items: [
				action('pinned'),
				{
					...action('active'),
					item: { id: 'active', checked: true },
					section: 'other',
					hover: { content: 'Active model details' },
				},
			],
			listOptions: { showFilter: false, collapsedByDefault: new Set(['other']) },
		});
		widget.focus();
		widget.showHoverForCheckedItem();

		assert.deepStrictEqual({
			focused: widget.getFocusedElement()?.item?.id,
			details: widget.domNode.querySelector('.action-list-submenu-panel')?.textContent,
		}, { focused: 'active', details: 'Active model details' });
	});

	for (const activeIndex of [2, 8]) {
		test(`width measurement keeps the hover anchored to visible item ${activeIndex}`, async () => {
			const content = document.createElement('div');
			content.textContent = 'Model details';
			content.style.cssText = 'width: 120px; height: 80px;';
			const widget = createActionListWidget(disposables, {
				items: [
					...Array.from({ length: 10 }, (_, index) => index === activeIndex
						? { ...action('active'), item: { id: 'active', checked: true }, hover: { content, alignToParent: true } }
						: action(`visible-${index}`)),
					...Array.from({ length: 20 }, (_, index) => ({ ...action(`hidden-${index}`), section: 'other' })),
				],
				listOptions: { showFilter: false, collapsedByDefault: new Set(['other']) },
			});
			const popup = document.createElement('div');
			popup.className = 'action-widget';
			popup.style.cssText = 'position: fixed; top: 160px; left: 40px; width: 260px; padding: 8px;';
			document.body.appendChild(popup);
			disposables.add({ dispose: () => popup.remove() });
			popup.appendChild(widget.domNode);
			widget.layout(120, 240);
			widget.focus();
			widget.showHoverForCheckedItem();

			const measure = () => {
				const row = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')).find(row => row.textContent === 'active');
				const rowBounds = row?.getBoundingClientRect();
				const listBounds = widget.domNode.getBoundingClientRect();
				const panelBounds = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!.getBoundingClientRect();
				return {
					rowVisible: !!rowBounds && rowBounds.top >= listBounds.top && rowBounds.bottom <= listBounds.bottom,
					centeredOnRow: !!rowBounds && Math.abs(rowBounds.top + rowBounds.height / 2 - panelBounds.top - panelBounds.height / 2) < 1,
					expanded: row?.getAttribute('aria-expanded'),
					focused: widget.getFocusedElement()?.item?.id,
				};
			};
			await settleLayout();
			const before = measure();
			widget.computeMaxWidth(240);
			widget.layout(120, 240);
			content.style.height = '100px';
			await settleLayout();

			const expected = { rowVisible: true, centeredOnRow: true, expanded: null, focused: 'active' };
			assert.deepStrictEqual({ before, after: measure() }, { before: expected, after: expected });
		});
	}

	for (const side of ['left', 'right']) {
		for (const zoom of [1, 1.25]) {
			for (const nearBottom of [false, true]) {
				test(`resizable hover keeps its ${side} anchor at ${zoom} zoom${nearBottom ? ' near the viewport bottom' : ''}`, async () => {
					const content = document.createElement('div');
					content.style.cssText = 'width: 120px; height: 80px;';
					const button = document.createElement('button');
					button.textContent = 'Pricing details';
					content.appendChild(button);
					const widget = createActionListWidget(disposables, {
						items: [{
							...action('active'),
							item: { id: 'active', checked: true },
							hover: { content, alignToParent: true, preserveVerticalPosition: true },
						}],
						listOptions: { showFilter: false, persistentHover: true },
					});
					const popup = document.createElement('div');
					const left = side === 'left' ? (mainWindow.innerWidth - 320) / zoom : 40;
					const top = nearBottom ? (mainWindow.innerHeight - 100) / zoom : 100;
					popup.className = 'action-widget';
					popup.style.cssText = `position: fixed; top: ${top}px; left: ${left}px; width: 260px; padding: 8px; zoom: ${zoom};`;
					document.body.appendChild(popup);
					disposables.add({ dispose: () => popup.remove() });
					popup.appendChild(widget.domNode);
					widget.layout(24, 240);
					widget.focus();
					widget.showHoverForCheckedItem();
					await settleLayout();

					const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
					const viewport = panel.querySelector<HTMLElement>('.action-list-submenu-viewport')!;
					button.focus();
					const before = panel.getBoundingClientRect();
					const beforeButton = button.getBoundingClientRect();
					content.style.height = nearBottom ? `${mainWindow.innerHeight}px` : '160px';
					await settleLayout();
					const expanded = panel.getBoundingClientRect();
					const expandedButton = button.getBoundingClientRect();
					const scrolls = viewport.scrollHeight > viewport.clientHeight;
					const pageDown = dispatchKeyDown(button, { key: 'PageDown', keyCode: 34 });
					const scrolled = viewport.scrollTop > 0;
					dispatchKeyDown(button, { key: 'PageUp', keyCode: 33 });
					const pageUpRestored = viewport.scrollTop === 0;
					dispatchKeyDown(button, { key: 'PageDown', keyCode: 34 });
					content.style.height = '80px';
					await settleLayout();
					const collapsed = panel.getBoundingClientRect();
					const sameOrigin = (rect: DOMRect) => Math.abs(rect.x - before.x) < 1 && Math.abs(rect.y - before.y) < 1 && Math.abs(rect.width - before.width) < 1;

					assert.deepStrictEqual({
						expandedAnchored: sameOrigin(expanded),
						controlsAnchored: Math.abs(expandedButton.x - beforeButton.x) < 1 && Math.abs(expandedButton.y - beforeButton.y) < 1,
						grewDownward: expanded.height > before.height,
						withinViewport: expanded.bottom <= mainWindow.innerHeight - 7,
						scrolls,
						scrolled,
						pageDownHandled: pageDown.defaultPrevented,
						pageUpRestored,
						collapsedAnchored: sameOrigin(collapsed),
						collapsedHeight: Math.abs(collapsed.height - before.height) < 1,
						scrollReset: viewport.scrollTop === 0,
						focusRetained: document.activeElement === button,
					}, {
						expandedAnchored: true,
						controlsAnchored: true,
						grewDownward: true,
						withinViewport: true,
						scrolls: nearBottom,
						scrolled: nearBottom,
						pageDownHandled: true,
						pageUpRestored: true,
						collapsedAnchored: true,
						collapsedHeight: true,
						scrollReset: true,
						focusRetained: true,
					});
				});
			}
		}
	}

	for (const nearBottom of [false, true]) {
		test(`tabThroughPanel hover stays row-aligned as content grows and shrinks${nearBottom ? ' near the viewport bottom' : ''}`, async () => {
			const content = document.createElement('div');
			content.style.cssText = 'width: 120px; height: 40px;';
			const reference = document.createElement('a');
			reference.href = 'https://example.com';
			reference.textContent = 'reference';
			content.appendChild(reference);
			const widget = createActionListWidget(disposables, {
				items: [{
					...action('active'),
					hover: { content, expandable: true, showIndicator: false, tabThroughPanel: true, getTabbableElements: () => [reference], contentOwnsPadding: true },
				}],
				listOptions: { showFilter: false, reserveSubmenuSpace: false },
			});
			const popup = document.createElement('div');
			popup.style.cssText = `position: fixed; top: ${nearBottom ? mainWindow.innerHeight - 120 : 100}px; left: 40px; width: 260px;`;
			document.body.appendChild(popup);
			disposables.add({ dispose: () => popup.remove() });
			popup.appendChild(widget.domNode);
			widget.layout(24, 240);
			widget.focus();
			widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
			await settleLayout();

			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			const viewport = panel.querySelector<HTMLElement>('.action-list-submenu-viewport')!;
			const row = widget.domNode.querySelector<HTMLElement>('.monaco-list-row.focused')!.getBoundingClientRect();
			const chromeHeight = panel.getBoundingClientRect().height - viewport.getBoundingClientRect().height;
			const heights = [160, 400, mainWindow.innerHeight + 100, 40];
			const actual = [];
			for (const height of heights) {
				content.style.height = `${height}px`;
				await settleLayout();
				const rect = panel.getBoundingClientRect();
				const desiredHeight = height + chromeHeight;
				let expectedTop = row.top + (row.height - desiredHeight) / 2;
				if (expectedTop + desiredHeight > mainWindow.innerHeight) {
					expectedTop = mainWindow.innerHeight - desiredHeight - 8;
				}
				expectedTop = Math.max(0, expectedTop);
				actual.push({
					rowAligned: Math.abs(rect.top - expectedTop) < 1,
					contentHeight: viewport.clientHeight,
					withinViewport: rect.top >= 0 && rect.bottom <= mainWindow.innerHeight,
					focusRetained: document.activeElement === reference,
				});
			}

			assert.deepStrictEqual(actual, heights.map(height => ({
				rowAligned: true,
				contentHeight: Math.round(Math.min(height, mainWindow.innerHeight - 8 - chromeHeight)),
				withinViewport: true,
				focusRetained: true,
			})));
		});
	}

	for (const left of [80, 480]) {
		test(`rich preview resizes beside a lower row at ${left} and preserves focus on resize`, () => withWindowInnerWidth(800, () => withWindowInnerHeight(800, () => {
			const content = document.createElement('div');
			content.style.cssText = 'width: 520px; max-width: 100%; height: 80px;';
			const button = document.createElement('button');
			button.textContent = 'Details';
			content.appendChild(button);
			const widget = createActionListWidget(disposables, {
				items: Array.from({ length: 15 }, (_, i) => ({
					...action(`item-${i}`),
					hover: { content, tabThroughPanel: true, expandable: true, contentOwnsPadding: true },
				})),
				listOptions: { showFilter: false },
			});
			widget.domNode.style.cssText = `position: fixed; left: ${left}px; top: 80px; width: 280px;`;
			widget.layout(360, 280);
			widget.focus();
			widget.focusItemById('item-10');
			dispatchKeyDown(widget.domNode, { key: 'ArrowRight' });
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			const row = widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')[10].getBoundingClientRect();
			button.focus();
			const before = panel.getBoundingClientRect();
			const parent = widget.domNode.getBoundingClientRect();
			withWindowInnerWidth(1100, () => mainWindow.dispatchEvent(new Event('resize')));
			const after = panel.getBoundingClientRect();
			assert.deepStrictEqual({
				beside: left === 80 ? before.left >= parent.right : before.right <= parent.left,
				alignedToRow: Math.abs(before.top + before.height / 2 - row.top - row.height / 2) < 1,
				readable: before.width >= 240,
				shrunk: before.width < 530,
				expands: after.width >= before.width,
				focused: document.activeElement === button,
				sameContent: panel.contains(content),
			}, { beside: true, alignedToRow: true, readable: true, shrunk: true, expands: true, focused: true, sameContent: true });
		})));
	}

	test('oversized rich preview scrolls inside a short viewport', () => withWindowInnerWidth(375, () => withWindowInnerHeight(200, () => {
		const content = document.createElement('div');
		content.style.cssText = 'width: 520px; max-width: 100%; height: 400px;';
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('reference'), hover: { content, tabThroughPanel: true, expandable: true } }],
			listOptions: { showFilter: false },
		});
		widget.domNode.style.cssText = 'position: fixed; left: 20px; top: 80px; width: 260px;';
		widget.focus();
		dispatchKeyDown(widget.domNode, { key: 'ArrowRight' });
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const viewport = panel.querySelector<HTMLElement>('.action-list-submenu-viewport')!;
		const bounds = panel.getBoundingClientRect();
		assert.deepStrictEqual({
			contained: bounds.top >= 0 && bounds.bottom <= 200 && bounds.left >= 0 && bounds.right <= 375,
			scrolls: viewport.scrollHeight > viewport.clientHeight,
		}, { contained: true, scrolls: true });
	})));

	for (const width of [320, 375]) {
		test(`tabThroughPanel hover panel clamps its width within a ${width}px mobile viewport`, () => {
			withWindowInnerWidth(width, () => {
				const content = document.createElement('div');
				content.style.cssText = 'width: 480px; max-width: none; height: 80px;';
				const widget = createActionListWidget(disposables, {
					items: [{
						...action('active'),
						hover: { content, expandable: true, showIndicator: false, tabThroughPanel: true, getTabbableElements: () => [], contentOwnsPadding: true },
					}],
					listOptions: { showFilter: false, reserveSubmenuSpace: false },
				});
				const popup = document.createElement('div');
				// Simulates the outer dropdown (`.action-widget`, capped at 80vw)
				// occupying most of a narrow phone viewport, leaving little to no
				// room on either side for the hover panel to open beside it.
				const popupWidth = Math.round(width * 0.8);
				popup.style.cssText = `position: fixed; top: 40px; left: 8px; width: ${popupWidth}px;`;
				document.body.appendChild(popup);
				disposables.add({ dispose: () => popup.remove() });
				popup.appendChild(widget.domNode);
				widget.layout(24, popupWidth - 16);
				widget.focus();
				widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

				const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
				const panelRect = panel.getBoundingClientRect();

				assert.deepStrictEqual({
					shown: panel.style.display !== 'none',
					width: panelRect.width,
					withinLeftEdge: panelRect.left >= 0,
					withinRightEdge: panelRect.right <= width,
				}, {
					shown: true,
					width: width - 8,
					withinLeftEdge: true,
					withinRightEdge: true,
				});
				widget.dispose();
			});
		});
	}

	test('hover panel expands after its viewport grows', () => {
		const content = document.createElement('div');
		content.style.cssText = 'width: 480px; max-width: none; height: 80px;';
		const item: IActionListItem<ITestActionItem> = {
			...action('active'),
			hover: { content, expandable: true, showIndicator: false, tabThroughPanel: true, getTabbableElements: () => [], contentOwnsPadding: true },
		};
		const widget = createActionListWidget(disposables, {
			items: [item],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});
		const popup = document.createElement('div');
		popup.style.cssText = 'position: fixed; top: 40px; left: 8px; width: 256px;';
		document.body.appendChild(popup);
		disposables.add({ dispose: () => popup.remove() });
		popup.appendChild(widget.domNode);
		widget.layout(24, 240);
		withWindowInnerWidth(320, () => {
			widget.focus();
			widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		});
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const narrowWidth = panel.getBoundingClientRect().width;
		withWindowInnerWidth(640, () => {
			widget.updateItems([item], undefined, { preserveHover: true });
		});

		assert.deepStrictEqual({
			narrowWidth,
			wideWidth: panel.getBoundingClientRect().width,
		}, {
			narrowWidth: 312,
			wideWidth: 368,
		});
	});

	test('hover resize restores its preferred width without changing focus', async () => {
		const content = document.createElement('div');
		content.style.cssText = 'width: 120px; height: 80px;';
		const control = document.createElement('button');
		control.textContent = 'Open';
		content.appendChild(control);
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('active'),
				hover: { content, expandable: true, showIndicator: false, tabThroughPanel: true, getTabbableElements: () => [control], contentOwnsPadding: true },
			}],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		control.focus();
		await settleLayout();

		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const preferredWidth = panel.getBoundingClientRect().width;
		panel.style.width = '80px';
		await settleLayout();
		const restoredWidth = panel.getBoundingClientRect().width;
		await settleLayout();

		assert.deepStrictEqual({
			restoredWidth,
			settledWidth: panel.getBoundingClientRect().width,
			focusRetained: document.activeElement === control,
		}, {
			restoredWidth: preferredWidth,
			settledWidth: preferredWidth,
			focusRetained: true,
		});
	});

	test('hover actions use the standard hover footer', () => {
		const content = document.createElement('div');
		content.textContent = 'Rich reference metadata';
		const runs: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('active'),
				hover: {
					content,
					expandable: true,
					showIndicator: false,
					tabThroughPanel: true,
					actions: [
						{ commandId: 'copy', label: 'Copy URL', run: () => runs.push('copy') },
						{ commandId: 'remove', label: 'Remove', run: () => runs.push('remove') },
					],
				},
			}],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

		const footer = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel > .hover-row.status-bar')!;
		const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
		const footerActions = footer.querySelector<HTMLElement>('.actions')!;
		const actions = [...footer.querySelectorAll<HTMLElement>('.action-container')];
		actions[1].click();
		const panelRect = panel.getBoundingClientRect();
		const footerRect = footerActions.getBoundingClientRect();
		const panelStyle = mainWindow.getComputedStyle(panel);
		const panelInnerEdges = {
			left: panelRect.left + parseFloat(panelStyle.borderLeftWidth),
			right: panelRect.right - parseFloat(panelStyle.borderRightWidth),
			bottom: panelRect.bottom - parseFloat(panelStyle.borderBottomWidth),
		};

		assert.deepStrictEqual({
			footerClassName: footer.className,
			actions: actions.map(action => action.textContent),
			panelPadding: panelStyle.padding,
			panelOverflow: panelStyle.overflow,
			footerFlush: {
				left: Math.abs(footerRect.left - panelInnerEdges.left) < 1,
				right: Math.abs(footerRect.right - panelInnerEdges.right) < 1,
				bottom: Math.abs(footerRect.bottom - panelInnerEdges.bottom) < 1,
			},
			runs,
		}, {
			footerClassName: 'hover-row status-bar',
			actions: ['Copy URL', 'Remove'],
			panelPadding: '4px',
			panelOverflow: 'hidden',
			footerFlush: {
				left: true,
				right: true,
				bottom: true,
			},
			runs: ['remove'],
		});
	});

	test('the initially focused row opens its interactive hover and tabs to the footer action', () => {
		const content = document.createElement('div');
		const runs: string[] = [];
		const widget = createActionListWidget(disposables, {
			items: [{
				...action('image'),
				hover: {
					content,
					expandable: true,
					showIndicator: false,
					tabThroughPanel: true,
					actions: [{ commandId: 'copyRelativePath', label: 'Copy relative path', run: () => runs.push('copy') }],
				},
			}],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});

		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const footerAction = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel .action-container')!;
		const arrowRightFocused = document.activeElement === footerAction;
		footerAction.click();
		footerAction.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		const reopenedFooterAction = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel .action-container')!;
		const tabFocused = document.activeElement === reopenedFooterAction;
		reopenedFooterAction.click();

		assert.deepStrictEqual({
			panelVisible: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')?.style.display !== 'none',
			arrowRightFocused,
			tabFocused,
			runs,
		}, {
			panelVisible: true,
			arrowRightFocused: true,
			tabFocused: true,
			runs: ['copy', 'copy'],
		});
	});

	test('refresh does not reopen a dismissed tab-through hover', () => {
		const content = document.createElement('div');
		const control = document.createElement('button');
		content.appendChild(control);
		const item = (): IActionListItem<ITestActionItem> => ({
			...action('active'),
			hover: { content, expandable: true, showIndicator: false, tabThroughPanel: true, getTabbableElements: () => [control], contentOwnsPadding: true },
		});
		const widget = createActionListWidget(disposables, {
			items: [item()],
			listOptions: { showFilter: false, reserveSubmenuSpace: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
		widget.updateItems([item()], undefined, { preserveHover: true });

		assert.deepStrictEqual({
			focused: widget.getFocusedElement()?.item?.id,
			panelVisible: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')?.style.display !== 'none',
		}, {
			focused: 'active',
			panelVisible: false,
		});
	});

	test('refresh disposes a rejected hover preservation candidate', () => {
		const currentContent = document.createElement('div');
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('active'), hover: { content: currentContent, expandable: true } }],
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		let disposeCount = 0;
		let descriptorDisposeCount = 0;
		const replacementContent = document.createElement('div');

		widget.updateItems([{
			...action('active'),
			hover: {
				content: () => replacementContent,
				disposeContent: content => {
					assert.strictEqual(content, replacementContent);
					disposeCount++;
				},
				disposable: { dispose: () => descriptorDisposeCount++ },
				expandable: true,
			},
		}], undefined, { preserveHover: true });

		assert.deepStrictEqual({
			disposeCount,
			descriptorDisposeCount,
			replacementConnected: replacementContent.isConnected,
		}, {
			disposeCount: 1,
			descriptorDisposeCount: 0,
			replacementConnected: false,
		});
	});

	test('refresh disposes a rejected hover candidate while preserving a submenu', () => {
		const currentContent = document.createElement('div');
		const submenuAction = toAction({ id: 'child', label: 'Child', run: () => { } });
		const widget = createActionListWidget(disposables, {
			items: [{ ...action('active'), hover: { content: currentContent }, submenuActions: [submenuAction] }],
			listOptions: { showFilter: false },
		});
		widget.focus();
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		let disposeCount = 0;
		const replacementContent = document.createElement('div');

		widget.updateItems([{
			...action('active'),
			hover: {
				content: () => replacementContent,
				disposeContent: content => {
					assert.strictEqual(content, replacementContent);
					disposeCount++;
				},
			},
			submenuActions: [submenuAction],
		}], undefined, { preserveHover: true });

		assert.deepStrictEqual({
			disposeCount,
			submenuVisible: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')?.style.display !== 'none',
		}, {
			disposeCount: 1,
			submenuVisible: true,
		});
	});

	for (const zoom of [1, 1.25]) {
		test(`refresh retains the live hover and its origin while the focused row moves at ${zoom} zoom`, async () => {
			const content = document.createElement('div');
			content.style.cssText = 'width: 120px; height: 80px;';
			const button = document.createElement('button');
			button.textContent = 'Pin Model';
			content.appendChild(button);
			const item = (id: string, label = id): IActionListItem<ITestActionItem> => ({
				...action(id), label, item: { id, checked: true },
				hover: { content: () => content, expandable: true, alignToParent: true, preserveVerticalPosition: true },
			});
			const others = ['one', 'two', 'three', 'four'].map(action);
			const widget = createActionListWidget(disposables, {
				items: [...others, item('model')],
				listOptions: { showFilter: false, persistentHover: true },
			});
			const popup = document.createElement('div');
			popup.className = 'action-widget';
			popup.style.cssText = `position: fixed; top: 80px; left: 40px; zoom: ${zoom};`;
			document.body.appendChild(popup);
			disposables.add({ dispose: () => popup.remove() });
			popup.appendChild(widget.domNode);
			widget.layout(160, 200);
			widget.showHoverForCheckedItem();
			await settleLayout();
			button.focus();
			const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
			const before = panel.getBoundingClientRect();
			widget.updateItems([item('model'), ...others], 'model', { preserveHover: true, animateItemMove: true });
			const moved = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row')).find(row => row.textContent === 'model')!;
			const animations = moved.getAnimations();
			const moveTiming = animations.map(animation => {
				const timing = animation.effect?.getTiming();
				return { duration: timing?.duration, easing: timing?.easing };
			});
			animations.forEach(animation => animation.finish());
			await settleLayout();
			const afterMove = panel.getBoundingClientRect();
			widget.updateItems([...others, item('model-fast', 'Fast Model')], 'model-fast', { preserveHover: true });
			await settleLayout();
			const afterVariant = panel.getBoundingClientRect();
			const stationary = (rect: DOMRect) => Math.abs(rect.x - before.x) < 1 && Math.abs(rect.y - before.y) < 1 && Math.abs(rect.width - before.width) < 1;

			assert.deepStrictEqual({
				samePanel: panel === widget.domNode.querySelector('.action-list-submenu-panel'),
				sameContent: panel.contains(content),
				focusPreserved: document.activeElement === button,
				stationaryAfterMove: stationary(afterMove),
				stationaryAfterVariant: stationary(afterVariant),
				focusedModel: widget.getFocusedElement()?.item?.id,
				panelLabel: panel.getAttribute('aria-label'),
				moveTiming,
			}, {
				samePanel: true,
				sameContent: true,
				focusPreserved: true,
				stationaryAfterMove: true,
				stationaryAfterVariant: true,
				focusedModel: 'model-fast',
				panelLabel: 'Fast Model',
				moveTiming: mainWindow.matchMedia('(prefers-reduced-motion: reduce)').matches ? [] : [{ duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }],
			});
		});
	}

	test('preserving a hover reveals its row in a collapsed section without reporting a user toggle', () => {
		const content = document.createElement('button');
		content.textContent = 'Unpin Model';
		const item: IActionListItem<ITestActionItem> = {
			...action('model'), item: { id: 'model', checked: true }, hover: { content, expandable: true, preserveVerticalPosition: true },
		};
		const toggles: boolean[] = [];
		const widget = createActionListWidget(disposables, {
			items: [item],
			listOptions: { showFilter: false, persistentHover: true, collapsedByDefault: new Set(['other']), onDidToggleSection: (_, collapsed) => toggles.push(collapsed) },
		});
		widget.showHoverForCheckedItem();
		content.focus();
		widget.updateItems([action('first'), { ...item, section: 'other' }], 'model', { preserveHover: true });

		assert.deepStrictEqual({
			rows: getVisibleRowText(widget),
			toggles,
			focused: widget.getFocusedElement()?.item?.id,
			buttonFocused: document.activeElement === content,
			panelVisible: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')?.style.display !== 'none',
		}, { rows: ['first', 'model'], toggles: [], focused: 'model', buttonFocused: true, panelVisible: true });
	});

	test('a removed hover is not retained by an item with the same id but different content', () => {
		const content = document.createElement('button');
		content.textContent = 'Configure';
		const item: IActionListItem<ITestActionItem> = {
			...action('model'), item: { id: 'model', checked: true }, hover: { content, expandable: true },
		};
		const widget = createActionListWidget(disposables, { items: [item], listOptions: { showFilter: false, persistentHover: true } });
		widget.showHoverForCheckedItem();
		content.focus();
		widget.updateItems([{ ...item, hover: undefined }], undefined, { preserveHover: true });
		assert.deepStrictEqual({
			contentConnected: content.isConnected,
			panelHidden: widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')?.style.display === 'none',
		}, { contentConnected: false, panelHidden: true });
	});

	for (const side of ['left', 'right']) {
		for (const zoom of [1, 1.25]) {
			test(`hover aligns with the outer ${side} border at ${zoom} zoom`, () => {
				const content = document.createElement('div');
				content.textContent = 'Model details';
				content.style.cssText = 'width: 120px; height: 80px;';
				const widget = createActionListWidget(disposables, {
					items: [{ ...action('active'), item: { id: 'active', checked: true }, hover: { content, alignToParent: true } }],
					listOptions: { showFilter: false },
				});
				const popup = document.createElement('div');
				popup.className = 'action-widget';
				popup.style.cssText = `position: fixed; top: 120px; left: ${side === 'left' ? (mainWindow.innerWidth - 320) / zoom : 0}px; width: 240px; padding: 8px; zoom: ${zoom};`;
				document.body.appendChild(popup);
				disposables.add({ dispose: () => popup.remove() });
				popup.appendChild(widget.domNode);
				widget.focus();
				const focusedElement = document.activeElement;

				widget.showHoverForCheckedItem();

				const panel = widget.domNode.querySelector<HTMLElement>('.action-list-submenu-panel')!;
				const parentBounds = popup.getBoundingClientRect();
				const panelBounds = panel.getBoundingClientRect();
				const gap = side === 'left' ? parentBounds.left - panelBounds.right : panelBounds.left - parentBounds.right;
				assert.deepStrictEqual({
					shown: panel.style.display !== 'none',
					aligned: Math.abs(gap) < 1,
					focusPreserved: document.activeElement === focusedElement,
				}, { shown: true, aligned: true, focusPreserved: true });
			});
		}
	}

	test('consumes initial focus before later filtering and refocusing', () => {
		const widget = createActionListWidget(disposables, {
			items: [action('match-first'), action('match-initial'), action('other')],
			listOptions: { initialFocusItemId: 'match-initial' },
		});

		widget.focus();
		widget.focusPrevious();
		typeFilter(widget, 'match');
		widget.focus();

		assert.strictEqual(widget.getFocusedElement()?.item?.id, 'match-first');
	});

	test('action item icons remain decorative when hidden and shown again', () => {
		const item: IActionListItem<ITestActionItem> = {
			...action('branch-item'),
			group: { title: 'Branches', icon: Codicon.gitBranch },
			submenuActions: [toAction({ id: 'action', label: 'Action', run: () => { } })],
		};
		const widget = createActionListWidget(disposables, {
			items: [item],
			listOptions: { showFilter: false },
		});

		const readIcons = () => {
			const icon = widget.domNode.querySelector<HTMLElement>('.monaco-list-row > .codicon:not(.action-list-submenu-indicator)');
			const submenuIndicator = widget.domNode.querySelector<HTMLElement>('.monaco-list-row .action-list-submenu-indicator');
			return {
				icon: icon?.getAttribute('aria-hidden'),
				iconDisplay: icon?.style.display,
				submenuIndicator: submenuIndicator?.getAttribute('aria-hidden'),
			};
		};

		const visible = readIcons();
		widget.updateItems([{ ...item, hideIcon: true }]);
		const hidden = readIcons();
		widget.updateItems([{ ...item, hideIcon: false }]);

		assert.deepStrictEqual({ visible, hidden, shownAgain: readIcons() }, {
			visible: { icon: 'true', iconDisplay: '', submenuIndicator: 'true' },
			hidden: { icon: 'true', iconDisplay: 'none', submenuIndicator: 'true' },
			shownAgain: { icon: 'true', iconDisplay: '', submenuIndicator: 'true' },
		});
	});

});
