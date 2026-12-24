/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Terminal as RawXtermTerminal } from '@xterm/xterm';
import { deepStrictEqual, strictEqual } from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Event } from '../../../../../../base/common/event.js';
import { isLinux } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastDeepPartial, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../../platform/clipboard/test/common/testClipboardService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { TerminalSettingId } from '../../../../../../platform/terminal/common/terminal.js';
import { ITerminalConfigurationService, ITerminalInstance, IXtermTerminal } from '../../../../terminal/browser/terminal.js';
import { ITerminalContributionContext } from '../../../../terminal/browser/terminalExtensions.js';
import { TerminalClipboardContribution } from '../../browser/terminal.clipboard.contribution.js';
import { shouldPasteTerminalText } from '../../browser/terminalClipboard.js';

suite('TerminalClipboard', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('shouldPasteTerminalText', () => {
		let instantiationService: TestInstantiationService;
		let configurationService: TestConfigurationService;

		setup(async () => {
			instantiationService = store.add(new TestInstantiationService());
			configurationService = new TestConfigurationService({
				[TerminalSettingId.EnableMultiLinePasteWarning]: 'auto'
			});
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(IDialogService, new TestDialogService(undefined, { result: { confirmed: false } }));
		});

		function setConfigValue(value: unknown) {
			configurationService = new TestConfigurationService({
				[TerminalSettingId.EnableMultiLinePasteWarning]: value
			});
			instantiationService.stub(IConfigurationService, configurationService);
		}

		test('Single line string', async () => {
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo', undefined), true);

			setConfigValue('always');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo', undefined), true);

			setConfigValue('never');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo', undefined), true);
		});
		test('Single line string with trailing new line', async () => {
			// Auto: strip the trailing newline to avoid auto-executing the command on paste
			// (mitigates clipboard hijack auto-exec via right-click paste).
			strictEqual(JSON.stringify(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n', undefined)), JSON.stringify({ modifiedText: 'foo' }));
			strictEqual(JSON.stringify(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n ', undefined)), JSON.stringify({ modifiedText: 'foo' }));
			strictEqual(JSON.stringify(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n\t', undefined)), JSON.stringify({ modifiedText: 'foo' }));
			// Auto with bracketed paste mode: shell handles newline literally, safe to paste as-is.
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n', true), true);
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n ', true), true);
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n\t', true), true);

			setConfigValue('always');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n', undefined), false);

			setConfigValue('never');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\n', undefined), true);
		});
		test('Multi-line string', async () => {
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', undefined), false);

			setConfigValue('always');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', undefined), false);

			setConfigValue('never');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', undefined), true);
		});
		test('Bracketed paste mode', async () => {
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', true), true);

			setConfigValue('always');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', true), false);

			setConfigValue('never');
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', true), true);
		});
		test('Legacy config', async () => {
			setConfigValue(true); // 'auto'
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', undefined), false);
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', true), true);

			setConfigValue(false); // 'never'
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', true), true);
		});
		test('Invalid config', async () => {
			setConfigValue(123);
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', undefined), false);
			strictEqual(await instantiationService.invokeFunction(shouldPasteTerminalText, 'foo\nbar', true), true);
		});
	});

	suite('TerminalClipboardContribution.paste', () => {
		let instantiationService: TestInstantiationService;
		let clipboardService: TestClipboardService;
		let contribution: TerminalClipboardContribution;
		let pasted: string | undefined;
		let mouseConfig: { middleClickBehavior: 'default' | 'paste' };
		let modes: { bracketedPasteMode: boolean; mouseTrackingMode: RawXtermTerminal['modes']['mouseTrackingMode'] };
		let options: { mouseEventsRequireAlt: boolean };
		let xtermElement: HTMLElement;

		setup(async () => {
			instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, new TestConfigurationService({
				[TerminalSettingId.EnableMultiLinePasteWarning]: 'never'
			}));
			instantiationService.stub(IDialogService, new TestDialogService());
			instantiationService.stub(INotificationService, new TestNotificationService());
			mouseConfig = { middleClickBehavior: 'default' };
			instantiationService.stub(ITerminalConfigurationService, upcastDeepPartial<ITerminalConfigurationService>({ config: mouseConfig }));
			clipboardService = new TestClipboardService();
			instantiationService.stub(IClipboardService, clipboardService);

			const ctx = upcastPartial<ITerminalContributionContext>({
				instance: upcastPartial<ITerminalInstance>({
					focus: () => { }
				})
			});
			contribution = store.add(instantiationService.createInstance(TerminalClipboardContribution, ctx));
			modes = { bracketedPasteMode: false, mouseTrackingMode: 'none' };
			options = { mouseEventsRequireAlt: false };
			xtermElement = document.createElement('div');
			contribution.xtermReady(upcastDeepPartial<IXtermTerminal & { raw: RawXtermTerminal }>({
				onDidRequestCopyAsHtml: Event.None,
				raw: {
					element: xtermElement,
					onSelectionChange: Event.None,
					modes,
					options,
					paste: () => { }
				}
			}));

			pasted = undefined;
			store.add(contribution.onDidPaste(e => pasted = e));
		});

		test('Clipboard text', async () => {
			await clipboardService.writeText('hello');
			await clipboardService.writeResources([URI.file('/should/not/be/used')]);

			await contribution.paste();
			strictEqual(pasted, 'hello');
		});
		async function press(modifiers?: MouseEventInit, target = xtermElement): Promise<void> {
			const event = new MouseEvent('mousedown', { button: 1, view: mainWindow, ...modifiers });
			target.dispatchEvent(event);
			await contribution.handleMouseEvent(event);
		}
		function release(modifiers?: MouseEventInit): boolean {
			return mainWindow.dispatchEvent(new MouseEvent('mouseup', { button: 1, cancelable: true, ...modifiers }));
		}
		(isLinux ? test : test.skip)('explicit middle-click paste suppresses the native selection paste on release', async () => {
			await press();
			const allowNative = release();
			mouseConfig.middleClickBehavior = 'paste';
			await clipboardService.writeText('ordinary clipboard');
			const didPaste = Event.toPromise(contribution.onDidPaste);
			await press();
			deepStrictEqual([allowNative, release(), await didPaste], [true, false, 'ordinary clipboard']);
		});
		(isLinux ? test : test.skip)('changing Shift or Alt while held does not change who owns the middle click', async () => {
			modes.mouseTrackingMode = 'vt200';
			await press();
			const tracked = release({ shiftKey: true });
			await press({ shiftKey: true });
			const local = release();
			options.mouseEventsRequireAlt = true;
			await press({ altKey: true });
			const altTracked = release();
			await press();
			deepStrictEqual([tracked, local, altTracked, release({ altKey: true })], [false, true, false, true]);
		});
		(isLinux ? test : test.skip)('a missed middle release does not cancel the next click outside the terminal', async () => {
			modes.mouseTrackingMode = 'vt200';
			await press();
			mainWindow.dispatchEvent(new MouseEvent('mousedown', { button: 1 }));
			strictEqual(release(), true);
		});
		(isLinux ? test : test.skip)('host background clicks use the configured clipboard but are not application mouse reports', async () => {
			const host = document.createElement('div');
			host.appendChild(xtermElement);
			modes.mouseTrackingMode = 'vt200';
			await press({}, host);
			const allowNative = release();
			mouseConfig.middleClickBehavior = 'paste';
			await clipboardService.writeText('host clipboard');
			const didPaste = Event.toPromise(contribution.onDidPaste);
			await press({}, host);
			deepStrictEqual([allowNative, release(), await didPaste], [true, false, 'host clipboard']);
		});
		test('Clipboard resource fallback when text is empty', async () => {
			await clipboardService.writeResources([URI.file('/foo/bar.png'), URI.file('/foo/baz.png')]);

			await contribution.paste();
			strictEqual(pasted, URI.file('/foo/bar.png').fsPath);
		});
		test('Clipboard resource fallback ignores non-file URIs', async () => {
			await clipboardService.writeResources([URI.parse('https://example.com/foo/bar')]);

			await contribution.paste();
			strictEqual(pasted, '');
		});
		test('Empty clipboard', async () => {
			await contribution.paste();
			strictEqual(pasted, '');
		});
	});
});
