/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, Dimension } from '../../../../browser/dom.js';
import { IconSelectBox } from '../../../../browser/ui/icons/iconSelectBox.js';
import { unthemedInboxStyles } from '../../../../browser/ui/inputbox/inputBox.js';
import { mainWindow } from '../../../../browser/window.js';
import { Codicon } from '../../../../common/codicons.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('IconSelectBox', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const icons = [Codicon.add, Codicon.lightbulb, Codicon.vm, Codicon.repoForked, Codicon.gitPullRequest, Codicon.terminal, Codicon.beaker, Codicon.rocket];

	test('fixed gaps preserve cell alignment and keyboard columns at different widths', () => {
		const host = append(mainWindow.document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const box = disposables.add(new IconSelectBox({
			icons: [...icons, Codicon.folder, Codicon.cloud],
			inputBoxStyles: unthemedInboxStyles,
			iconSize: 32, iconGap: 4, fixedIconGap: true,
		}));
		append(host, box.domNode);
		const grid = box.domNode.querySelector<HTMLElement>('[role="listbox"]')!;
		const geometry = (width: number) => {
			box.layout(new Dimension(width, 260));
			grid.focus();
			box.focusFirst();
			box.focusNextRow();
			const cells = Array.from(grid.querySelectorAll<HTMLElement>('[role="option"]'));
			const bounds = cells.map(cell => cell.getBoundingClientRect());
			return {
				gap: bounds[1].left - bounds[0].right,
				inset: bounds[0].left - grid.getBoundingClientRect().left,
				secondRow: cells.findIndex(cell => cell.offsetTop > cells[0].offsetTop),
				focused: box.getFocus()[0],
			};
		};
		assert.deepStrictEqual([geometry(354), geometry(364)], [
			{ gap: 4, inset: 2, secondRow: 9, focused: 9 },
			{ gap: 4, inset: 2, secondRow: 9, focused: 9 },
		]);
	});

	test('optional grouped hovers replace native titles and follow filtered option lifetimes', () => {
		const registrations: { label: string | undefined; group: string | undefined; disposed: boolean }[] = [];
		const box = disposables.add(new IconSelectBox({
			icons,
			inputBoxStyles: unthemedInboxStyles,
			hoverLifecycleOptions: { groupId: 'icon-group' },
			hoverDelegate: {
				setupDelayedHover(target, options, lifecycle) {
					const hover = typeof options === 'function' ? options() : options;
					const record = { label: typeof hover.content === 'string' ? hover.content : undefined, group: lifecycle?.groupId, disposed: false };
					registrations.push(record);
					return toDisposable(() => record.disposed = true);
				},
			},
		}));
		const nativeTitles = [...box.domNode.querySelectorAll<HTMLElement>('[role="option"]')].map(element => element.title);
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		input.value = 'rocket';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		const afterFilter = registrations.map(record => ({ ...record }));
		box.dispose();
		const native = disposables.add(new IconSelectBox({ icons: [Codicon.rocket], inputBoxStyles: unthemedInboxStyles }));
		assert.deepStrictEqual({ nativeTitles, afterFilter, allDisposed: registrations.every(record => record.disposed), defaultTitle: native.domNode.querySelector<HTMLElement>('[role="option"]')!.title }, {
			nativeTitles: icons.map(() => ''),
			afterFilter: [...icons.map(icon => ({ label: `Icon name: ${icon.id}`, group: 'icon-group', disposed: true })), { label: 'Icon name: rocket', group: 'icon-group', disposed: false }],
			allDisposed: true, defaultTitle: 'rocket',
		});
	});

	function setup(options?: { iconGap?: number; getIconSearchTerms?: (icon: typeof icons[number]) => readonly string[] | undefined }) {
		const host = append(mainWindow.document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const box = disposables.add(new IconSelectBox({ icons, inputBoxStyles: unthemedInboxStyles, ...options }));
		append(host, box.domNode);
		box.layout(new Dimension(150, 260));
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		const grid = box.domNode.querySelector<HTMLElement>('[role="listbox"]')!;
		box.focus();
		const search = (value: string) => {
			input.value = value;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		};
		return { box, input, grid, search };
	}

	test('spaced icons keep vertical navigation aligned with rendered rows after resizing', () => {
		const { box, grid } = setup({ iconGap: 8 });
		const columns = (width: number) => {
			box.layout(new Dimension(width, 260));
			grid.focus();
			box.focusFirst();
			box.focusNextRow();
			const options = Array.from(grid.querySelectorAll<HTMLElement>('[role="option"]'));
			const secondRow = options.findIndex(option => option.offsetTop > options[0].offsetTop);
			const first = options[0].getBoundingClientRect();
			const second = options[1].getBoundingClientRect();
			const below = options[secondRow].getBoundingClientRect();
			return { focused: box.getFocus()[0], secondRow, horizontalGap: second.left - first.right, verticalGap: below.top - first.bottom };
		};
		assert.deepStrictEqual([columns(150), columns(100), columns(150)], [
			{ focused: 2, secondRow: 2, horizontalGap: 24, verticalGap: 8 },
			{ focused: 1, secondRow: 1, horizontalGap: -36, verticalGap: 8 },
			{ focused: 2, secondRow: 2, horizontalGap: 24, verticalGap: 8 },
		]);
	});

	test('spaced icons keep room for an outer focus ring when revealing the first and last rows', () => {
		const { box, grid } = setup({ iconGap: 8 });
		box.layout(new Dimension(150, 160));
		const visible = () => {
			const option = grid.querySelector<HTMLElement>('.focused')!.getBoundingClientRect();
			const viewport = grid.getBoundingClientRect();
			return option.top - viewport.top >= 4 && viewport.bottom - option.bottom >= 4;
		};
		box.focusLast();
		const last = visible();
		box.focusFirst();
		assert.deepStrictEqual({ last, first: visible() }, { last: true, first: true });
	});

	test('search and grid expose the same labelled active option', () => {
		const { box, input, grid } = setup();
		const first = grid.querySelector<HTMLElement>('.focused')!;
		const initial = {
			activeElement: mainWindow.document.activeElement === input,
			inputActive: input.getAttribute('aria-activedescendant'),
			gridActive: grid.getAttribute('aria-activedescendant'),
			selected: first.ariaSelected,
		};
		box.focusNextRow();
		box.focusNext();
		const option = grid.querySelector<HTMLElement>('.focused')!;
		assert.deepStrictEqual({
			initial,
			role: option.role,
			label: option.ariaLabel,
			selected: option.ariaSelected,
			inputPopup: input.ariaHasPopup,
			inputActive: input.getAttribute('aria-activedescendant'),
			gridActive: grid.getAttribute('aria-activedescendant'),
			activeElement: mainWindow.document.activeElement === grid,
		}, {
			initial: {
				activeElement: true,
				inputActive: first.id,
				gridActive: first.id,
				selected: 'true',
			},
			role: 'option',
			label: icons[1].id,
			selected: 'true',
			inputPopup: 'listbox',
			inputActive: option.id,
			gridActive: option.id,
			activeElement: true,
		});
	});

	test('Down enters the grid, vertical navigation keeps columns, and Up returns to search', () => {
		const { box, input, grid } = setup();
		box.focusNextRow();
		const entered = { focus: box.getFocus(), grid: mainWindow.document.activeElement === grid };
		const positions: number[] = [];
		for (const move of [() => box.focusNextRow(), () => box.focusNext(), () => box.focusNextRow(), () => box.focusNextRow(), () => box.focusPreviousRow(), () => box.focusPreviousRow()]) {
			move();
			positions.push(box.getFocus()[0]);
		}
		box.focusPreviousRow();
		assert.deepStrictEqual({
			entered,
			positions,
			returnedToSearch: mainWindow.document.activeElement === input,
			focus: box.getFocus(),
			inputActive: input.getAttribute('aria-activedescendant'),
			gridActive: grid.getAttribute('aria-activedescendant'),
		}, {
			entered: { focus: [0], grid: true },
			positions: [3, 4, 7, 7, 4, 1],
			returnedToSearch: true,
			focus: [1],
			inputActive: `${box.domId}_icons_1`,
			gridActive: `${box.domId}_icons_1`,
		});
	});

	test('first, last, and horizontal navigation stop at grid boundaries', () => {
		const { box } = setup();
		box.focusFirst();
		box.focusPrevious();
		const first = box.getFocus();
		box.focusLast();
		box.focusNext();
		assert.deepStrictEqual({ first, last: box.getFocus() }, { first: [0], last: [7] });
	});

	test('empty search results clear stale options and remain safe to navigate', () => {
		const { box, input, grid, search } = setup();
		search('no matching icon');
		box.focusNext();
		box.focusPrevious();
		box.focusNextRow();
		box.focusPreviousRow();
		box.focusFirst();
		box.focusLast();
		const empty = {
			options: grid.querySelectorAll('[role="option"]').length,
			focus: box.getFocus(),
			icon: box.getFocusedIcon(),
			inputActive: input.getAttribute('aria-activedescendant'),
			gridActive: grid.getAttribute('aria-activedescendant'),
			message: grid.querySelector('.icon-no-results')?.textContent,
		};
		search('rocket');
		assert.deepStrictEqual({ empty, recovered: box.getFocusedIcon()?.id }, {
			empty: { options: 0, focus: [], icon: undefined, inputActive: null, gridActive: null, message: 'No results' },
			recovered: 'rocket',
		});
	});

	test('filtering reapplies grid geometry to newly rendered options', () => {
		const { grid, search } = setup();
		search('rocket');
		search('');
		assert.deepStrictEqual([...grid.querySelectorAll<HTMLElement>('.icon-container')].map(option => option.style.marginRight), icons.map(() => '4px'));
	});

	test('the grid owns arrow and selection keys without leaking them to the host', () => {
		const { box, input, grid } = setup();
		const leaked: string[] = [];
		disposables.add(toDisposable(() => box.domNode.parentElement?.removeEventListener('keydown', hostKey)));
		const hostKey = (event: KeyboardEvent) => leaked.push(event.key);
		box.domNode.parentElement!.addEventListener('keydown', hostKey);
		const press = (target: HTMLElement, key: string, keyCode: number) => target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
		press(input, 'ArrowDown', 40);
		press(grid, 'ArrowRight', 39);
		const moved = box.getFocus();
		let selected: string | undefined;
		disposables.add(box.onDidSelect(icon => selected = icon.id));
		press(grid, 'Enter', 13);
		press(grid, 'Tab', 9);
		press(grid, 'Escape', 27);
		assert.deepStrictEqual({ moved, selected, leaked }, { moved: [1], selected: 'lightbulb', leaked: ['Tab', 'Escape'] });
	});

	test('search cursor keys retain native editing without leaking to the host picker', () => {
		const { box, input } = setup();
		const leaked: string[] = [];
		const hostKey = (event: KeyboardEvent) => leaked.push(event.key);
		box.domNode.parentElement!.addEventListener('keydown', hostKey);
		disposables.add(toDisposable(() => box.domNode.parentElement?.removeEventListener('keydown', hostKey)));
		const modifiers: KeyboardEventInit[] = [{}, { ctrlKey: true }, { shiftKey: true }, { ctrlKey: true, shiftKey: true }, { metaKey: true }, { metaKey: true, shiftKey: true }, { altKey: true }];
		const prevented = modifiers.flatMap(modifier => ([['ArrowLeft', 37], ['ArrowRight', 39], ['Home', 36], ['End', 35]] as const).map(([key, keyCode]) => {
			const event = new KeyboardEvent('keydown', { ...modifier, key, keyCode, bubbles: true, cancelable: true });
			input.dispatchEvent(event);
			return event.defaultPrevented;
		}));
		assert.deepStrictEqual({ prevented, leaked, focus: box.getFocus() }, { prevented: modifiers.flatMap(() => [false, false, false, false]), leaked: [], focus: [0] });
	});

	test('focusing the grid preserves the initial selected option', () => {
		const { box, grid } = setup();
		grid.focus();
		const initial = {
			gridFocused: mainWindow.document.activeElement === grid,
			focus: box.getFocus(),
			active: grid.getAttribute('aria-activedescendant'),
		};
		grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true }));
		assert.deepStrictEqual({ initial, focus: box.getFocus() }, {
			initial: {
				gridFocused: true,
				focus: [0],
				active: `${box.domId}_icons_0`,
			},
			focus: [1],
		});
	});

	test('text options lead the filtered icons, count in the option positions and select through their own event', () => {
		const host = append(mainWindow.document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const box = disposables.add(new IconSelectBox({
			icons,
			inputBoxStyles: unthemedInboxStyles,
			getTextItems: (filter, current) => {
				const text = filter === 'ke' ? '★' : !filter ? current : undefined;
				return text ? [{ text, label: `Text: ${text}` }] : [];
			},
		}));
		append(host, box.domNode);
		box.layout(new Dimension(150, 260));
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		const selected: string[] = [];
		disposables.add(box.onDidSelect(icon => selected.push(icon.id)));
		disposables.add(box.onDidSelectText(item => selected.push(item.text)));
		const options = () => [...box.domNode.querySelectorAll<HTMLElement>('[role="option"]')].map(option => `${option.ariaLabel} ${option.getAttribute('aria-posinset')}/${option.getAttribute('aria-setsize')}${option.getAttribute('aria-current') ? ' current' : ''}`);
		input.value = 'ke';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		const filtered = { options: options(), glyph: box.domNode.querySelector('.focused .icon-select-text')?.textContent };
		box.domNode.querySelector<HTMLElement>('.focused')!.click();
		box.setFocus(1);
		box.domNode.querySelector<HTMLElement>('[role="listbox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		input.value = '';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		box.setCurrent('♥');
		assert.deepStrictEqual({ filtered, selected, current: options().slice(0, 2) }, {
			filtered: { options: ['Text: ★ 1/4', 'repo-forked 2/4', 'beaker 3/4', 'rocket 4/4'], glyph: '★' },
			selected: ['★', 'repo-forked'],
			current: ['Text: ♥ 1/9 current', 'add 2/9'],
		});
	});

	test('the leading icon comes first, before text options and the other icons, while it matches the search', () => {
		const box = disposables.add(new IconSelectBox({
			icons,
			inputBoxStyles: unthemedInboxStyles,
			leadingIconId: Codicon.rocket.id,
			getTextItems: () => [{ text: '★', label: 'Text: ★' }],
		}));
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		const options = (filter: string) => {
			input.value = filter;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			return [...box.domNode.querySelectorAll<HTMLElement>('[role="option"]')].slice(0, 3).map(option => option.ariaLabel);
		};
		assert.deepStrictEqual({ all: options(''), filtered: options('be') }, {
			all: ['rocket', 'Text: ★', 'add'],
			filtered: ['Text: ★', 'beaker'],
		});
	});

	test('additional search terms filter icons', () => {
		const { box, input, grid, search } = setup({ getIconSearchTerms: icon => icon.id === 'rocket' ? ['space flight'] : undefined });
		search('SPACE flight');
		assert.deepStrictEqual({
			options: [...grid.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.ariaLabel),
			active: input.getAttribute('aria-activedescendant'),
		}, { options: ['rocket'], active: `${box.domId}_icons_0` });
		search('not present');
		assert.strictEqual(grid.querySelectorAll('[role="option"]').length, 0);
		search('');
		assert.strictEqual(grid.querySelectorAll('[role="option"]').length, icons.length);
	});

	test('additional search terms are opt-in', () => {
		const { grid, search } = setup();
		search('space flight');
		assert.strictEqual(grid.querySelectorAll('[role="option"]').length, 0);
	});

	test('icon selection uses its own neutral colors without overriding Quick Input tokens', () => {
		const { box, grid } = setup();
		for (const [name, value] of [
			['quickInputList-focusBackground', '#0000ff'],
			['quickInputList-focusForeground', '#ffffff'],
			['list-inactiveSelectionBackground', '#dddddd'],
			['list-inactiveSelectionForeground', '#111111'],
		]) {
			box.domNode.style.setProperty(`--vscode-${name}`, value);
		}
		const colors = () => {
			const style = mainWindow.getComputedStyle(grid.querySelector<HTMLElement>('.focused')!);
			return { background: style.backgroundColor, foreground: style.color };
		};
		const searching = colors();
		box.focusNextRow();
		assert.deepStrictEqual({
			searching,
			navigating: colors(),
			quickInputBackground: mainWindow.getComputedStyle(grid).getPropertyValue('--vscode-quickInputList-focusBackground'),
		}, {
			searching: { background: 'rgb(221, 221, 221)', foreground: 'rgb(17, 17, 17)' },
			navigating: { background: 'rgb(221, 221, 221)', foreground: 'rgb(17, 17, 17)' },
			quickInputBackground: '#0000ff',
		});
	});
});
