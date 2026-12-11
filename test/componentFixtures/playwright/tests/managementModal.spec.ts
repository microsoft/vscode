/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from '@playwright/test';
import { openFixture } from './utils.js';

test('cancelling a form closes it without a cancellation listener', async ({ page }) => {
	await openFixture(page, 'managementModal/DraftForm/Dark', '.management-modal-panel-layer.form');
	const form = page.locator('.management-modal-panel-layer.form');
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(form).toBeHidden();
	await expect(page.getByRole('button', { name: 'Close Details' })).toBeVisible();
});

test('focus returns to uncovered search when the selected details disappear', async ({ page }) => {
	await openFixture(page, 'managementModal/DetailsOpen/Dark', '.management-modal-detail');
	const search = page.getByRole('textbox', { name: 'Search skills', includeHidden: true });
	await expect(page.locator('.management-modal-search')).toHaveAttribute('inert');
	await page.getByRole('button', { name: 'Close Details' }).focus();
	expect(await page.evaluate(() => document.hasFocus())).toBe(true);
	await search.evaluate((input: HTMLInputElement) => {
		input.value = 'no matching skills';
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await expect(search).toBeFocused();
});

test('segment radios respond to vertical arrow keys', async ({ page }) => {
	await openFixture(page, 'managementModal/Default/Dark', '.management-modal-segments');
	const all = page.getByRole('radio', { name: /All/ });
	const enabled = page.getByRole('radio', { name: /Enabled/ });
	await all.focus();
	expect(await page.evaluate(() => document.hasFocus())).toBe(true);
	await page.keyboard.press('ArrowDown');
	await expect(enabled).toBeFocused();
	await expect(enabled).toHaveAttribute('aria-checked', 'true');
	await page.keyboard.press('ArrowUp');
	await expect(all).toBeFocused();
	await expect(all).toHaveAttribute('aria-checked', 'true');
});

test('arrow keys and the tab stop skip the segments the details cover', async ({ page }) => {
	await openFixture(page, 'managementModal/DetailsOpen/Dark', '.management-modal-detail');
	const segment = (id: string) => page.locator(`.management-modal-segment[data-segment="${id}"]`);
	const widen = (width: string) => page.locator('.management-modal-segment').evaluateAll((elements, width) => elements.forEach(element => { (element as HTMLElement).style.width = width; }), width);
	await segment('all').focus();
	expect(await page.evaluate(() => document.hasFocus())).toBe(true);
	// Wider segments reach under the details: Disabled entirely and Enabled in part. The facet after them goes under too.
	await widen('250px');
	await expect(page.locator('.management-modal-facet')).toHaveAttribute('inert');
	await expect(segment('disabled')).toHaveAttribute('inert');
	await page.keyboard.press('ArrowLeft');
	await expect(segment('enabled')).toBeFocused();
	await expect(segment('enabled')).toHaveAttribute('aria-checked', 'true');
	await page.keyboard.press('ArrowRight');
	await expect(segment('all')).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(segment('enabled')).toBeFocused();
	// Wider still, they cover the checked segment too, which keeps focus until it moves on; then All has the tab stop.
	await widen('480px');
	await page.keyboard.press('Tab');
	await expect(segment('enabled')).toHaveAttribute('inert');
	await page.keyboard.press('Shift+Tab');
	await expect(segment('all')).toBeFocused();
	await page.keyboard.press('ArrowLeft');
	await expect(segment('all')).toBeFocused();
	await expect(segment('all')).toHaveAttribute('aria-checked', 'true');
});

test('a covered control keeps focus until focus leaves the widget', async ({ page }) => {
	await openFixture(page, 'managementModal/DetailsOpen/Dark', '.management-modal-detail');
	const disabled = page.locator('.management-modal-segment[data-segment="disabled"]');
	await disabled.focus();
	expect(await page.evaluate(() => document.hasFocus())).toBe(true);
	await page.locator('.management-modal-segment').evaluateAll(elements => elements.forEach(element => { (element as HTMLElement).style.width = '250px'; }));
	await expect(page.locator('.management-modal-facet')).toHaveAttribute('inert');
	await expect(disabled).toBeFocused();
	await expect(disabled).not.toHaveAttribute('inert');
	await disabled.evaluate((element: HTMLElement) => element.blur());
	await expect(disabled).toHaveAttribute('inert');
});

test('arrow keys and the tab stop skip the page actions the details cover', async ({ page }) => {
	await openFixture(page, 'managementModal/DetailsOpen/Dark', '.management-modal-detail');
	const browse = page.locator('.management-modal-actions .action-label', { hasText: 'Browse Marketplace' });
	const create = page.locator('.management-modal-actions .action-label', { hasText: 'Create Skill' });
	const tabStops = () => page.locator('.management-modal-actions .action-label').evaluateAll(labels => labels.map(label => (label as HTMLElement).tabIndex));
	await page.getByRole('button', { name: 'Close Details' }).click();
	await browse.focus();
	expect(await page.evaluate(() => document.hasFocus())).toBe(true);
	await page.keyboard.press('Home');
	await page.keyboard.press('ArrowRight');
	await expect(create).toBeFocused();
	// Create Skill keeps the tab stop as focus moves on to the column headers.
	await page.keyboard.press('Tab');
	await expect(create).not.toBeFocused();
	expect(await tabStops()).toEqual([-1, 0]);
	// The first action grows out from under the details, and Create Skill stays under them as they open again.
	await page.locator('.management-modal-actions .action-item').first().evaluate((element: HTMLElement) => { element.style.minWidth = '420px'; });
	await page.locator('.management-modal-collection .monaco-list-row').first().click();
	await expect(page.locator('.management-modal-actions .action-item').nth(1)).toHaveAttribute('inert');
	await expect(page.locator('.management-modal-actions')).not.toHaveAttribute('inert');
	// Shift+Tab from the table reaches the action in view, past the column headers.
	await page.keyboard.press('Shift+Tab');
	await page.keyboard.press('Shift+Tab');
	await expect(browse).toBeFocused();
	for (const key of ['Home', 'ArrowRight', 'ArrowLeft', 'End']) {
		await page.keyboard.press(key);
		await expect(browse).toBeFocused();
	}
	// The tab stop stays on the action in view as arrow keys skip the covered one.
	expect(await tabStops()).toEqual([0, -1]);
	await page.keyboard.press('Tab');
	await expect(browse).not.toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(browse).toBeFocused();
});

test('keyboard users can enter and scroll text-only management details', async ({ page }) => {
	await openFixture(page, 'managementModal/DetailsOpen/Dark', '.management-modal-detail');
	const content = page.locator('.management-modal-detail-content');
	await content.evaluate(element => { element.textContent = 'Long details '.repeat(2000); });
	await expect(content).toHaveAttribute('tabindex', '0');
	const close = page.getByRole('button', { name: 'Close Details' });
	await close.focus();
	expect(await page.evaluate(() => document.hasFocus())).toBe(true);
	await page.keyboard.press('Tab');
	await expect(content).toBeFocused();
	await page.keyboard.press('PageDown');
	await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
	await content.evaluate(element => { element.textContent = 'Short details'; });
	await expect(content).toHaveAttribute('tabindex', '-1');
	await expect(content).toBeFocused();
	await content.evaluate(element => element.dispatchEvent(new FocusEvent('blur')));
	await expect(content).toHaveAttribute('tabindex', '-1');
	await expect(content).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(close).toBeFocused();
	await expect(content).not.toHaveAttribute('tabindex');
	await content.evaluate(element => { element.textContent = 'Long details '.repeat(2000); });
	await expect(content).toHaveAttribute('tabindex', '0');
	await content.click();
	expect(await content.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('none');
});
