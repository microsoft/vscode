/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect } from '@playwright/test';
import { openFixture } from './utils.js';

test.describe('Image Carousel', () => {

	test('the mobile viewer keeps forward and backward Tab on the current slide and closes on browser Back', async ({ page }) => {
		await openFixture(page, 'sessions/mobile/mobileImageViewer/Media/Dark', 'button:has-text("Open media")');
		const opener = page.getByRole('button', { name: 'Open media' });
		await opener.click();
		const viewer = page.getByRole('dialog', { name: 'Media' });
		const back = viewer.getByRole('button', { name: 'Back' });
		await expect(back).toBeFocused();
		for (const key of ['Tab', 'Shift+Tab']) {
			await page.keyboard.press(key);
			await expect(back).toBeFocused();
		}

		await page.keyboard.press('ArrowRight');
		await expect(viewer.getByRole('group', { name: 'Video' })).toBeInViewport({ ratio: 0.99 });
		const video = viewer.locator('video');
		await expect.poll(() => video.evaluate(element => element instanceof HTMLVideoElement && element.readyState >= element.HAVE_METADATA)).toBe(true);
		for (const key of ['Tab', 'Shift+Tab']) {
			await page.keyboard.press(key);
			await expect(video).toBeFocused();
			await page.keyboard.press('ArrowLeft');
			await page.keyboard.press('ArrowRight');
			await expect(video).toBeFocused();
			await expect(viewer.getByRole('group', { name: 'Video' })).toBeInViewport({ ratio: 0.99 });
			// Native playback controls are separate Tab stops but report their video as the document's focused element.
			for (let i = 0; i < 20 && await video.evaluate(element => element === element.ownerDocument.activeElement); i++) {
				await page.keyboard.press(key);
			}
			await expect(back).toBeFocused();
		}
		await page.evaluate(() => history.back());
		await expect(viewer).toHaveCount(0);
		await expect(opener).toBeFocused();
	});

	test('the mobile viewer lets keyboard users scroll an overflowing caption but skips captions that fit', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 280 });
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await openFixture(page, 'sessions/mobile/mobileImageViewer/Media/Dark', 'button:has-text("Open media")');
		await page.getByRole('button', { name: 'Open media' }).click();
		const viewer = page.getByRole('dialog', { name: 'Media' });
		const back = viewer.getByRole('button', { name: 'Back' });
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('ArrowRight');
		const caption = viewer.getByRole('region', { name: 'Caption' });
		await expect(caption).toHaveAttribute('tabindex', '0');
		await page.keyboard.press('Tab');
		await expect(caption).toBeFocused();
		await page.keyboard.press('PageDown');
		await expect.poll(() => caption.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await page.keyboard.press('Tab');
		await expect(back).toBeFocused();

		await page.setViewportSize({ width: 390, height: 844 });
		await expect(caption).toHaveCount(0);
		await page.keyboard.press('Tab');
		await expect(back).toBeFocused();
	});

	test('clicking next arrow advances to the next image', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSection/Dark');

		const counter = page.locator('.image-counter');
		await expect(counter).toHaveText('1 / 5');

		const nextBtn = page.locator('button.next-arrow');
		await nextBtn.click();

		await expect(counter).toHaveText('2 / 5');
	});

	test('clicking previous arrow goes back', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSectionMiddleImage/Dark');

		const counter = page.locator('.image-counter');
		// Starts at image 3 (index 2)
		await expect(counter).toHaveText('3 / 5');

		const prevBtn = page.locator('button.prev-arrow');
		await prevBtn.click();

		await expect(counter).toHaveText('2 / 5');
	});

	test('previous button is disabled on first image', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSection/Dark');

		const prevBtn = page.locator('button.prev-arrow');
		await expect(prevBtn).toBeDisabled();

		const nextBtn = page.locator('button.next-arrow');
		await expect(nextBtn).toBeEnabled();
	});

	test('next button is disabled on last image', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSection/Dark');

		const nextBtn = page.locator('button.next-arrow');

		// Click through to the last image (5 images, need 4 clicks)
		for (let i = 0; i < 4; i++) {
			await nextBtn.click();
		}

		await expect(nextBtn).toBeDisabled();

		const counter = page.locator('.image-counter');
		await expect(counter).toHaveText('5 / 5');
	});

	test('caption updates when navigating', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSection/Dark');

		const caption = page.locator('.caption-text');
		// First image: "A red image"
		await expect(caption).toHaveText('A red image');

		await page.locator('button.next-arrow').click();
		// Second image: "A green image"
		await expect(caption).toHaveText('A green image');

		await page.locator('button.next-arrow').click();
		// Third image has no caption — element should be hidden
		await expect(caption).toBeHidden();
	});

	test('clicking a thumbnail selects that image', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSection/Dark');

		const thumbnails = page.locator('button.thumbnail');
		const counter = page.locator('.image-counter');

		// Click the third thumbnail
		await thumbnails.nth(2).click();
		await expect(counter).toHaveText('3 / 5');

		// The clicked thumbnail should be active
		await expect(thumbnails.nth(2)).toHaveClass(/active/);
	});

	test('keyboard left/right arrow navigation works', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleSection/Dark');

		const counter = page.locator('.image-counter');
		await expect(counter).toHaveText('1 / 5');

		// Focus the slideshow container for keyboard events
		await page.locator('.slideshow-container').focus();

		await page.keyboard.press('ArrowRight');
		await expect(counter).toHaveText('2 / 5');

		await page.keyboard.press('ArrowRight');
		await expect(counter).toHaveText('3 / 5');

		await page.keyboard.press('ArrowLeft');
		await expect(counter).toHaveText('2 / 5');
	});

	test('single image carousel disables both nav buttons', async ({ page }) => {
		await openFixture(page, 'imageCarousel/imageCarousel/SingleImage/Dark');

		const prevBtn = page.locator('button.prev-arrow');
		const nextBtn = page.locator('button.next-arrow');

		await expect(prevBtn).toBeDisabled();
		await expect(nextBtn).toBeDisabled();

		const counter = page.locator('.image-counter');
		await expect(counter).toHaveText('1 / 1');
	});
});
