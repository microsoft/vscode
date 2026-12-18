/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Describes the rows a tree renders, in order, the way a screen reader announces them: indented by their
 * `aria-level`, with their label, their `aria-posinset` and `aria-setsize`, whether they're expanded or collapsed,
 * and whether they're focused or selected. The tree computes all of these from its model, so the description shows
 * whether what the tree renders matches its model.
 */
export function describeRenderedRows(container: HTMLElement): string[] {
	const rows = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')];
	rows.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index));

	return rows.map(row => {
		const expanded = row.getAttribute('aria-expanded');
		const states = [
			expanded === 'true' ? 'expanded' : expanded === 'false' ? 'collapsed' : undefined,
			row.classList.contains('focused') ? 'focused' : undefined,
			row.classList.contains('selected') ? 'selected' : undefined,
		].filter(state => state !== undefined);
		const indent = '  '.repeat(Number(row.getAttribute('aria-level')) - 1);
		const label = row.querySelector('.monaco-tl-contents')!.textContent;
		return [`${indent}${label} ${row.getAttribute('aria-posinset')}/${row.getAttribute('aria-setsize')}`, ...states].join(' ');
	});
}

/**
 * Clicks an element the way the mouse does, which the tree handles on mouse down and on click.
 */
export function clickElement(element: HTMLElement, ctrlKey = false, altKey = false): void {
	element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ctrlKey, altKey, button: 0 }));
	element.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey, altKey, button: 0 }));
}

/**
 * Dispatches a key down event, with the legacy `keyCode` that the keyboard handling of the tree reads.
 */
export function dispatchKeydown(element: HTMLElement, key: string, code: string, keyCode: number, altKey = false): void {
	const keyboardEvent = new KeyboardEvent('keydown', { bubbles: true, key, code, altKey });
	Object.defineProperty(keyboardEvent, 'keyCode', { get: () => keyCode });
	element.dispatchEvent(keyboardEvent);
}
