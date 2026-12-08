/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Application, Terminal, TerminalCommandId, TerminalCommandIdWithValue, SettingsEditor } from '../../../../automation';
import { setTerminalTestSettings } from './terminal-helpers';

export function setup(options?: { skipSuite: boolean }) {
	(options?.skipSuite ? describe.skip : describe)('Terminal Editors', () => {
		let app: Application;
		let terminal: Terminal;
		let settingsEditor: SettingsEditor;

		// Acquire automation API
		before(async function () {
			app = this.app as Application;
			terminal = app.workbench.terminal;
			settingsEditor = app.workbench.settingsEditor;
			await setTerminalTestSettings(app);
		});

		after(async function () {
			await settingsEditor.clearUserSettings();
		});

		it('should update color of the tab', async () => {
			await settingsEditor.addUserSetting('workbench.appearanceCustomization.enabled', 'false');
			await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
			try {
				await terminal.runCommand(TerminalCommandId.CreateNewEditor);
				const color = 'Cyan';
				await terminal.runCommandWithValue(TerminalCommandIdWithValue.ChangeColor, color);
				await terminal.assertSingleTab({ color }, true);
			} finally {
				await settingsEditor.clearUserSettings();
				await setTerminalTestSettings(app);
			}
		});

		it('should update color of the tab with Appearance customization enabled', async () => {
			await settingsEditor.addUserSettings([
				['workbench.appearanceCustomization.enabled', 'true'],
				['workbench.appearanceCustomization.layout', '"combined"']
			]);
			await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
			try {
				await terminal.runCommand(TerminalCommandId.CreateNewEditor);
				await terminal.runCommandWithValue(TerminalCommandIdWithValue.ChangeColor, 'Cyan', { useAppearanceCustomization: true });
				await terminal.assertSingleTab({ color: 'BrightCyan' }, true);
			} finally {
				await settingsEditor.clearUserSettings();
				await setTerminalTestSettings(app);
			}
		});

		it('should rename the tab', async () => {
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			const name = 'my terminal name';
			await terminal.runCommandWithValue(TerminalCommandIdWithValue.Rename, name);
			await terminal.assertSingleTab({ name }, true);
		});

		it('should show the panel when the terminal is moved there and close the editor', async () => {
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			await terminal.runCommand(TerminalCommandId.MoveToPanel);
			await terminal.assertSingleTab({});
		});

		it('should open a terminal in a new group for open to the side', async () => {
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			await terminal.runCommand(TerminalCommandId.SplitEditor);
			await terminal.assertEditorGroupCount(2);
		});

		it('should open a terminal in a new group when the split button is pressed', async () => {
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			await terminal.clickSplitButton();
			await terminal.assertEditorGroupCount(2);
		});

		it('should create new terminals in the active editor group via command', async () => {
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			await terminal.assertEditorGroupCount(1);
		});

		it('should create new terminals in the active editor group via plus button', async () => {
			await terminal.runCommand(TerminalCommandId.CreateNewEditor);
			await terminal.clickPlusButton();
			await terminal.assertEditorGroupCount(1);
		});

		it('should create a terminal in the editor area by default', async () => {
			await app.workbench.settingsEditor.addUserSetting('terminal.integrated.defaultLocation', '"editor"');
			// Close the settings editor
			await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
			await terminal.createTerminal('editor');
			await terminal.assertEditorGroupCount(1);
			await terminal.assertTerminalViewHidden();
			await app.code.driver.mouseMove(0, 0);
			await app.code.driver.waitForElement('.monaco-hover', { state: 'detached' });
			await app.workbench.settingsEditor.clearUserSettings();
		});
	});
}
