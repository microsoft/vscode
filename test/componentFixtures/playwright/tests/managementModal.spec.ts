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
