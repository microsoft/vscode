/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import '../../../../../base/browser/ui/codicons/codiconStyles.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { retry, timeout } from '../../../../../base/common/async.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import Severity from '../../../../../base/common/severity.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IOpenerService, OpenInternalOptions } from '../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { getIconsStyleSheet } from '../../../../../platform/theme/browser/iconsStyleSheet.js';
import '../../../../browser/media/style.css';
import { ViewNotification } from '../../../../browser/parts/views/viewNotification.js';
import '../../browser/media/extensionsViewlet.css';

suite('Extensions viewlet notification layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(async () => {
		const iconsStyleSheet = store.add(getIconsStyleSheet(undefined));
		const style = append(mainWindow.document.head, $('style', undefined, iconsStyleSheet.getCSS()));
		store.add(toDisposable(() => style.remove()));
		await mainWindow.document.fonts.load('16px codicon');
	});

	async function createNotification(width: number, message: string, actionLabel?: string, showAction = true) {
		const container = append(mainWindow.document.body, $('.monaco-workbench.mac.vs-dark'));
		store.add(toDisposable(() => container.remove()));
		container.style.width = `${width}px`;
		for (const [name, value] of Object.entries({
			'--vscode-spacing-size40': '4px',
			'--vscode-spacing-size60': '6px',
			'--vscode-spacing-size80': '8px',
			'--vscode-codiconFontSize': '16px',
		})) {
			container.style.setProperty(name, value);
		}

		const header = append(append(container, $('.extensions-viewlet')), $('.header'));
		const notification = append(header, $('.notification-container'));
		store.add(new ViewNotification(notification, {
			message,
			severity: Severity.Info,
			action: actionLabel ? { label: actionLabel, run: () => { } } : undefined,
			secondaryAction: showAction ? { label: 'Show', run: () => { } } : undefined,
			dismiss: { run: () => { } },
		}, NullOpenerService, new TestNotificationService(), NullHoverService));
		const messageContainer = notification.querySelector<HTMLElement>('.message-container')!;
		const messageText = notification.querySelector<HTMLElement>('.message-text')!;
		const actions = notification.querySelector<HTMLElement>('.notification-actions') ?? undefined;
		const action = notification.querySelector<HTMLElement>('.message-action-button') ?? undefined;
		const show = notification.querySelector<HTMLElement>('.message-text-action') ?? undefined;
		const dismiss = notification.querySelector<HTMLElement>('.dismiss-action')!;

		// Browser unit tests load CSS imports asynchronously.
		await retry(async () => {
			assert.strictEqual(mainWindow.getComputedStyle(notification).display, 'grid');
			if (action) {
				assert.strictEqual(mainWindow.getComputedStyle(action).lineHeight, '16px');
			}
		}, 10, 100);

		return { notification, messageContainer, messageText, actions, action, show, dismiss };
	}

	for (const width of [180, 240, 320, 480]) {
		for (const { name, message, label } of [
			{ name: 'restart', message: 'All extensions require a restart to apply updates.', label: 'Restart Extensions' },
			{ name: 'long localized', message: 'Alle Erweiterungen erfordern einen Neustart, um die Aktualisierungen anzuwenden.', label: 'Alle Erweiterungen neu starten' },
			{ name: 'unbroken', message: 'Extension'.repeat(20), label: 'Restart'.repeat(10) },
		]) {
			test(`${name} notification reflows without overflow at ${width}px`, async () => {
				const { notification, messageContainer, messageText, actions, action, show, dismiss } = await createNotification(width, message, label);
				const messageBounds = messageContainer.getBoundingClientRect();
				const textBounds = messageText.getBoundingClientRect();
				const actionsBounds = actions!.getBoundingClientRect();
				const actionBounds = action!.getBoundingClientRect();
				const dismissBounds = dismiss.getBoundingClientRect();

				assert.deepStrictEqual({
					actionsBelowMessage: actionsBounds.top - messageBounds.bottom >= 7.99,
					actionsAlignedWithText: Math.abs(actionsBounds.left - textBounds.left) < 1,
					notificationFits: notification.scrollWidth <= notification.clientWidth,
					messageFits: messageText.scrollWidth <= messageText.clientWidth,
					actionFits: action!.scrollWidth <= action!.clientWidth,
					standardButtonHeight: actionBounds.height >= 24,
					showGroupedWithAction: show!.parentElement === actions && show!.getBoundingClientRect().top >= actionsBounds.top,
					dismissFits: dismissBounds.right <= notification.getBoundingClientRect().right,
					dismissSize: dismissBounds.width,
					dismissAtTop: dismissBounds.top === messageBounds.top,
				}, {
					actionsBelowMessage: true,
					actionsAlignedWithText: true,
					notificationFits: true,
					messageFits: true,
					actionFits: true,
					standardButtonHeight: true,
					showGroupedWithAction: true,
					dismissFits: true,
					dismissSize: 20,
					dismissAtTop: true,
				});
			});
		}
	}

	test('Show-only notification keeps its action below the message', async () => {
		const { messageContainer, messageText, action, show, dismiss } = await createNotification(240, 'Some extensions are disabled.');
		const showBounds = show!.getBoundingClientRect();

		assert.deepStrictEqual({
			action,
			belowMessage: showBounds.top - messageContainer.getBoundingClientRect().bottom >= 7.99,
			alignedWithText: Math.abs(showBounds.left - messageText.getBoundingClientRect().left) < 1,
			dismissAtTop: dismiss.getBoundingClientRect().top === messageContainer.getBoundingClientRect().top,
		}, {
			action: undefined,
			belowMessage: true,
			alignedWithText: true,
			dismissAtTop: true,
		});
	});

	test('action-only notification keeps its action below the message', async () => {
		const { notification, messageContainer, messageText, actions, show, dismiss } = await createNotification(240, 'Showing extension results containing \'mcp\'. Browse and install MCP servers from the Customizations marketplace.', 'Browse MCP Servers', false);
		const actionsBounds = actions!.getBoundingClientRect();

		assert.deepStrictEqual({
			actionBelowMessage: actionsBounds.top - messageContainer.getBoundingClientRect().bottom >= 7.99,
			actionAlignedWithText: Math.abs(actionsBounds.left - messageText.getBoundingClientRect().left) < 1,
			notificationFits: notification.scrollWidth <= notification.clientWidth,
			show,
			dismissAtTop: dismiss.getBoundingClientRect().top === messageContainer.getBoundingClientRect().top,
		}, {
			actionBelowMessage: true,
			actionAlignedWithText: true,
			notificationFits: true,
			show: undefined,
			dismissAtTop: true,
		});
	});

	test('dismiss-only notification has no empty action row', async () => {
		const { notification, messageContainer, actions, dismiss } = await createNotification(180, 'Extensions are disabled.', undefined, false);
		const dismissBounds = dismiss.getBoundingClientRect();

		assert.deepStrictEqual({
			actions,
			dismissAtTop: dismissBounds.top === messageContainer.getBoundingClientRect().top,
			dismissAtRight: dismissBounds.right === notification.getBoundingClientRect().right,
			notificationFits: notification.scrollWidth <= notification.clientWidth,
			dismissSize: dismissBounds.width,
		}, {
			actions: undefined,
			dismissAtTop: true,
			dismissAtRight: true,
			notificationFits: true,
			dismissSize: 20,
		});
	});

	test('notification actions do not bubble and report failures', async () => {
		const container = append(mainWindow.document.body, $('div'));
		store.add(toDisposable(() => container.remove()));
		const errors: string[] = [];
		const notificationService = new class extends TestNotificationService {
			override error(error: NotificationMessage) {
				errors.push(String(error));
				return super.error(error);
			}
		}();
		const calls: string[] = [];
		store.add(new ViewNotification(container, {
			message: 'A notification',
			severity: Severity.Warning,
			action: { label: 'Retry', run: () => { calls.push('action'); throw new Error('action failed'); } },
			secondaryAction: { label: 'Show', run: () => { calls.push('show'); } },
			dismiss: { run: async () => { calls.push('dismiss'); throw new Error('dismiss failed'); } },
		}, NullOpenerService, notificationService, NullHoverService));
		let bubbled = 0;
		const parent = container.parentElement!;
		const listener = () => bubbled++;
		parent.addEventListener('click', listener);
		store.add(toDisposable(() => parent.removeEventListener('click', listener)));
		container.querySelector<HTMLElement>('.message-action-button')!.click();
		container.querySelector<HTMLElement>('.message-text-action')!.click();
		container.querySelector<HTMLElement>('.dismiss-action')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		await timeout(0);
		assert.deepStrictEqual({ calls, errors, bubbled }, {
			calls: ['action', 'show', 'dismiss'],
			errors: ['Error: action failed', 'Error: dismiss failed'],
			bubbled: 0,
		});
	});

	test('notification markdown preserves command link restrictions', () => {
		const container = append(mainWindow.document.body, $('div'));
		store.add(toDisposable(() => container.remove()));
		const opened: Array<{ resource: string; allowCommands: boolean | readonly string[] | undefined }> = [];
		const opener: IOpenerService = {
			...NullOpenerService,
			async open(resource, options) {
				opened.push({ resource: resource.toString(), allowCommands: (options as OpenInternalOptions | undefined)?.allowCommands });
				return true;
			},
		};
		const message = new MarkdownString('[Open](command:extensions.test)', { isTrusted: { enabledCommands: ['extensions.test'] } });
		store.add(new ViewNotification(container, { message, severity: Severity.Info }, opener, new TestNotificationService(), NullHoverService));
		container.querySelector<HTMLElement>('a')!.click();
		assert.deepStrictEqual(opened, [{ resource: 'command:extensions.test', allowCommands: ['extensions.test'] }]);
	});
});

suite('Extensions viewlet focus styles', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(function () {
		// Hidden Electron windows do not match focus pseudo-classes; run these tests in a browser.
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}
	});

	for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
		test(`notification action has a separated focus outline in ${theme}`, () => {
			const container = append(mainWindow.document.body, $(`.monaco-workbench.${theme}`));
			store.add(toDisposable(() => container.remove()));
			container.style.setProperty('--vscode-focusBorder', '#0078d4');
			container.style.setProperty('--vscode-button-background', '#0078d4');
			container.style.setProperty('--vscode-button-foreground', '#ffffff');
			container.style.setProperty('--vscode-strokeThickness', '1px');

			const header = append(append(container, $('.extensions-viewlet')), $('.header'));
			const notification = append(header, $('.notification-container'));
			store.add(new ViewNotification(notification, {
				message: 'Extensions require a restart.',
				severity: Severity.Info,
				action: { label: 'Restart Extensions', run: () => { } },
			}, NullOpenerService, new TestNotificationService(), NullHoverService));
			const action = notification.querySelector<HTMLElement>('.message-action-button')!;
			const input = append(container, $('input', { type: 'text' }));
			input.focus();
			action.focus();

			const style = mainWindow.getComputedStyle(action);
			assert.deepStrictEqual({
				focused: mainWindow.document.activeElement === action,
				focusVisible: action.matches(':focus-visible'),
				outlineStyle: style.outlineStyle,
				outlineWidth: style.outlineWidth,
				outlineColor: style.outlineColor,
				outlineOffset: style.outlineOffset,
			}, {
				focused: true,
				focusVisible: true,
				outlineStyle: 'solid',
				outlineWidth: '1px',
				outlineColor: 'rgb(0, 120, 212)',
				outlineOffset: '2px',
			});
		});
	}
});
