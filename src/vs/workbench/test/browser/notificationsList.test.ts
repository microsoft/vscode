/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { NotificationAccessibilityProvider, NotificationsList } from '../../browser/parts/notifications/notificationsList.js';
import { NotificationViewItem, INotificationsFilter, INotificationViewItem, NotificationsModel, NotificationsPosition, NotificationsSettings } from '../../common/notifications.js';
import { INotificationService, INotificationSourceFilter, Severity, NotificationsFilter } from '../../../platform/notification/common/notification.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ConfigurationTarget, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { MockKeybindingService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { DEFAULT_NOTIFICATION_ROW_HEIGHT, NotificationRenderer, onDidChangeNotificationRowHeight, setNotificationRowHeight } from '../../browser/parts/notifications/notificationsViewer.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { workbenchInstantiationService } from './workbenchTestServices.js';
import { NotificationsCenter } from '../../browser/parts/notifications/notificationsCenter.js';
import { Action, ActionRunner, IAction } from '../../../base/common/actions.js';
import { NotificationText } from '../../../platform/notification/common/notificationMessage.js';
import { legacyExtensionLinkParsing } from '../../../platform/notification/common/notificationLegacy.js';
import { mock } from '../../../base/test/common/mock.js';
import { IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { TestNotificationService } from '../../../platform/notification/test/common/testNotificationService.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { URI } from '../../../base/common/uri.js';
import { Dimension, getWindow } from '../../../base/browser/dom.js';
import { ConfigureNotificationsPositionAction, ToggleDoNotDisturbBySourceAction } from '../../browser/parts/notifications/notificationsActions.js';

suite('NotificationsList row height', () => {
	suiteSetup(() => {
		const warmupDisposables = new DisposableStore();
		const container = document.createElement('div');
		document.body.appendChild(container);
		try {
			const instantiationService = workbenchInstantiationService(undefined, warmupDisposables);
			const list = warmupDisposables.add(instantiationService.createInstance(NotificationsList, container, {}));
			const notification = NotificationViewItem.create({ severity: Severity.Info, message: 'Warmup' }, { global: NotificationsFilter.OFF, sources: new Map() })!;
			warmupDisposables.add(toDisposable(() => notification.close()));
			list.show();
			list.layout(300);
			list.updateNotificationsList(0, 0, [notification]);
		} finally {
			warmupDisposables.dispose();
			container.remove();
		}
	});

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT));

	test('deduplicates row height changes', () => {
		const changes: number[] = [];
		store.add(onDidChangeNotificationRowHeight(height => changes.push(height)));

		setNotificationRowHeight(34);
		setNotificationRowHeight(34);
		setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT);

		assert.deepStrictEqual(changes, [34, DEFAULT_NOTIFICATION_ROW_HEIGHT]);
	});

	test('notification center updates row heights and preserves the focused row viewport position', () => {
		setNotificationRowHeight(34);
		const container = document.createElement('div');
		container.classList.add('monaco-workbench');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const instantiationService = workbenchInstantiationService(undefined, store);
		const model = store.add(new NotificationsModel());
		store.add(toDisposable(() => {
			for (const notification of [...model.notifications]) {
				notification.close();
			}
		}));
		const center = store.add(instantiationService.createInstance(NotificationsCenter, container, model));

		for (let index = 0; index < 10; index++) {
			model.addNotification({ severity: Severity.Info, message: `Message ${index}` });
		}
		center.show();

		const getRowState = () => {
			const row = container.querySelector<HTMLElement>('.monaco-list-row.focused');
			const rows = container.querySelector<HTMLElement>('.monaco-list-rows');
			return {
				height: row?.style.height,
				viewportTop: row && rows ? parseInt(row.style.top) + parseInt(rows.style.top || '0') : undefined
			};
		};

		const rowToFocus = container.querySelector<HTMLElement>('.monaco-list-row[data-index="7"]')!;
		rowToFocus.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
		rowToFocus.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
		const before = getRowState();
		setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT);
		const after = getRowState();
		center.dispose();
		setNotificationRowHeight(36);

		assert.deepStrictEqual({
			beforeHeight: before.height,
			afterHeight: after.height,
			preservedFocusedRowViewportPosition: typeof before.viewportTop === 'number' && typeof after.viewportTop === 'number' && Math.abs(after.viewportTop - before.viewportTop) <= DEFAULT_NOTIFICATION_ROW_HEIGHT - 34,
			rowAfterDispose: container.querySelector('.monaco-list-row')
		}, {
			beforeHeight: '34px',
			afterHeight: `${DEFAULT_NOTIFICATION_ROW_HEIGHT}px`,
			preservedFocusedRowViewportPosition: true,
			rowAfterDispose: null
		});
	});
});

suite('Notification center transitions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createCenter(motion: boolean, sessions = true, focusOpener = false, position = NotificationsPosition.BOTTOM_RIGHT) {
		const container = document.createElement('div');
		container.classList.add('monaco-workbench');
		container.classList.toggle('agent-sessions-workbench', sessions);
		container.classList.toggle('monaco-enable-motion', motion);
		container.style.setProperty('--vscode-spacing-size80', '8px');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const opener = document.createElement('button');
		container.appendChild(opener);
		if (focusOpener) {
			opener.focus();
		}
		const instantiationService = workbenchInstantiationService(undefined, store);
		const configuration = new TestConfigurationService({ [NotificationsSettings.NOTIFICATIONS_POSITION]: position });
		instantiationService.stub(IConfigurationService, configuration);
		const model = store.add(new NotificationsModel());
		store.add(toDisposable(() => {
			for (const notification of [...model.notifications]) {
				notification.close();
			}
		}));
		const center = store.add(instantiationService.createInstance(NotificationsCenter, container, model));
		model.addNotification({ severity: Severity.Info, message: 'First notification' });
		center.show();
		const element = container.querySelector<HTMLElement>('.notifications-center')!;
		return { container, model, center, element, opener, configuration, instantiationService };
	}

	async function setPosition(configuration: TestConfigurationService, position: NotificationsPosition): Promise<void> {
		const key = NotificationsSettings.NOTIFICATIONS_POSITION;
		await configuration.setUserConfiguration(key, position);
		configuration.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([key]),
			change: { keys: [key], overrides: [] },
			affectsConfiguration: candidate => candidate === key,
		});
	}

	for (const sessions of [true, false]) {
		for (const position of [NotificationsPosition.BOTTOM_RIGHT, NotificationsPosition.BOTTOM_LEFT, NotificationsPosition.TOP_RIGHT]) {
			test(`uses the effective center position and toolbar controls (sessions: ${sessions}, position: ${position})`, () => {
				const { element } = createCenter(false, sessions, false, position);
				const effectivePosition = sessions ? NotificationsPosition.BOTTOM_RIGHT : position;
				assert.deepStrictEqual({
					position: ['bottom-right', 'bottom-left', 'top-right'].filter(value => element.classList.contains(value)),
					hasTopOffset: !!element.style.top,
					hasPositionControl: !!element.querySelector(`.notifications-center-header-toolbar [aria-label="${ConfigureNotificationsPositionAction.LABEL}"]`),
					hideDown: !!element.querySelector('.notifications-center-header-toolbar .codicon-notifications-hide'),
					hideUp: !!element.querySelector('.notifications-center-header-toolbar .codicon-notifications-hide-up'),
				}, {
					position: [effectivePosition],
					hasTopOffset: effectivePosition === NotificationsPosition.TOP_RIGHT,
					hasPositionControl: !sessions,
					hideDown: effectivePosition !== NotificationsPosition.TOP_RIGHT,
					hideUp: effectivePosition === NotificationsPosition.TOP_RIGHT,
				});
			});
		}

		test(`keeps center and toast row chevrons independent across position changes (sessions: ${sessions})`, async () => {
			const { container, model, element, configuration, instantiationService } = createCenter(false, sessions, false, NotificationsPosition.TOP_RIGHT);
			const toastContainer = document.createElement('div');
			container.appendChild(toastContainer);
			const toast = store.add(instantiationService.createInstance(NotificationsList, toastContainer, { telemetrySurface: 'toast' }));
			toast.show();
			toast.layout(450);
			const notification = model.addNotification({ severity: Severity.Info, message: 'Expandable notification', source: 'Test source' });
			const item = model.notifications[0];
			const updateToast = () => toast.updateNotificationsList(0, toastContainer.querySelectorAll('.monaco-list-row').length, [item]);
			updateToast();

			const icons = (root: HTMLElement) => ['expand', 'expand-down', 'collapse', 'collapse-up'].filter(name => root.querySelector(`.codicon-notifications-${name}`));
			const state = () => ({ center: icons(element), toast: icons(toastContainer) });
			const initial = state();
			item.expand();
			updateToast();
			const expanded = state();
			await setPosition(configuration, NotificationsPosition.BOTTOM_LEFT);
			const moved = state();
			item.collapse();
			updateToast();
			const collapsed = state();
			await setPosition(configuration, NotificationsPosition.TOP_RIGHT);
			const restored = state();
			notification.close();

			assert.deepStrictEqual({ initial, expanded, moved, collapsed, restored }, {
				initial: { center: [sessions ? 'expand' : 'expand-down'], toast: ['expand-down'] },
				expanded: { center: [sessions ? 'collapse' : 'collapse-up'], toast: ['collapse-up'] },
				moved: { center: ['collapse'], toast: ['collapse'] },
				collapsed: { center: ['expand'], toast: ['expand'] },
				restored: { center: [sessions ? 'expand' : 'expand-down'], toast: ['expand-down'] },
			});
		});
	}

	test('stays bottom-right as the Agents Window activity bar column and notification position change', async () => {
		const { container, center, element, configuration } = createCenter(false);
		container.style.position = 'relative';
		container.style.width = '390px';
		container.style.height = '500px';
		center.layout(new Dimension(390, 500));

		const geometry = () => {
			const workbench = container.getBoundingClientRect();
			const centerRect = element.getBoundingClientRect();
			return {
				left: Math.round(centerRect.left - workbench.left),
				right: Math.round(workbench.right - centerRect.right),
				width: Math.round(centerRect.width),
			};
		};
		const absent = geometry();
		container.classList.add('session-activity-bar-column-visible');
		await Promise.resolve();
		const docked = geometry();
		container.style.setProperty('--session-activity-bar-column-width', '52px');
		await Promise.resolve();
		const largerDocked = geometry();
		await setPosition(configuration, NotificationsPosition.BOTTOM_LEFT);
		const left = geometry();
		await setPosition(configuration, NotificationsPosition.TOP_RIGHT);
		const top = geometry();
		container.style.width = '800px';
		center.layout(new Dimension(800, 500));
		const wide = geometry();
		container.classList.remove('session-activity-bar-column-visible');
		await Promise.resolve();
		const wideAbsent = geometry();

		assert.deepStrictEqual({ absent, docked, largerDocked, left, top, wide, wideAbsent }, {
			absent: { left: 9, right: 7, width: 374 },
			docked: { left: 9, right: 41, width: 340 },
			largerDocked: { left: 9, right: 59, width: 322 },
			left: { left: 9, right: 59, width: 322 },
			top: { left: 9, right: 59, width: 322 },
			wide: { left: 291, right: 59, width: 450 },
			wideAbsent: { left: 343, right: 7, width: 450 },
		});
	});

	test('restores the opener on close and when the last notification is removed', () => {
		const { model, center, opener } = createCenter(false, true, true);
		center.hide();
		const afterClose = document.activeElement === opener;
		center.show();
		model.notifications[0].close();
		assert.deepStrictEqual({ afterClose, afterLastRemoval: document.activeElement === opener, visible: center.isVisible }, {
			afterClose: true,
			afterLastRemoval: true,
			visible: false
		});
	});

	test('does not steal focus when focus moved outside the center', () => {
		const { container, center, opener } = createCenter(false, true, true);
		const other = document.createElement('button');
		container.appendChild(other);
		other.focus();
		center.hide();
		assert.deepStrictEqual({ focused: document.activeElement === other, openerFocused: document.activeElement === opener }, { focused: true, openerFocused: false });
	});

	test('slides and fades in and out, retaining inert content until the exit completes', async () => {
		const { center, element } = createCenter(true);
		const entrance = element.getAnimations();
		const fadeIn = entrance.find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'opacity');
		const slideIn = entrance.find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'transform');
		assert.ok(fadeIn);
		assert.ok(slideIn);
		const entranceDuration = Number(slideIn.effect?.getTiming().duration);
		fadeIn.pause();
		fadeIn.currentTime = entranceDuration / 2;
		const entranceOpacity = Number(getWindow(element).getComputedStyle(element).opacity);
		slideIn.pause();
		slideIn.currentTime = 0;
		const entranceStart = element.getBoundingClientRect();
		slideIn.currentTime = entranceDuration / 2;
		const entranceMiddle = element.getBoundingClientRect();
		slideIn.currentTime = entranceDuration;
		const entranceEnd = element.getBoundingClientRect();
		for (const animation of entrance) {
			animation.finish();
		}

		center.hide();
		const exit = element.getAnimations();
		// Capture completion before finishing or cancelling a transition can replace its promise.
		const exitFinished = Promise.allSettled(exit.map(animation => animation.finished));
		const fadeOut = exit.find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'opacity');
		const slideOut = exit.find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'transform');
		const displayOut = exit.find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'display');
		assert.ok(fadeOut);
		assert.ok(slideOut);
		assert.ok(displayOut);
		const exitDuration = Number(slideOut.effect?.getTiming().duration);
		fadeOut.pause();
		fadeOut.currentTime = exitDuration / 2;
		const exitOpacity = Number(getWindow(element).getComputedStyle(element).opacity);
		slideOut.pause();
		slideOut.currentTime = 0;
		const exitStart = element.getBoundingClientRect();
		slideOut.currentTime = exitDuration / 2;
		const exitMiddle = element.getBoundingClientRect();
		slideOut.currentTime = exitDuration * 0.9;
		const exitEnd = element.getBoundingClientRect();
		const duringExit = {
			visible: center.isVisible,
			inert: element.inert,
			rows: element.querySelectorAll('.monaco-list-row').length,
			fading: exitOpacity > 0 && exitOpacity < 1,
			slidingDown: exitStart.bottom < exitMiddle.bottom && exitMiddle.bottom < exitEnd.bottom
		};
		for (const animation of exit) {
			animation.finish();
		}
		await exitFinished;
		await Promise.resolve();

		assert.deepStrictEqual({
			entranceDurations: [fadeIn.effect?.getTiming().duration, entranceDuration],
			entranceEasings: [fadeIn.effect?.getTiming().easing, slideIn.effect?.getTiming().easing],
			exitDurations: [fadeOut.effect?.getTiming().duration, exitDuration, displayOut.effect?.getTiming().duration],
			exitEasings: [fadeOut.effect?.getTiming().easing, slideOut.effect?.getTiming().easing],
			fadingIn: entranceOpacity > 0 && entranceOpacity < 1,
			slidingUp: entranceStart.bottom > entranceMiddle.bottom && entranceMiddle.bottom > entranceEnd.bottom,
			horizontalAnchorStable: entranceStart.left === entranceEnd.left && exitStart.left === exitEnd.left,
			duringExit,
			afterExit: {
				display: getWindow(element).getComputedStyle(element).display,
				rows: element.querySelectorAll('.monaco-list-row').length
			}
		}, {
			entranceDurations: [150, 150],
			entranceEasings: ['cubic-bezier(0.22, 1, 0.36, 1)', 'cubic-bezier(0.22, 1, 0.36, 1)'],
			exitDurations: [100, 100, 100],
			exitEasings: ['ease-out', 'ease-out'],
			fadingIn: true,
			slidingUp: true,
			horizontalAnchorStable: true,
			duringExit: { visible: false, inert: true, rows: 1, fading: true, slidingDown: true },
			afterExit: { display: 'none', rows: 0 }
		});
	});

	test('switching to reduced motion during exit clears the retained content', async () => {
		const { container, center, element } = createCenter(true);
		for (const animation of element.getAnimations()) {
			animation.finish();
		}
		center.hide();
		const exit = element.getAnimations();
		assert.ok(exit.length > 0);
		const exitFinished = Promise.allSettled(exit.map(animation => animation.finished));
		container.classList.remove('monaco-enable-motion');
		assert.strictEqual(element.getAnimations().length, 0);
		await exitFinished;
		await Promise.resolve();
		assert.deepStrictEqual({
			animations: element.getAnimations().length,
			display: getWindow(element).getComputedStyle(element).display,
			rows: element.querySelectorAll('.monaco-list-row').length
		}, { animations: 0, display: 'none', rows: 0 });
	});

	test('interrupted exit shows the current notifications and reduced motion clears immediately', async () => {
		const { container, model, center, element } = createCenter(true);
		for (const animation of element.getAnimations()) {
			animation.finish();
		}
		center.hide();
		const exit = element.getAnimations();
		assert.ok(exit.length > 0);
		const exitFinished = Promise.allSettled(exit.map(animation => animation.finished));
		const slideOut = exit.find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'transform');
		assert.ok(slideOut);
		slideOut.pause();
		slideOut.currentTime = Number(slideOut.effect?.getTiming().duration) / 2;
		const bottomBeforeReopening = element.getBoundingClientRect().bottom;
		model.addNotification({ severity: Severity.Info, message: 'Second notification' });
		center.show();
		const bottomAfterReopening = element.getBoundingClientRect().bottom;
		await exitFinished;
		const reopened = {
			visible: center.isVisible,
			inert: element.inert,
			rows: element.querySelectorAll('.monaco-list-row').length,
			positionPreserved: Math.abs(bottomBeforeReopening - bottomAfterReopening) < 1
		};

		container.classList.remove('monaco-enable-motion');
		center.hide();
		assert.deepStrictEqual({
			reopened,
			reducedMotion: {
				animations: element.getAnimations().length,
				display: getWindow(element).getComputedStyle(element).display,
				rows: element.querySelectorAll('.monaco-list-row').length
			}
		}, {
			reopened: { visible: true, inert: false, rows: 2, positionPreserved: true },
			reducedMotion: { animations: 0, display: 'none', rows: 0 }
		});
	});

	test('shows without moving when reduced motion is enabled', () => {
		const { center, element } = createCenter(false);
		const shown = {
			visible: center.isVisible,
			animations: element.getAnimations().length,
			transform: getWindow(element).getComputedStyle(element).transform
		};
		center.hide();
		assert.deepStrictEqual({ shown, display: getWindow(element).getComputedStyle(element).display }, {
			shown: { visible: true, animations: 0, transform: 'none' },
			display: 'none'
		});
	});

	test('does not animate the regular workbench center', () => {
		const { center, element } = createCenter(true, false);
		center.hide();
		assert.deepStrictEqual({
			animations: element.getAnimations().length,
			display: getWindow(element).getComputedStyle(element).display,
			rows: element.querySelectorAll('.monaco-list-row').length
		}, { animations: 0, display: 'none', rows: 0 });
	});
});

suite('NotificationRenderer', () => {
	suiteSetup(() => {
		const warmupDisposables = new DisposableStore();
		const container = document.createElement('div');
		try {
			const instantiationService = workbenchInstantiationService(undefined, warmupDisposables);
			const renderer = instantiationService.createInstance(NotificationRenderer, warmupDisposables.add(new ActionRunner()), undefined);
			const templateData = renderer.renderTemplate(container);
			renderer.disposeTemplate(templateData);
		} finally {
			warmupDisposables.dispose();
		}
	});

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('primary buttons expose and track disabled actions without invoking or closing the notification', () => {
		const container = document.createElement('div');
		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer = instantiationService.createInstance(NotificationRenderer, store.add(new ActionRunner()), undefined);
		const template = renderer.renderTemplate(container);
		store.add(toDisposable(() => renderer.disposeTemplate(template)));
		let invoked = 0;
		let closed = false;
		const action = store.add(new Action('cancel', 'Cancel', undefined, false, () => { invoked++; }));
		const notification = NotificationViewItem.create({
			severity: Severity.Info, message: 'Exporting', actions: { primary: [action] },
		}, { global: NotificationsFilter.OFF, sources: new Map() })!;
		store.add(toDisposable(() => notification.close()));
		store.add(notification.onDidClose(() => { closed = true; }));
		notification.expand();
		renderer.renderElement(notification, 0, template);
		const button = template.buttonsContainer.querySelector<HTMLElement>('.monaco-button');
		assert.ok(button);
		const initialDisabled = button.getAttribute('aria-disabled');
		action.enabled = true;
		const enabled = button.getAttribute('aria-disabled');
		action.enabled = false;
		button.click();
		button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		assert.deepStrictEqual({
			initialDisabled, enabled, finalDisabled: button.getAttribute('aria-disabled'),
			invoked, closed,
		}, { initialDisabled: 'true', enabled: 'false', finalDisabled: 'true', invoked: 0, closed: false });
	});

	const filename = 'README.md [Open](command:unexpected "Open README")';
	for (const { name, message, legacy, expectedText, expectedLinks } of [
		{ name: 'literal', message: filename, legacy: false, expectedText: filename, expectedLinks: [] },
		{
			name: 'structured',
			message: NotificationText.concat(filename, ' ', NotificationText.link('Show Logs', 'command:showLogs')),
			legacy: false,
			expectedText: `${filename} Show Logs`,
			expectedLinks: ['command:showLogs'],
		},
		{ name: 'legacy extension', message: filename, legacy: true, expectedText: 'README.md Open', expectedLinks: ['command:unexpected'] },
	]) {
		test(`renders ${name} text and activates only explicit links with mouse and keyboard`, () => {
			const container = document.createElement('div');
			const opened: string[] = [];
			const instantiationService = workbenchInstantiationService(undefined, store);
			instantiationService.stub(IOpenerService, new class extends mock<IOpenerService>() {
				override async open(resource: URI | string): Promise<boolean> {
					opened.push(resource.toString());
					return true;
				}
			});
			const renderer = instantiationService.createInstance(NotificationRenderer, store.add(new ActionRunner()), undefined);
			const template = renderer.renderTemplate(container);
			store.add(toDisposable(() => renderer.disposeTemplate(template)));
			const notification = NotificationViewItem.create({ severity: Severity.Info, message, legacyExtensionLinkParsing: legacy ? legacyExtensionLinkParsing : undefined }, { global: NotificationsFilter.OFF, sources: new Map() })!;
			store.add(toDisposable(() => notification.close()));
			renderer.renderElement(notification, 0, template);

			const anchors = [...template.message.querySelectorAll('a')];
			for (const anchor of anchors) {
				anchor.click();
				anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
				anchor.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true }));
			}

			assert.deepStrictEqual({
				text: template.message.textContent,
				links: anchors.map(anchor => anchor.getAttribute('href')),
				opened,
			}, {
				text: expectedText,
				links: expectedLinks,
				opened: expectedLinks.flatMap(href => [href, href, href]),
			});
		});
	}

	test('releases replaced notification action view items', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer = instantiationService.createInstance(NotificationRenderer, store.add(new ActionRunner()), undefined);
		const templateData = renderer.renderTemplate(container);
		store.add(toDisposable(() => renderer.disposeTemplate(templateData)));
		const templateDisposables = (templateData.toDispose as unknown as { _toDispose: Set<object> })._toDispose;

		const firstAction = store.add(new Action('first.action', 'First Action'));
		const firstNotification = NotificationViewItem.create({
			severity: Severity.Info,
			message: 'First notification',
			actions: { secondary: [firstAction] }
		}, { global: NotificationsFilter.OFF, sources: new Map() })!;
		store.add(toDisposable(() => firstNotification.close()));

		const replacementAction = store.add(new Action('replacement.action', 'Replacement Action'));
		const replacementNotification = NotificationViewItem.create({
			severity: Severity.Info,
			message: 'Replacement notification',
			actions: { secondary: [replacementAction] }
		}, { global: NotificationsFilter.OFF, sources: new Map() })!;
		store.add(toDisposable(() => replacementNotification.close()));

		renderer.renderElement(firstNotification, 0, templateData);
		const disposableCount = templateDisposables.size;
		renderer.renderElement(replacementNotification, 0, templateData);

		assert.strictEqual(templateDisposables.size, disposableCount);
	});
});

suite('NotificationsList AccessibilityProvider', () => {

	const noFilter: INotificationsFilter = { global: NotificationsFilter.OFF, sources: new Map() };
	let configurationService: IConfigurationService;
	let keybindingService: IKeybindingService;
	let accessibilityProvider: NotificationAccessibilityProvider;
	const createdNotifications: INotificationViewItem[] = [];

	setup(() => {
		configurationService = new TestConfigurationService();
		keybindingService = new MockKeybindingService();
		accessibilityProvider = new NotificationAccessibilityProvider({}, keybindingService, configurationService);
	});

	teardown(() => {
		// Close all created notifications to prevent disposable leaks
		for (const notification of createdNotifications) {
			notification.close();
		}
		createdNotifications.length = 0;
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('getAriaLabel includes severity prefix for Error notifications', () => {
		const notification = NotificationViewItem.create({ severity: Severity.Error, message: 'Something went wrong' }, noFilter)!;
		createdNotifications.push(notification);
		const ariaLabel = accessibilityProvider.getAriaLabel(notification);

		assert.ok(ariaLabel.startsWith('Error: '), `Expected aria label to start with "Error: ", but got: ${ariaLabel}`);
		assert.ok(ariaLabel.includes('Something went wrong'), 'Expected aria label to include original message');
		assert.ok(ariaLabel.includes('notification'), 'Expected aria label to include "notification"');
	});

	test('getAriaLabel includes severity prefix for Warning notifications', () => {
		const notification = NotificationViewItem.create({ severity: Severity.Warning, message: 'This is a warning' }, noFilter)!;
		createdNotifications.push(notification);
		const ariaLabel = accessibilityProvider.getAriaLabel(notification);

		assert.ok(ariaLabel.startsWith('Warning: '), `Expected aria label to start with "Warning: ", but got: ${ariaLabel}`);
		assert.ok(ariaLabel.includes('This is a warning'), 'Expected aria label to include original message');
		assert.ok(ariaLabel.includes('notification'), 'Expected aria label to include "notification"');
	});

	test('getAriaLabel includes severity prefix for Info notifications', () => {
		const notification = NotificationViewItem.create({ severity: Severity.Info, message: 'Information message' }, noFilter)!;
		createdNotifications.push(notification);
		const ariaLabel = accessibilityProvider.getAriaLabel(notification);

		assert.ok(ariaLabel.startsWith('Info: '), `Expected aria label to start with "Info: ", but got: ${ariaLabel}`);
		assert.ok(ariaLabel.includes('Information message'), 'Expected aria label to include original message');
		assert.ok(ariaLabel.includes('notification'), 'Expected aria label to include "notification"');
	});

	test('getAriaLabel includes source when present', () => {
		const notification = NotificationViewItem.create({
			severity: Severity.Error,
			message: 'Error with source',
			source: 'TestExtension'
		}, noFilter)!;
		createdNotifications.push(notification);
		const ariaLabel = accessibilityProvider.getAriaLabel(notification);

		assert.ok(ariaLabel.startsWith('Error: '), 'Expected aria label to start with severity prefix');
		assert.ok(ariaLabel.includes('Error with source'), 'Expected aria label to include original message');
		assert.ok(ariaLabel.includes('source: TestExtension'), 'Expected aria label to include source information');
		assert.ok(ariaLabel.includes('notification'), 'Expected aria label to include "notification"');
	});

	test('severity prefix consistency', () => {
		// Test that the severity prefixes are consistent with the ARIA alerts
		const errorNotification = NotificationViewItem.create({ severity: Severity.Error, message: 'Error message' }, noFilter)!;
		const warningNotification = NotificationViewItem.create({ severity: Severity.Warning, message: 'Warning message' }, noFilter)!;
		const infoNotification = NotificationViewItem.create({ severity: Severity.Info, message: 'Info message' }, noFilter)!;

		createdNotifications.push(errorNotification, warningNotification, infoNotification);

		const errorLabel = accessibilityProvider.getAriaLabel(errorNotification);
		const warningLabel = accessibilityProvider.getAriaLabel(warningNotification);
		const infoLabel = accessibilityProvider.getAriaLabel(infoNotification);

		// Check that each severity type gets the correct prefix
		assert.ok(errorLabel.includes('Error: Error message'), 'Error notifications should have Error prefix');
		assert.ok(warningLabel.includes('Warning: Warning message'), 'Warning notifications should have Warning prefix');
		assert.ok(infoLabel.includes('Info: Info message'), 'Info notifications should have Info prefix');
	});
});

suite('NotificationsCenter', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('memory leak: opening the do not disturb menu does not create another action for more sources', () => {
		const container = document.createElement('div');
		container.classList.add('monaco-workbench');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override getFilters(): INotificationSourceFilter[] {
				return Array.from({ length: 11 }, (_, i) => ({ id: `source-${i}`, label: `Source ${i}`, filter: NotificationsFilter.OFF }));
			}
		});
		const lastActions: IAction[] = [];
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate): void {
				lastActions.push(delegate.getActions().at(-1)!);
				delegate.onHide?.(false);
			}
		});
		const model = store.add(new NotificationsModel());
		const center = store.add(instantiationService.createInstance(NotificationsCenter, container, model));
		center.show();

		const menuButton = container.querySelector<HTMLElement>('.notifications-center-header-toolbar .codicon-notifications-do-not-disturb');
		assert.ok(menuButton);
		menuButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		menuButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

		assert.deepStrictEqual({ ids: lastActions.map(action => action.id), isSameAction: lastActions[0] === lastActions[1] }, {
			ids: [ToggleDoNotDisturbBySourceAction.ID, ToggleDoNotDisturbBySourceAction.ID],
			isSameAction: true
		});
	});

	test('updates dismissal affordances when progress starts, completes, and restarts', () => {
		const container = document.createElement('div');
		container.classList.add('monaco-workbench');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const instantiationService = workbenchInstantiationService(undefined, store);
		const model = store.add(new NotificationsModel());
		store.add(toDisposable(() => {
			for (const notification of [...model.notifications]) {
				notification.close();
			}
		}));
		const center = store.add(instantiationService.createInstance(NotificationsCenter, container, model));
		const handle = model.addNotification({
			severity: Severity.Info,
			message: 'Working...'
		});

		center.show();

		const clearAllAction = container.querySelector<HTMLElement>('.notifications-center-header-toolbar .codicon-notifications-clear-all');
		assert.ok(clearAllAction);
		const states: { closeActionVisible: boolean; clearAllDisabled: boolean }[] = [];
		const captureState = () => states.push({
			closeActionVisible: !!container.querySelector('.notification-list-item-toolbar-container .codicon-notifications-clear'),
			clearAllDisabled: clearAllAction.getAttribute('aria-disabled') === 'true'
		});

		captureState();
		const progress = handle.progress;
		captureState();
		progress.infinite();
		captureState();
		progress.total(100);
		captureState();
		progress.done();
		captureState();
		progress.infinite();
		captureState();
		progress.done();
		captureState();

		assert.deepStrictEqual(states, [
			{ closeActionVisible: true, clearAllDisabled: false },
			{ closeActionVisible: true, clearAllDisabled: false },
			{ closeActionVisible: false, clearAllDisabled: true },
			{ closeActionVisible: false, clearAllDisabled: true },
			{ closeActionVisible: true, clearAllDisabled: false },
			{ closeActionVisible: false, clearAllDisabled: true },
			{ closeActionVisible: true, clearAllDisabled: false }
		]);

		center.clearAll();
		assert.strictEqual(model.notifications.length, 0);
	});
});
