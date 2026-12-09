/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension, getWindow } from '../../../base/browser/dom.js';
import { Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { Severity } from '../../../platform/notification/common/notification.js';
import { NotificationsToasts } from '../../browser/parts/notifications/notificationsToasts.js';
import { NotificationsModel, NotificationsPosition, NotificationsSettings } from '../../common/notifications.js';
import { workbenchInstantiationService } from './workbenchTestServices.js';
import { DEFAULT_NOTIFICATION_ROW_HEIGHT, setNotificationRowHeight } from '../../browser/parts/notifications/notificationsViewer.js';

suite('NotificationsToasts', () => {

	suiteSetup(async () => {
		const warmupDisposables = new DisposableStore();
		try {
			const { model, toasts } = await createToasts(warmupDisposables);
			const toastVisible = Event.toPromise(toasts.onDidChangeVisibility);
			model.addNotification({ severity: Severity.Error, message: 'Warmup' });
			await toastVisible;
		} finally {
			warmupDisposables.dispose();
		}
	});

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT));

	async function createToasts(testDisposables: Pick<DisposableStore, 'add'> = disposables, sessions = false): Promise<{
		readonly container: HTMLElement;
		readonly model: NotificationsModel;
		readonly toasts: NotificationsToasts;
		readonly configuration: TestConfigurationService;
		readonly flushAnimationFrame: () => Promise<void>;
	}> {
		const container = document.createElement('div');
		container.classList.add('monaco-workbench');
		container.classList.toggle('agent-sessions-workbench', sessions);
		const targetWindow = getWindow(container);
		targetWindow.document.body.appendChild(container);
		testDisposables.add(toDisposable(() => container.remove()));

		const instantiationService = workbenchInstantiationService(undefined, testDisposables);
		const configuration = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configuration);
		const model = testDisposables.add(new NotificationsModel());
		testDisposables.add(toDisposable(() => {
			for (const notification of [...model.notifications]) {
				notification.close();
			}
		}));

		const toasts = testDisposables.add(instantiationService.createInstance(NotificationsToasts, container, model));
		// Avoid viewport-dependent hiding because these tests assert scheduled toast counts.
		toasts.layout(new Dimension(1024, Number.MAX_SAFE_INTEGER));
		await Promise.resolve();

		return {
			container,
			model,
			toasts,
			configuration,
			flushAnimationFrame: () => new Promise(resolve => targetWindow.requestAnimationFrame(() => resolve()))
		};
	}

	test('keeps the docked activity bar accessible and resizes toasts as its column changes', async () => {
		const { container, model, toasts, configuration, flushAnimationFrame } = await createToasts(disposables, true);
		container.classList.add('nostatusbar', 'monaco-reduce-motion');
		container.style.cssText = 'position: fixed; top: 0; left: 0; width: 390px; height: 500px;';
		const button = document.createElement('button');
		button.style.cssText = 'position: absolute; bottom: 3px; right: 3px; width: 28px; height: 28px;';
		container.appendChild(button);
		toasts.layout(new Dimension(390, 500));

		model.addNotification({ severity: Severity.Error, message: 'Sticky notification', sticky: true });
		await flushAnimationFrame();
		const toast = container.querySelector<HTMLElement>('.notifications-toasts')!;
		const list = toast.querySelector<HTMLElement>('.notifications-list-container')!;
		const geometry = () => {
			const workbench = container.getBoundingClientRect();
			const bounds = toast.getBoundingClientRect();
			return {
				left: Math.round(bounds.left - workbench.left),
				right: Math.round(workbench.right - bounds.right),
				listWidth: Math.round(list.getBoundingClientRect().width),
				buttonClickable: document.elementFromPoint(workbench.right - 17, workbench.bottom - 17) === button,
			};
		};
		const absent = geometry();
		container.classList.add('session-activity-bar-column-visible');
		await Promise.resolve();
		const docked = geometry();
		container.style.setProperty('--session-activity-bar-column-width', '52px');
		await Promise.resolve();
		const largerDocked = geometry();
		const setPosition = async (position: NotificationsPosition) => {
			const key = NotificationsSettings.NOTIFICATIONS_POSITION;
			await configuration.setUserConfiguration(key, position);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: candidate => candidate === key,
			});
		};
		await setPosition(NotificationsPosition.BOTTOM_LEFT);
		const left = geometry();
		await setPosition(NotificationsPosition.TOP_RIGHT);
		const top = geometry();
		container.style.width = '800px';
		toasts.layout(new Dimension(800, 500));
		const wide = geometry();
		container.classList.remove('session-activity-bar-column-visible');
		await Promise.resolve();
		const wideAbsent = geometry();

		await setPosition(NotificationsPosition.BOTTOM_RIGHT);
		container.style.width = '390px';
		toasts.layout(new Dimension(390, 500));
		container.classList.add('session-activity-bar-column-visible');
		await Promise.resolve();
		const dockedAgain = geometry();
		container.classList.remove('agent-sessions-workbench');
		await Promise.resolve();
		const regularWorkbench = geometry();

		assert.deepStrictEqual({ absent, docked, largerDocked, left, top, wide, wideAbsent, dockedAgain, regularWorkbench }, {
			absent: { left: 5, right: 3, listWidth: 374, buttonClickable: false },
			docked: { left: 5, right: 37, listWidth: 340, buttonClickable: true },
			largerDocked: { left: 5, right: 55, listWidth: 322, buttonClickable: true },
			left: { left: 3, right: 57, listWidth: 322, buttonClickable: true },
			top: { left: 5, right: 55, listWidth: 322, buttonClickable: true },
			wide: { left: 287, right: 55, listWidth: 450, buttonClickable: true },
			wideAbsent: { left: 339, right: 3, listWidth: 450, buttonClickable: true },
			dockedAgain: { left: 5, right: 55, listWidth: 322, buttonClickable: true },
			regularWorkbench: { left: 5, right: 3, listWidth: 374, buttonClickable: false },
		});
	});

	test('shows one toast for rapidly added duplicate notifications', async () => {
		const { container, model, toasts } = await createToasts();
		const toastVisible = Event.toPromise(toasts.onDidChangeVisibility);

		for (let i = 0; i < 15; i++) {
			model.addNotification({ severity: Severity.Error, message: 'Hello!' });
		}
		await Promise.resolve();

		const beforeAnimationFrame = {
			notifications: model.notifications.length,
			toasts: container.querySelectorAll('.notification-toast-container').length
		};

		await toastVisible;
		assert.deepStrictEqual({
			beforeAnimationFrame,
			notifications: model.notifications.length,
			toasts: container.querySelectorAll('.notification-toast-container').length,
			visible: toasts.isVisible
		}, {
			beforeAnimationFrame: {
				notifications: 1,
				toasts: 0
			},
			notifications: 1,
			toasts: 1,
			visible: true
		});
	});

	test('limits rapidly added distinct notification toasts', async () => {
		const { container, model, toasts } = await createToasts();
		const toastVisible = Event.toPromise(toasts.onDidChangeVisibility);

		for (let i = 0; i < 15; i++) {
			model.addNotification({ severity: Severity.Error, message: `Message ${i}` });
		}

		await toastVisible;

		assert.deepStrictEqual({
			notifications: model.notifications.length,
			toasts: container.querySelectorAll('.notification-toast-container').length,
			visible: toasts.isVisible
		}, {
			notifications: 15,
			toasts: 3,
			visible: true
		});
	});

	test('does not show a pending notification removed before rendering', async () => {
		const { container, model, toasts, flushAnimationFrame } = await createToasts();
		const handle = model.addNotification({ severity: Severity.Error, message: 'Hello!' });

		handle.close();
		await Promise.resolve();
		await flushAnimationFrame();

		assert.deepStrictEqual({
			notifications: model.notifications.length,
			toasts: container.querySelectorAll('.notification-toast-container').length,
			visible: toasts.isVisible
		}, {
			notifications: 0,
			toasts: 0,
			visible: false
		});
	});

	test('recalculates visible toasts when row height changes', async () => {
		setNotificationRowHeight(34);
		const { container, model, toasts, flushAnimationFrame } = await createToasts();

		model.addNotification({ severity: Severity.Error, message: 'First', sticky: true });
		model.addNotification({ severity: Severity.Error, message: 'Second', sticky: true });
		await flushAnimationFrame();

		// More toasts fit as the height grows, so bisect for the smallest height that fits both:
		// a layout per height is slow enough in WebKit to exceed the test timeout
		const visibleToastsAt = (height: number) => {
			toasts.layout(new Dimension(1024, height));
			return container.querySelectorAll('.notification-toast-container').length;
		};
		let compactFitHeight: number | undefined;
		if (visibleToastsAt(500) === 2) {
			let low = 1;
			let high = 500;
			while (low < high) {
				const middle = Math.floor((low + high) / 2);
				if (visibleToastsAt(middle) === 2) {
					high = middle;
				} else {
					low = middle + 1;
				}
			}
			compactFitHeight = low;
			visibleToastsAt(compactFitHeight);
		}

		setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT);
		const standardVisibleToasts = container.querySelectorAll('.notification-toast-container').length;
		setNotificationRowHeight(34);

		assert.deepStrictEqual({ foundCompactFitHeight: typeof compactFitHeight === 'number', standardVisibleToasts, compactVisibleToasts: container.querySelectorAll('.notification-toast-container').length }, {
			foundCompactFitHeight: true,
			standardVisibleToasts: 1,
			compactVisibleToasts: 2
		});
	});
});
