/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';

test('paints read-only RFB frames, disconnects, and opens a fresh sample without network access', async t => {
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage();
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	page.on('request', request => {
		if (!request.url().startsWith('file:') && !request.url().startsWith('data:')) {
			errors.push(`Unexpected request: ${request.url()}`);
		}
	});
	page.on('websocket', () => errors.push('Unexpected WebSocket'));
	await page.goto(new URL('./out/index.html', import.meta.url).href);
	const canvas = page.locator('#screen canvas');
	const pixel = () => canvas.evaluate(el => {
		const context = el instanceof HTMLCanvasElement && el.getContext('2d');
		if (!context) {
			throw new Error('Expected the desktop framebuffer.');
		}
		return [...context.getImageData(0, 0, 1, 1).data];
	});
	await expect.poll(pixel).toEqual([32, 64, 96, 255]);
	await canvas.click({ force: true });
	await page.keyboard.press('A');
	await page.getByRole('button', { name: 'Advance Sample Frame' }).click();
	await expect.poll(pixel).toEqual([48, 96, 72, 255]);
	await page.getByRole('button', { name: 'Disconnect Sample' }).click();
	await expect(page.getByRole('status')).toHaveText('Sample disconnected.');
	await expect(canvas).toHaveCount(0);
	await page.getByRole('button', { name: 'Connect Sample', exact: true }).click();
	await expect.poll(pixel).toEqual([32, 64, 96, 255]);
	assert.deepEqual(errors, []);
});
