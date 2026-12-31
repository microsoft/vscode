/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { sharedMutationObserver } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IOpenImageCarouselCollectionArgs } from '../../../../../workbench/contrib/imageCarousel/browser/imageCarouselCommand.js';
import { MobileImageViewer, MobileOpenImageCarouselAction } from '../../browser/mobileImageViewer.js';

suite('MobileImageViewer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let container: HTMLElement;

	setup(() => {
		container = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(container);
	});

	teardown(() => {
		container.remove();
	});

	const args: IOpenImageCarouselCollectionArgs = {
		collection: {
			id: 'collection',
			title: 'Chat Images',
			sections: [{
				title: 'Turn 1',
				images: [
					{ id: 'a', name: 'first.svg', mimeType: 'image/svg+xml', data: VSBuffer.fromString('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>') },
					{ id: 'b', name: 'second.png', mimeType: 'image/png', uri: URI.file('/missing.png'), caption: 'A caption' },
					{ id: 'c', name: 'corrupt.png', mimeType: 'image/png', data: VSBuffer.wrap(new Uint8Array([1])) },
				],
			}],
		},
		startIndex: 1,
	};

	function snapshot() {
		const overlay = container.querySelector('.mobile-image-viewer');
		return overlay ? {
			label: overlay.getAttribute('aria-label'),
			title: overlay.querySelector('.mobile-overlay-header-title')?.textContent,
			position: overlay.querySelector('.mobile-overlay-header-subtitle')?.textContent,
			caption: overlay.classList.contains('no-caption') ? undefined : overlay.querySelector('.mobile-image-viewer-caption')?.textContent,
			slides: [...overlay.querySelectorAll('.mobile-image-viewer-slide')].map(slide => ({
				name: slide.getAttribute('aria-label'),
				hidden: slide.getAttribute('aria-hidden'),
				state: slide.classList.contains('error') ? 'error' : slide.classList.contains('loading') ? 'loading' : 'loaded',
			})),
		} : undefined;
	}

	async function waitForSlidesToSettle(): Promise<void> {
		const settled = () => !container.querySelector('.mobile-image-viewer-slide.loading');
		if (!settled()) {
			const listeners = store.add(new DisposableStore());
			const changes = sharedMutationObserver.observe(container, listeners, { subtree: true, attributes: true, attributeFilter: ['class'] });
			await Event.toPromise(Event.filter(changes, settled, listeners), listeners);
		}
	}

	test('replacing the viewer focuses the new Back button and restores the original opener on close', () => {
		const trigger = container.appendChild(mainWindow.document.createElement('button'));
		trigger.focus();
		const services = store.add(new TestInstantiationService());
		services.stub(ILayoutService, { mainContainer: container });
		services.stub(IFileService, {});
		const action = new MobileOpenImageCarouselAction();
		try {
			for (const name of ['first.png', 'second.png']) {
				action.run(services, { name, mimeType: 'image/png', data: new Uint8Array([1]) });
			}
			const back = container.querySelector<HTMLButtonElement>('.mobile-overlay-back-btn')!;
			const beforeClose = { viewers: container.querySelectorAll('.mobile-image-viewer').length, focused: mainWindow.document.activeElement === back };
			back.click();
			assert.deepStrictEqual({ beforeClose, focusRestored: mainWindow.document.activeElement === trigger }, {
				beforeClose: { viewers: 1, focused: true }, focusRestored: true,
			});
		} finally {
			container.querySelector<HTMLButtonElement>('.mobile-overlay-back-btn')?.click();
		}
	});

	test('opens on the requested image, reports read and decode errors, and closes on Escape', async () => {
		const viewer = store.add(new MobileImageViewer(container, args, async () => { throw new Error('not found'); }));
		let closed = 0;
		store.add(viewer.onDidDispose(() => closed++));
		await waitForSlidesToSettle();

		assert.deepStrictEqual(snapshot(), {
			label: 'Chat Images',
			title: 'second.png',
			position: '2 of 3',
			caption: 'A caption',
			slides: [
				{ name: 'first.svg', hidden: 'true', state: 'loaded' },
				{ name: 'second.png', hidden: 'false', state: 'error' },
				{ name: 'corrupt.png', hidden: 'true', state: 'error' },
			],
		});

		container.querySelector('.mobile-image-viewer')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

		assert.deepStrictEqual({ overlay: snapshot(), closed }, { overlay: undefined, closed: 1 });
	});

	for (const direction of ['ltr', 'rtl']) {
		test(`${direction}: opens at the requested offset and pages immediately on consecutive arrow keys`, () => {
			container.dir = direction;
			container.style.cssText = 'width: 390px; height: 640px; contain: layout;';
			const viewer = store.add(new MobileImageViewer(container, args, async () => { throw new Error('not found'); }));
			const track = container.querySelector<HTMLElement>('.mobile-image-viewer-track')!;
			const back = container.querySelector<HTMLButtonElement>('.mobile-overlay-back-btn')!;
			const position = () => [viewer.index, Math.abs(track.scrollLeft) / track.clientWidth];
			const positions = [position()];
			const [next, previous] = direction === 'rtl' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
			for (const key of [next, previous, previous]) {
				back.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
				positions.push(position());
			}
			assert.deepStrictEqual(positions, [[1, 1], [2, 2], [1, 1], [0, 0]]);
		});
	}

	test('shows an error when the browser cannot play the video', async () => {
		const video = { id: 'clip', name: 'clip.webm', mimeType: 'video/webm', data: VSBuffer.wrap(new Uint8Array([1])) };
		store.add(new MobileImageViewer(container, {
			collection: { id: 'clips', title: 'Videos', sections: [{ title: '', images: [video] }] }, startIndex: 0,
		}, async () => { throw new Error('Expected inline media'); }));
		await waitForSlidesToSettle();
		assert.strictEqual(container.querySelector('.mobile-image-viewer-error')?.textContent, 'Couldn\'t load clip.webm');
	});
});
