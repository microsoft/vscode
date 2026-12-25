/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBannerItem } from '../../../../services/banner/browser/bannerService.js';
import { BannerPart } from '../../../../browser/parts/banner/bannerPart.js';
import { workbenchInstantiationService } from '../../workbenchTestServices.js';

suite('BannerPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createBanner() {
		const services = workbenchInstantiationService(undefined, store);
		const container = append(mainWindow.document.body, $('.part.banner'));
		store.add(toDisposable(() => container.remove()));
		const banner = store.add(services.createInstance(BannerPart));
		banner.create(container);
		return { banner, container };
	}

	function createBannerWithActions() {
		const { banner, container } = createBanner();
		banner.show({
			id: 'trust', icon: undefined, message: 'Restricted Mode',
			actions: [{ label: 'Manage', href: 'command:manage' }, { label: 'Learn More', href: 'command:learnMore' }]
		});
		const [manage, learnMore] = container.querySelectorAll('.message-actions-container a');
		return { banner, container, manage, learnMore };
	}

	function focusContainer(container: HTMLElement) {
		const relatedTarget = mainWindow.document.activeElement;
		container.focus();
		// Hidden Electron windows update activeElement without firing focus events.
		if (!mainWindow.document.hasFocus()) {
			container.dispatchEvent(new FocusEvent('focus', { relatedTarget }));
		}
	}

	test('returning focus from an action to the banner resets arrow navigation', () => {
		const { banner, container, manage } = createBannerWithActions();
		banner.focusNextAction();
		assert.strictEqual(mainWindow.document.activeElement, manage);

		focusContainer(container);
		assert.strictEqual(mainWindow.document.activeElement, container);

		banner.focusNextAction();
		assert.strictEqual(mainWindow.document.activeElement, manage);
	});

	test('returning focus from outside the banner restores the last action', () => {
		const { banner, container, learnMore } = createBannerWithActions();
		const outside = append(mainWindow.document.body, $('button'));
		store.add(toDisposable(() => outside.remove()));
		banner.focusNextAction();
		banner.focusNextAction();
		outside.focus();
		assert.strictEqual(mainWindow.document.activeElement, outside);

		focusContainer(container);
		assert.strictEqual(mainWindow.document.activeElement, learnMore);
	});

	test('updates same-id content and actions without accumulating old DOM or losing banner focus', () => {
		const { banner, container } = createBanner();
		const item: IBannerItem = { id: 'update', icon: undefined, message: 'Update required', actions: [{ label: 'Check for Updates', href: 'command:update.checkForUpdate' }], neutral: true };
		banner.show(item);
		banner.focusNextAction();
		banner.show({ ...item, message: 'New minimum version', actions: [{ label: 'Restart to Update', href: 'command:update.restartToUpdate' }] });
		const updated = {
			message: container.querySelector('.message-container')?.textContent,
			actions: [...container.querySelectorAll('.message-actions-container a')].map(link => link.textContent),
			focused: mainWindow.document.activeElement === container,
			neutral: container.classList.contains('neutral'),
			height: banner.minimumHeight,
		};
		banner.hide('update');
		assert.deepStrictEqual({ updated, remaining: container.childElementCount, height: banner.minimumHeight }, {
			updated: { message: 'New minimum version', actions: ['Restart to Update'], focused: true, neutral: true, height: 26 },
			remaining: 0,
			height: 0,
		});
	});

	test('preserves higher-priority notices and restores the latest pending banner after hide or close', () => {
		const { banner, container } = createBanner();
		let closed = 0;
		const trust: IBannerItem = { id: 'trust', icon: undefined, message: 'Restricted Mode' };
		const update: IBannerItem = { id: 'update', icon: undefined, message: 'Update required', priority: -1, onClose: () => closed++ };
		const messages: (string | null | undefined)[] = [];
		const capture = () => messages.push(container.querySelector('.message-container')?.textContent);
		banner.show(trust);
		banner.show(update);
		capture();
		banner.show({ ...update, message: 'Updated requirement' });
		capture();
		banner.hide('trust');
		capture();
		banner.show(trust);
		banner.hide('update');
		capture();
		banner.hide('trust');
		banner.show(update);
		container.querySelector<HTMLElement>('.action-label')?.click();
		capture();
		assert.deepStrictEqual({ messages, closed, height: banner.minimumHeight }, {
			messages: ['Restricted Mode', 'Restricted Mode', 'Updated requirement', 'Restricted Mode', undefined],
			closed: 1,
			height: 0,
		});
	});
});
