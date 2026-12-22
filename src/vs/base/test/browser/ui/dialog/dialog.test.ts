/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, getWindow } from '../../../../browser/dom.js';
import { Button, unthemedButtonStyles } from '../../../../browser/ui/button/button.js';
import { Dialog, DialogContentsAlignment, IDialogOptions, IDialogResult, IDialogStyles } from '../../../../browser/ui/dialog/dialog.js';
import { unthemedInboxStyles } from '../../../../browser/ui/inputbox/inputBox.js';
import { ICheckboxStyles } from '../../../../browser/ui/toggle/toggle.js';
import { timeout } from '../../../../common/async.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { isLinux, isMacintosh, isWindows } from '../../../../common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

const unthemedDialogStyles: IDialogStyles = {
	dialogForeground: undefined,
	dialogBackground: undefined,
	dialogShadow: undefined,
	dialogBorder: undefined,
	errorIconForeground: undefined,
	warningIconForeground: undefined,
	infoIconForeground: undefined,
	textLinkForeground: undefined,
};

const unthemedCheckboxStyles: ICheckboxStyles = {
	checkboxBackground: undefined,
	checkboxBorder: undefined,
	checkboxForeground: undefined,
	checkboxDisabledBackground: undefined,
	checkboxDisabledForeground: undefined,
};

suite('Dialog', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('places Cancel at the platform edge and returns the original button indices', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));

		async function assertButtonOrder(labels: string[], cancelId: number, expectedOrder: number[], alignment = DialogContentsAlignment.Horizontal) {
			const clicks = [];
			for (let position = 0; position < labels.length; position++) {
				const dialog = disposables.add(new Dialog(container, 'Message', labels, {
					cancelId,
					alignment,
					buttonStyles: unthemedButtonStyles,
					checkboxStyles: unthemedCheckboxStyles,
					inputBoxStyles: unthemedInboxStyles,
					dialogStyles: unthemedDialogStyles,
				}));
				const result = dialog.show();
				const button = container.querySelectorAll<HTMLElement>('.dialog-buttons .monaco-button')[position];
				button.click();
				clicks.push([button.textContent, (await result).button]);
				dialog.dispose();
			}
			assert.deepStrictEqual(clicks, expectedOrder.map(index => [labels[index], index]));
		}

		const cancelFirst = isMacintosh || isLinux;
		await assertButtonOrder(['Save', 'Discard', 'Cancel'], 2, cancelFirst ? [2, 1, 0] : [0, 1, 2]);
		await assertButtonOrder(['Save', 'Cancel', 'Discard'], 1, cancelFirst ? [1, 2, 0] : isWindows ? [0, 2, 1] : [0, 1, 2]);
		await assertButtonOrder(['Save', 'Cancel'], 1, cancelFirst ? [1, 0] : [0, 1]);
		await assertButtonOrder(['Save', 'Discard', 'Cancel'], 2, [0, 1, 2], DialogContentsAlignment.Vertical);
	});

	test('keeps horizontal arrow keys in editable custom body controls', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));
		let textarea!: HTMLTextAreaElement;
		let contentEditable!: HTMLDivElement;
		const dialog = disposables.add(new Dialog(container, 'Message', ['Save', 'Cancel'], {
			renderBody: body => {
				textarea = append(body, $('textarea'));
				contentEditable = append(body, $('div'));
				contentEditable.contentEditable = 'true';
			},
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: unthemedDialogStyles,
		}));
		const result = dialog.show();

		const dispatchArrowRight = (target: HTMLElement) => {
			target.focus();
			const event = new (getWindow(target).KeyboardEvent)('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
			target.dispatchEvent(event);
			return {
				activeElement: getWindow(target).document.activeElement,
				defaultPrevented: event.defaultPrevented,
			};
		};

		assert.deepStrictEqual({
			textarea: dispatchArrowRight(textarea),
			contentEditable: dispatchArrowRight(contentEditable),
		}, {
			textarea: { activeElement: textarea, defaultPrevented: false },
			contentEditable: { activeElement: contentEditable, defaultPrevented: false },
		});

		dialog.dispose();
		await result;
	});

	test('renders a plain string detail as text', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));
		const dialog = disposables.add(new Dialog(container, 'Message', ['OK'], {
			detail: 'Some detail text',
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: unthemedDialogStyles,
		}));
		const result = dialog.show();

		const detailElement = container.querySelector('.dialog-message-detail')!;
		assert.strictEqual(detailElement.textContent, 'Some detail text');
		assert.strictEqual(detailElement.children.length, 0);

		dialog.dispose();
		await result;
	});

	test('applies modal blocker classes', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));
		const dialog = disposables.add(new Dialog(container, 'Message', ['OK'], {
			modalBlockExtraClasses: ['test-modal-block'],
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: unthemedDialogStyles,
		}));
		const result = dialog.show();

		assert.strictEqual(container.querySelector('.monaco-dialog-modal-block')?.classList.contains('test-modal-block'), true);

		dialog.dispose();
		await result;
	});

	test('prefers a pre-rendered detailElement over plain detail text and makes its links keyboard-focusable', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));

		const rendered = $('div.rendered-markdown');
		const link = append(rendered, $('a'));
		link.textContent = 'Command Link';

		const dialog = disposables.add(new Dialog(container, 'Message', ['OK'], {
			detail: 'ignored plain-text detail',
			detailElement: rendered,
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: unthemedDialogStyles,
		}));
		const result = dialog.show();

		const detailElement = container.querySelector('.dialog-message-detail')!;
		assert.strictEqual(detailElement.contains(rendered), true);
		assert.strictEqual(detailElement.textContent, 'Command Link');
		assert.strictEqual(link.tabIndex, 0);

		dialog.dispose();
		await result;
	});

	test('focuses a footer-only action without applying hyperlink styles to it', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));
		let action!: Button;
		let link!: HTMLAnchorElement;
		const dialog = disposables.add(new Dialog(container, 'Message', [], {
			disableDefaultAction: true,
			renderFooter: footer => {
				action = disposables.add(new Button(footer, { buttonForeground: 'rgb(1, 2, 3)' }));
				action.label = 'Cancel';
				link = append(footer, $('a'));
				link.textContent = 'Terms';
			},
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: {
				...unthemedDialogStyles,
				textLinkForeground: 'rgb(4, 5, 6)',
			},
		}));
		const result = dialog.show();

		assert.deepStrictEqual({
			activeElement: getWindow(action.element).document.activeElement,
			actionColor: action.element.style.color,
			actionTextDecoration: action.element.style.textDecoration,
			linkColor: link.style.color,
			linkTextDecoration: link.style.textDecoration,
		}, {
			activeElement: action.element,
			actionColor: 'rgb(1, 2, 3)',
			actionTextDecoration: '',
			linkColor: 'rgb(4, 5, 6)',
			linkTextDecoration: 'underline',
		});

		dialog.dispose();
		await result;
	});

	test('closes on a mouse down outside of it, but not inside of it, with closeOnClickOutside', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));
		let body!: HTMLElement;
		const dialog = disposables.add(new Dialog(container, 'Message', ['OK', 'Cancel'], {
			cancelId: 1,
			closeOnClickOutside: true,
			renderBody: element => { body = element; },
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: unthemedDialogStyles,
		}));
		let result: IDialogResult | undefined;
		const closed = dialog.show().then(value => result = value);

		const mouseDown = (target: Element) => target.dispatchEvent(new (getWindow(target).MouseEvent)('mousedown', { bubbles: true, cancelable: true }));
		mouseDown(body);
		await timeout(0);
		const afterInside = result;
		mouseDown(container.querySelector('.monaco-dialog-modal-block')!);
		await closed;

		assert.deepStrictEqual({ afterInside, afterOutside: result }, {
			afterInside: undefined,
			afterOutside: { button: 1, checkboxChecked: undefined },
		});

		dialog.dispose();
	});

	test('keeps Tab inside a dialog with nothing to focus', async () => {
		const container = append(document.body, $('.test-dialog-container'));
		disposables.add(toDisposable(() => container.remove()));
		const dialog = disposables.add(new Dialog(container, 'Message', [], {
			disableDefaultAction: true,
			buttonStyles: unthemedButtonStyles,
			checkboxStyles: unthemedCheckboxStyles,
			inputBoxStyles: unthemedInboxStyles,
			dialogStyles: unthemedDialogStyles,
		}));
		const result = dialog.show();

		const targetWindow = getWindow(container);
		const focused = targetWindow.document.activeElement;
		const event = new targetWindow.KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true, cancelable: true });
		focused?.dispatchEvent(event);

		assert.deepStrictEqual({
			activeElement: targetWindow.document.activeElement,
			defaultPrevented: event.defaultPrevented,
		}, {
			activeElement: focused,
			defaultPrevented: true,
		});

		dialog.dispose();
		await result;
	});

	(isMacintosh ? suite.skip : suite)('mnemonics', () => {

		function createMnemonicDialog(buttons: string[], cancelId: number, buttonOptions?: IDialogOptions['buttonOptions']) {
			const container = append(document.body, $('.test-dialog-container'));
			disposables.add(toDisposable(() => container.remove()));
			const dialog = disposables.add(new Dialog(container, 'Message', buttons, {
				cancelId,
				buttonOptions,
				buttonStyles: unthemedButtonStyles,
				checkboxStyles: unthemedCheckboxStyles,
				inputBoxStyles: unthemedInboxStyles,
				dialogStyles: unthemedDialogStyles,
			}));
			let result: IDialogResult | undefined;
			const closed = dialog.show().then(value => result = value);
			const targetWindow = getWindow(container);
			const keyDown = (key: string, keyCode: number, altKey: boolean) => {
				const event = new targetWindow.KeyboardEvent('keydown', { key, keyCode, altKey, bubbles: true, cancelable: true });
				targetWindow.document.activeElement?.dispatchEvent(event);
				return event;
			};
			const buttonElements = () => [...container.querySelectorAll<HTMLElement>('.dialog-buttons .monaco-button')].map(button => ({
				label: button.textContent,
				mnemonic: button.querySelector('.mnemonic')?.textContent,
				keyShortcuts: button.getAttribute('aria-keyshortcuts'),
			}));
			return { container, targetWindow, dialog, closed, keyDown, buttonElements, result: () => result };
		}

		test('Alt+access key resolves with the caller\'s button index after reordering', async () => {
			const { dialog, closed, keyDown, buttonElements, result } = createMnemonicDialog(['&&Yes', '&&No', 'Cancel'], 2);
			const buttons = buttonElements().sort((a, b) => (a.label ?? '').localeCompare(b.label ?? ''));

			keyDown('n', 78, true);
			await closed;

			assert.deepStrictEqual({ buttons, result: result() }, {
				buttons: [
					{ label: 'Cancel', mnemonic: undefined, keyShortcuts: null },
					{ label: 'No', mnemonic: 'N', keyShortcuts: 'Alt+N' },
					{ label: 'Yes', mnemonic: 'Y', keyShortcuts: 'Alt+Y' },
				],
				result: { button: 1, checkboxChecked: undefined, values: undefined },
			});

			dialog.dispose();
		});

		test('supports the parenthesized form and gives a shared access key to the first button', async () => {
			const { dialog, closed, keyDown, buttonElements, result } = createMnemonicDialog(['はい(&&Y)', 'いいえ(&&N)', 'Do&&n\'t Ask'], 0);
			const buttons = buttonElements().sort((a, b) => (a.label ?? '').localeCompare(b.label ?? ''));

			keyDown('n', 78, true);
			await closed;

			assert.deepStrictEqual({ buttons, result: result() }, {
				buttons: [
					{ label: 'Don\'t Ask', mnemonic: undefined, keyShortcuts: null },
					{ label: 'いいえ(N)', mnemonic: 'N', keyShortcuts: 'Alt+N' },
					{ label: 'はい(Y)', mnemonic: 'Y', keyShortcuts: 'Alt+Y' },
				],
				result: { button: 1, checkboxChecked: undefined, values: undefined },
			});

			dialog.dispose();
		});

		test('supports non-ASCII access keys and Latin access keys on other layouts', async () => {
			const first = createMnemonicDialog(['&&Öffnen', '&&Да', 'Cancel'], 2);
			const buttons = first.buttonElements().sort((a, b) => (a.label ?? '').localeCompare(b.label ?? ''));
			first.keyDown('д', 76, true);
			await first.closed;
			first.dialog.dispose();

			const second = createMnemonicDialog(['&&Yes', '&&No', 'Cancel'], 2);
			second.keyDown('т', 78, true);
			await second.closed;
			second.dialog.dispose();

			assert.deepStrictEqual({ buttons, typedKey: first.result(), keyCodeFallback: second.result() }, {
				buttons: [
					{ label: 'Cancel', mnemonic: undefined, keyShortcuts: null },
					{ label: 'Öffnen', mnemonic: 'Ö', keyShortcuts: 'Alt+Ö' },
					{ label: 'Да', mnemonic: 'Д', keyShortcuts: 'Alt+Д' },
				],
				typedKey: { button: 1, checkboxChecked: undefined, values: undefined },
				keyCodeFallback: { button: 1, checkboxChecked: undefined, values: undefined },
			});
		});

		test('puts the access key on the focusable button of a described button', async () => {
			const { container, dialog, closed } = createMnemonicDialog(['&&Trust', 'Cancel'], 1, [{ sublabel: 'Description' }]);
			const described = container.querySelector<HTMLElement>('.monaco-description-button')!;
			const inner = described.querySelector<HTMLElement>('.monaco-button')!;

			assert.deepStrictEqual({
				wrapperKeyShortcuts: described.getAttribute('aria-keyshortcuts'),
				innerKeyShortcuts: inner.getAttribute('aria-keyshortcuts'),
				innerMnemonic: inner.querySelector('.mnemonic')?.textContent,
			}, {
				wrapperKeyShortcuts: null,
				innerKeyShortcuts: 'Alt+T',
				innerMnemonic: 'T',
			});

			dialog.dispose();
			await closed;
		});

		test('does not activate a disabled button but still consumes its access key', async () => {
			const { dialog, closed, keyDown, result } = createMnemonicDialog(['&&Apply', 'Cancel'], 1, [{ styleButton: button => button.enabled = false }]);

			const event = keyDown('a', 65, true);
			await timeout(0);
			const afterKey = result();
			dialog.dispose();
			await closed;

			assert.deepStrictEqual({ defaultPrevented: event.defaultPrevented, afterKey, afterDispose: result() }, {
				defaultPrevented: true,
				afterKey: undefined,
				afterDispose: { button: 1, checkboxChecked: undefined },
			});
		});

		test('ignores Alt with another letter and the access key without Alt', async () => {
			const { dialog, closed, keyDown, result } = createMnemonicDialog(['&&Yes', '&&No', 'Cancel'], 2);

			keyDown('x', 88, true);
			keyDown('n', 78, false);
			await timeout(0);
			const afterKeys = result();
			dialog.dispose();
			await closed;

			assert.deepStrictEqual({ afterKeys, afterDispose: result() }, {
				afterKeys: undefined,
				afterDispose: { button: 2, checkboxChecked: undefined },
			});
		});

		test('hides mnemonic hints when Alt is released or the window loses focus', async () => {
			const { container, targetWindow, dialog, closed, keyDown } = createMnemonicDialog(['&&Yes', 'No(&&N)'], 1);
			const showingMnemonics = () => container.querySelector('.monaco-dialog-box')!.classList.contains('show-mnemonics');

			keyDown('Alt', 18, true);
			const whileHeld = showingMnemonics();
			targetWindow.document.activeElement?.dispatchEvent(new targetWindow.KeyboardEvent('keyup', { key: 'Alt', keyCode: 18, bubbles: true }));
			const afterRelease = showingMnemonics();
			keyDown('Alt', 18, true);
			targetWindow.dispatchEvent(new targetWindow.Event('blur'));
			const afterBlur = showingMnemonics();

			assert.deepStrictEqual({ whileHeld, afterRelease, afterBlur }, {
				whileHeld: true,
				afterRelease: false,
				afterBlur: false,
			});

			dialog.dispose();
			await closed;
		});
	});
});
